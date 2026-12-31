// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom, user } from '../../test/dom';
import type { SaleDetail, VariantWithProduct } from '../../types';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
vi.mock('../../services/inventory.service', () => ({ searchVariants: vi.fn(), findByBarcode: vi.fn(), getVariant: vi.fn() }));
vi.mock('../../services/sales.service', () => ({ createSale: vi.fn(), listSales: vi.fn(), getSale: vi.fn() }));
vi.mock('../../services/billing.service', () => ({ printSaleTicket: vi.fn() }));
vi.mock('../../services/customers.service', () => ({ getCustomer: vi.fn() }));
vi.mock('../../components/customers/CustomerPicker', () => ({ CustomerPicker: () => null }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  listSales: vi.fn(), listReports: vi.fn(), listCredits: vi.fn(), getCapabilities: vi.fn(),
  undoSaleVerdict: vi.fn(), undoSale: vi.fn(),
}));
vi.mock('../../utils/askConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('../../hooks/useRouteOrder', () => ({ useRouteOrder: () => [] }));
vi.mock('../../utils/notifications', () => ({ notify: vi.fn() }));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()),
  playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));
vi.mock('../../utils/workerProfile', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/workerProfile')>()),
  getWorkerProfile: () => ({ id: 'w1', name: 'Vendedor Uno', role: 'Vendedor de ruta' }),
}));
const assignments = vi.hoisted(() => {
  const stores = [
    { id: 'T1', name: 'Tienda Ana', address: 'Calle 1', municipality: 'Cali', coordinates: [0, 0] },
    { id: 'T2', name: 'Tienda Beto', address: 'Calle 2', municipality: 'Cali', coordinates: [0, 0] },
  ];
  return { value: { assignments: { T1: 'w1', T2: 'w1' }, setAssignments: () => undefined, stores, workers: [], setWorkers: () => undefined, addStore: async () => undefined } };
});
vi.mock('../../context/StoreAssignments', () => ({ useStoreAssignments: () => assignments.value }));

import { searchVariants, getVariant } from '../../services/inventory.service';
import { createSale } from '../../services/sales.service';
import { getCapabilities, listCredits, listReports, listSales, undoSale, undoSaleVerdict } from '../../services/mobileApp.service';
import { askConfirm } from '../../utils/askConfirm';
import { notify } from '../../utils/notifications';
import { playFeedback } from '../../utils/actionFeedback';
import { ALL_CAPABILITIES, NO_CAPABILITIES } from '../../utils/pcCapabilities';
import { formatMoney } from '../../utils/format';
import Sales from './Sales';

// Pantalla pesada en jsdom: con la maquina cargada 5 s no alcanzan (fallo por tiempo, no por logica).
vi.setConfig({ testTimeout: 20000 });

setupDom();

const variant = (id: number, name: string, price: number, stock = 20): VariantWithProduct => ({
  id, product_id: id, attributes: {}, price, cost: 0, stock, stock_min: 0, allow_negative: false, is_active: true,
  created_at: '', updated_at: '', product_name: name, category_id: 1, category_name: 'General',
} as VariantWithProduct);
const ARROZ = variant(10, 'Arroz', 1_000_000); // $10.000
const money = (minor: number) => new RegExp(formatMoney(minor).replace(/[$.]/g, '\\$&').replace(/\s/g, '\\s'));
const saleOf = (id: number, total: number) => ({ id, total } as unknown as SaleDetail);

beforeEach(() => {
  actAsAndroid();
  vi.mocked(getCapabilities).mockResolvedValue(ALL_CAPABILITIES);
  vi.mocked(searchVariants).mockResolvedValue([ARROZ]);
  vi.mocked(getVariant).mockResolvedValue(ARROZ);
  vi.mocked(listSales).mockResolvedValue({ data: [], total_pages: 1 } as never);
  vi.mocked(listReports).mockResolvedValue([]);
  vi.mocked(listCredits).mockResolvedValue([]);
  vi.mocked(createSale).mockResolvedValue(saleOf(5, 1_000_000));
  vi.mocked(undoSaleVerdict).mockResolvedValue({ kind: 'can', expiresAt: Date.now() + 240_000 });
  vi.mocked(undoSale).mockResolvedValue({ id: 5, status: 'cancelled' } as unknown as SaleDetail);
  vi.mocked(askConfirm).mockResolvedValue(true);
});

