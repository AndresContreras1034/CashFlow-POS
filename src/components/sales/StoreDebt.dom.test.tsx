// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../utils/askConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
import { actAsAndroid, setupDom, user } from '../../test/dom';
import type { SaleDetail } from '../../types';
import { buildCreditRows } from '../../utils/credits';
import { debtByStore } from '../../utils/storeDebt';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  listCredits: vi.fn(),
  registerCreditPayment: vi.fn(),
  getCapabilities: vi.fn(),
}));

import { getCapabilities, listCredits, registerCreditPayment } from '../../services/mobileApp.service';
import { StoreDebtPanel } from './StoreDebt';
import { ALL_CAPABILITIES, NO_CAPABILITIES } from '../../utils/pcCapabilities';

setupDom();

const sale = (id: number, creditId: string, amount: number, day: string): SaleDetail => ({
  id, store_id: 'T1', status: 'completed', created_at: `${day}T15:00:00.000Z`, items: [], payments: [], item_names: [],
  credit: { id: creditId, amount, due_date: null, note: null },
} as unknown as SaleDetail);
// Dos fiados abiertos del mismo negocio: el viejo debe $50.000 y el nuevo $30.000 (importes en centavos).
const rows = () => buildCreditRows([sale(2, 'c2', 3_000_000, '2026-12-15'), sale(1, 'c1', 5_000_000, '2026-12-10')], [], '2026-12-23');
const debt = () => debtByStore(rows()).get('T1')!;

beforeEach(() => {
  actAsAndroid();
  vi.mocked(getCapabilities).mockResolvedValue(ALL_CAPABILITIES);
  vi.mocked(listCredits).mockResolvedValue(rows());
  vi.mocked(registerCreditPayment).mockResolvedValue(undefined as never);
});

describe('«Cobrar abono» al negocio con 2+ fiados (interacción real)', () => {
  it('abre y cierra el formulario con el botón', async () => {
    const u = user();
    render(<StoreDebtPanel debt={debt()} />);
    const toggle = await screen.findByRole('button', { name: 'Cobrar abono' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('2 fiados abiertos')).toBeInTheDocument();
    await u.click(toggle);
    expect(screen.getByRole('button', { name: 'Cerrar abono' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('form', { name: 'Registrar abono' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Cerrar abono' }));
    expect(screen.queryByRole('form', { name: 'Registrar abono' })).not.toBeInTheDocument();
  });

  it('un abono de $60.000 se reparte: $50.000 al fiado más viejo y $10.000 al siguiente, y avisa el resultado', async () => {
    const u = user();
    render(<StoreDebtPanel debt={debt()} />);
    await u.click(await screen.findByRole('button', { name: 'Cobrar abono' }));
    const form = screen.getByRole('form', { name: 'Registrar abono' });
    await u.type(within(form).getByRole('textbox', { name: /Monto del abono/ }), '60000');
    await u.click(within(form).getByRole('button', { name: 'Registrar abono' }));
    await waitFor(() => expect(registerCreditPayment).toHaveBeenCalledTimes(2));
    expect(vi.mocked(registerCreditPayment).mock.calls.map(([input]) => [input.creditId, input.amount])).toEqual([['c1', 5_000_000], ['c2', 1_000_000]]);
    expect(await screen.findByText(/Abono de .* registrado\./)).toBeInTheDocument();
    // El formulario se limpia tras el éxito.
    expect(within(form).getByRole('textbox', { name: /Monto del abono/ })).toHaveValue('');
  });

  it('«Abonar todo el saldo» llena el monto con lo que debe todo el negocio y paga los dos fiados', async () => {
    const u = user();
    render(<StoreDebtPanel debt={debt()} />);
    await u.click(await screen.findByRole('button', { name: 'Cobrar abono' }));
    await u.click(screen.getByRole('button', { name: 'Abonar todo el saldo' }));
    expect(screen.getByRole('textbox', { name: /Monto del abono/ })).toHaveValue('80.000');
    await u.click(screen.getByRole('button', { name: 'Registrar abono' }));
    await waitFor(() => expect(registerCreditPayment).toHaveBeenCalledTimes(2));
    expect(vi.mocked(registerCreditPayment).mock.calls.map(([input]) => input.amount)).toEqual([5_000_000, 3_000_000]);
  });

  it('un abono mayor a la deuda se rechaza en pantalla y el botón queda deshabilitado', async () => {
    const u = user();
    render(<StoreDebtPanel debt={debt()} />);
    await u.click(await screen.findByRole('button', { name: 'Cobrar abono' }));
    await u.type(screen.getByRole('textbox', { name: /Monto del abono/ }), '900000');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Registrar abono' })).toBeDisabled();
    expect(registerCreditPayment).not.toHaveBeenCalled();
  });

  it('si el servicio falla muestra el error con «Reintentar» (feedback de error)', async () => {
    const u = user();
    vi.mocked(registerCreditPayment).mockRejectedValueOnce(new Error('El PC no entiende fiados.'));
    render(<StoreDebtPanel debt={debt()} />);
    await u.click(await screen.findByRole('button', { name: 'Cobrar abono' }));
    await u.type(screen.getByRole('textbox', { name: /Monto del abono/ }), '1000');
    await u.click(screen.getByRole('button', { name: 'Registrar abono' }));
    const alert = await screen.findByText('El PC no entiende fiados.');
    expect(alert.closest('[role=alert]')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });

  it('PC viejo (sin capacidad fiados): no hay botón «Cobrar abono», solo el aviso', async () => {
    vi.mocked(getCapabilities).mockResolvedValue(NO_CAPABILITIES);
    render(<StoreDebtPanel debt={debt()} />);
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cobrar abono' })).not.toBeInTheDocument();
  });

  it('sin deuda no dibuja nada', () => {
    const { container } = render(<StoreDebtPanel debt={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