/** Abre la pantalla, escoge la tienda y agrega 1 arroz al carrito. */
async function startSale(storeName = 'Tienda Ana') {
  const u = user();
  render(<MemoryRouter><Sales /></MemoryRouter>);
  await u.click(await screen.findByRole('button', { name: new RegExp(storeName) }));
  await u.click(await screen.findByRole('button', { name: /Arroz/ }));
  return u;
}
const collectGroup = () => screen.getByRole('group', { name: 'Cobro' });
const confirmButton = () => screen.getByRole('button', { name: /^(Cobrar|Fiar) / });
const lastPayload = () => vi.mocked(createSale).mock.calls[vi.mocked(createSale).mock.calls.length - 1][0] as unknown as Record<string, unknown>;

describe('Cobro de una venta en el celular (clics y teclado reales)', () => {
  it('«Pagado» (por defecto): cobra el total, manda payment_mode paid y confirma con aviso, sonido y notificación', async () => {
    const u = await startSale();
    expect(within(collectGroup()).getByRole('button', { name: 'Pagado' })).toHaveAttribute('aria-pressed', 'true');
    expect(confirmButton()).toHaveAccessibleName(money(1_000_000));
    await u.click(confirmButton());
    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    const [dto, storeId] = vi.mocked(createSale).mock.calls[0];
    expect(storeId).toBe('T1');
    expect(dto).toMatchObject({
      items: [{ variant_id: 10, quantity: 1 }], payment_mode: 'paid', paid_amount: 1_000_000,
      payments: [{ method: 'cash', amount: 1_000_000, declared: false }], created_by: 'Vendedor Uno',
    });
    expect(dto).not.toHaveProperty('credit');
    expect(typeof (dto as { idempotency_key: string }).idempotency_key).toBe('string');
    expect(await screen.findByText(/Venta #5 registrada/)).toBeInTheDocument();
    expect(playFeedback).toHaveBeenCalledWith('success');
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Venta registrada'));
    // Sin «Seguir en esta tienda» vuelve a preguntar el lugar.
    expect(screen.getByRole('heading', { name: '¿A qué lugar vas a hacer la venta?' })).toBeInTheDocument();
  });

  it('mientras guarda, el botón muestra «Registrando...», se deshabilita y un segundo clic no duplica la venta', async () => {
    let finish!: (sale: SaleDetail) => void;
    vi.mocked(createSale).mockReturnValue(new Promise<SaleDetail>(resolve => { finish = resolve; }));
    const u = await startSale();
    await u.click(confirmButton());
    const busy = await screen.findByRole('button', { name: 'Registrando...' });
    expect(busy).toBeDisabled();
    await u.click(busy);
    expect(createSale).toHaveBeenCalledTimes(1);
    finish(saleOf(8, 1_000_000));
    expect(await screen.findByText(/Venta #8 registrada/)).toBeInTheDocument();
  });

  it('«Fiado» completo: «Fiar $…», sin pagos, payment_mode credit y la deuda completa', async () => {
    const u = await startSale();
    await u.click(within(collectGroup()).getByRole('button', { name: 'Fiado' }));
    expect(screen.getByRole('button', { name: 'Fiado' })).toHaveAttribute('aria-pressed', 'true');
    expect(confirmButton()).toHaveAccessibleName(/^Fiar /);
    expect(screen.getByText(/Queda fiado/)).toHaveTextContent(money(1_000_000));
    await u.click(screen.getByRole('button', { name: '+15 días' }));
    expect(screen.getByLabelText('Vence (opcional)')).not.toHaveValue('');
    await u.click(confirmButton());
    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(lastPayload()).toMatchObject({ payment_mode: 'credit', paid_amount: 0, payments: [], credit: { amount: 1_000_000 } });
    expect((lastPayload().credit as { due_date: string }).due_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('«Fiado» mixto: escribir cuánto pagó ahora cambia el botón y reparte pagado/fiado', async () => {
    const u = await startSale();
    await u.click(screen.getByRole('button', { name: 'Fiado' }));
    await u.type(screen.getByLabelText('¿Cuánto pagó ahora?'), '4000');
    expect(confirmButton()).toHaveAccessibleName(/^Cobrar .* y fiar /);
    expect(screen.getByText(/Pagó ahora/)).toHaveTextContent(money(400_000));
    expect(screen.getByText(/Queda fiado/)).toHaveTextContent(money(600_000));
    await u.click(confirmButton());
    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(lastPayload()).toMatchObject({
      payment_mode: 'mixed', paid_amount: 400_000, credit: { amount: 600_000, due_date: null },
      payments: [{ method: 'cash', amount: 400_000, declared: false }],
    });
  });

  it('en «Fiado», pagar justo el total se registra como «Pagado» y avisa', async () => {
    const u = await startSale();
    await u.click(screen.getByRole('button', { name: 'Fiado' }));
    await u.type(screen.getByLabelText('¿Cuánto pagó ahora?'), '10000');
    expect(screen.getByText(/Como pagó todo, se registra como «Pagado»/)).toBeInTheDocument();
    await u.click(confirmButton());
    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(lastPayload()).toMatchObject({ payment_mode: 'paid', paid_amount: 1_000_000 });
    expect(lastPayload()).not.toHaveProperty('credit');
  });

  it('un «pagó ahora» inválido o mayor al total bloquea el botón y muestra el error', async () => {
    const u = await startSale();
    await u.click(screen.getByRole('button', { name: 'Fiado' }));
    const input = screen.getByLabelText('¿Cuánto pagó ahora?');
    await u.type(input, '20000');
    expect(screen.getByText('Lo que pagó ahora no puede ser mayor que el total')).toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
    await u.clear(input);
    // El punto es de miles: «5.000» son cinco mil, y el campo lo muestra así.
    await u.type(input, '5000');
    expect(input).toHaveValue('5.000');
    expect(confirmButton()).toBeEnabled();
    await u.clear(input);
    expect(createSale).not.toHaveBeenCalled();
  });

  it('PC viejo (sin capacidad fiados): no existe el botón «Fiado» y se explica por qué', async () => {
    vi.mocked(getCapabilities).mockResolvedValue(NO_CAPABILITIES);
    await startSale();
    expect(await screen.findByTestId('no-fiado-notice')).toBeInTheDocument();
    expect(within(collectGroup()).queryByRole('button', { name: 'Fiado' })).not.toBeInTheDocument();
  });

  it('si el guardado falla: muestra el error, suena el error y reintentar usa la MISMA clave de idempotencia', async () => {
    vi.mocked(createSale).mockRejectedValueOnce(new Error('No hay conexión con la base'));
    const u = await startSale();
    await u.click(confirmButton());
    expect(await screen.findByText('No hay conexión con la base')).toBeInTheDocument();
    expect(playFeedback).toHaveBeenCalledWith('error');
    expect(confirmButton()).toBeEnabled();
    await u.click(confirmButton());
    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(2));
    const keys = vi.mocked(createSale).mock.calls.map(([dto]) => (dto as unknown as { idempotency_key: string }).idempotency_key);
    expect(keys[0]).toBe(keys[1]);
  });

  it('si cambió el precio mientras vendía, no cobra y avisa antes', async () => {
    vi.mocked(getVariant).mockResolvedValue(variant(10, 'Arroz', 1_200_000));
    const u = await startSale();
    await u.click(confirmButton());
    expect(await screen.findByText(/Los precios cambiaron/)).toBeInTheDocument();
    expect(createSale).not.toHaveBeenCalled();
  });
});

describe('«Seguir en esta tienda» (interacción real)', () => {
  it('activado, tras vender se queda en la misma tienda; se recuerda por el día', async () => {
    const u = await startSale();
    const toggle = screen.getByRole('button', { name: /Seguir en esta tienda después de vender/ });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await u.click(toggle);
    await waitFor(() => expect(screen.getByRole('button', { name: /Seguir en esta tienda \(activo\)/ })).toHaveAttribute('aria-pressed', 'true'));
    expect(JSON.parse(globalThis.localStorage.getItem('cashflow.mobile.stayInStore')!)).toMatchObject({ on: true });
    await u.click(confirmButton());
    expect(await screen.findByText(/Venta #5 registrada/)).toBeInTheDocument();
    expect(screen.getByText('Vendiendo en')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tienda Ana/ })).toBeInTheDocument(); // sigue en Tienda Ana
    expect(screen.queryByRole('heading', { name: '¿A qué lugar vas a hacer la venta?' })).not.toBeInTheDocument();
  });

  it('apagarlo de nuevo vuelve a preguntar el lugar después de vender', async () => {
    const u = await startSale();
    await u.click(screen.getByRole('button', { name: /Seguir en esta tienda después de vender/ }));
    await u.click(await screen.findByRole('button', { name: /Seguir en esta tienda \(activo\)/ }));
    await screen.findByRole('button', { name: /Seguir en esta tienda después de vender/ });
    await u.click(confirmButton());
    expect(await screen.findByRole('heading', { name: '¿A qué lugar vas a hacer la venta?' })).toBeInTheDocument();
  });

  it('«Cambiar» devuelve al selector de tiendas', async () => {
    const u = await startSale();
    await u.click(screen.getByRole('button', { name: /Tienda Ana\s*Cambiar/ }));
    expect(screen.getByRole('heading', { name: '¿A qué lugar vas a hacer la venta?' })).toBeInTheDocument();
  });
});

describe('«Deshacer venta» en la confirmación (interacción real)', () => {
  it('tras vender aparece «Deshacer venta (quedan N min)»; al confirmar la deshace UNA vez, avisa y suena', async () => {
    const u = await startSale();
    await u.click(confirmButton());
    const undo = await screen.findByRole('button', { name: /Deshacer venta \(quedan \d min\)/ });
    expect(undoSaleVerdict).toHaveBeenCalledWith(5);
    await u.click(undo);
    expect(askConfirm).toHaveBeenCalledWith(expect.stringContaining('#5'), 'Deshacer');
    await waitFor(() => expect(undoSale).toHaveBeenCalledTimes(1));
    expect(undoSale).toHaveBeenCalledWith(5);
    expect(await screen.findByTestId('undo-done')).toHaveTextContent('Venta #5 deshecha: el stock ya volvió');
    expect(screen.queryByRole('button', { name: /Deshacer venta/ })).not.toBeInTheDocument(); // sin segundo toque posible
    expect(playFeedback).toHaveBeenCalledWith('success');
  });

  it('si cancela la pregunta no se deshace nada', async () => {
    vi.mocked(askConfirm).mockResolvedValue(false);
    const u = await startSale();
    await u.click(confirmButton());
    await u.click(await screen.findByRole('button', { name: /Deshacer venta/ }));
    expect(undoSale).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Deshacer venta/ })).toBeEnabled();
  });

  it('un error al deshacer se ve (alerta) y suena error; el botón sigue para reintentar', async () => {
    vi.mocked(undoSale).mockRejectedValue(new Error('Se cayó la base'));
    const u = await startSale();
    await u.click(confirmButton());
    await u.click(await screen.findByRole('button', { name: /Deshacer venta/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Se cayó la base');
    expect(playFeedback).toHaveBeenCalledWith('error');
  });

  it('si ya pasó el plazo o viajó: sin botón de deshacer, con el texto y un botón al Historial', async () => {
    vi.mocked(undoSaleVerdict).mockResolvedValue({ kind: 'late' });
    const u = await startSale();
    await u.click(confirmButton());
    expect(await screen.findByTestId('undo-blocked')).toHaveTextContent(/Pasaron más de 5 minutos.*Editar venta.*Arrepentimiento/);
    expect(screen.queryByRole('button', { name: /Deshacer venta/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ir al Historial' })).toBeInTheDocument();
  });
});
