// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';

vi.mock('../../services/cash.service', () => ({
  getCurrentCashSession: vi.fn(),
  openCashSession: vi.fn(),
  closeCashSession: vi.fn(),
  registerCashMovement: vi.fn(),
  listCashMovements: vi.fn(),
  listCashSessions: vi.fn(),
  getCashSessionReport: vi.fn(),
}));
vi.mock('../../services/billing.service', () => ({ printCashReport: vi.fn() }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { name: 'Ana' } }) }));

import * as cash from '../../services/cash.service';
import Cash from './Cash';

setupDom();

const open = { id: 7, opening_amount: 100_000, status: 'open', opened_by: 'Ana', opening_notes: null, opened_at: '2026-12-23T12:00:00Z', total_in: 0, total_out: 0, current_balance: 100_000 };
/** Promesa que se resuelve a mano: simula red lenta. */
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };

beforeEach(() => {
  vi.mocked(cash.listCashSessions).mockResolvedValue({ data: [] } as never);
  vi.mocked(cash.listCashMovements).mockResolvedValue({ data: [] } as never);
});

describe('Caja: un doble toque no repite la operación', () => {
  it('Abrir turno: dos toques seguidos abren UN solo turno, con «Abriendo turno…» y resultado', async () => {
    vi.mocked(cash.getCurrentCashSession).mockResolvedValueOnce(null).mockResolvedValue(open as never);
    const slow = deferred<unknown>();
    vi.mocked(cash.openCashSession).mockReturnValue(slow.promise as never);
    render(<Cash />);
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '100000' } });
    const button = screen.getByRole('button', { name: 'Abrir turno' });
    fireEvent.click(button);
    fireEvent.click(button);
    await user().dblClick(screen.getByRole('button', { name: /Abriendo turno/ }));
    expect(screen.getByRole('button', { name: /Abriendo turno/ })).toBeDisabled();
    slow.resolve({ id: 7 });
    await screen.findByText('Turno abierto');
    expect(cash.openCashSession).toHaveBeenCalledTimes(1);
    expect(vi.mocked(cash.openCashSession).mock.calls[0][0]).toMatchObject({ opening_amount: 10_000_000, opened_by: 'Ana' });
  });

  it('Abrir turno: un error se ve JUNTO al botón y se puede reintentar', async () => {
    vi.mocked(cash.getCurrentCashSession).mockResolvedValue(null);
    vi.mocked(cash.openCashSession).mockRejectedValue(new Error('Ya hay un turno abierto'));
    render(<Cash />);
    fireEvent.change(await screen.findByPlaceholderText('0'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir turno' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ya hay un turno abierto');
    expect(screen.getByRole('button', { name: 'Abrir turno' })).toBeEnabled();
  });

  it('Agregar movimiento: dos toques registran UNA sola fila y avisan el monto', async () => {
    vi.mocked(cash.getCurrentCashSession).mockResolvedValue(open as never);
    const slow = deferred<unknown>();
    vi.mocked(cash.registerCashMovement).mockReturnValue(slow.promise as never);
    render(<Cash />);
    const amount = (await screen.findAllByPlaceholderText('0'))[0];
    fireEvent.change(amount, { target: { value: '2500' } });
    const button = screen.getByRole('button', { name: 'Agregar' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /Agregando/ })).toBeDisabled();
    slow.resolve({ id: 1 });
    await waitFor(() => expect(screen.getByText(/Movimiento registrado/)).toBeInTheDocument());
    expect(cash.registerCashMovement).toHaveBeenCalledTimes(1);
    expect(vi.mocked(cash.registerCashMovement).mock.calls[0][1]).toMatchObject({ movement_type: 'manual_in', amount: 250_000 });
  });

  it('Confirmar cierre: dos toques cierran UNA vez', async () => {
    vi.mocked(cash.getCurrentCashSession).mockResolvedValue(open as never);
    const slow = deferred<unknown>();
    vi.mocked(cash.closeCashSession).mockReturnValue(slow.promise as never);
    vi.mocked(cash.getCashSessionReport).mockRejectedValue(new Error('sin informe en la prueba'));
    render(<Cash />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cerrar turno' }));
    fireEvent.change((await screen.findAllByPlaceholderText('0'))[0], { target: { value: '100000' } });
    const button = screen.getByRole('button', { name: 'Confirmar cierre' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /Cerrando caja/ })).toBeDisabled();
    slow.resolve({ id: 7 });
    await waitFor(() => expect(cash.getCashSessionReport).toHaveBeenCalled());
    expect(cash.closeCashSession).toHaveBeenCalledTimes(1);
    expect(vi.mocked(cash.closeCashSession).mock.calls[0][1]).toMatchObject({ counted_amount: 10_000_000 });
  });

  it('un monto inválido se avisa junto al botón y no llama al servicio', async () => {
    vi.mocked(cash.getCurrentCashSession).mockResolvedValue(open as never);
    render(<Cash />);
    const amount = (await screen.findAllByPlaceholderText('0'))[0];
    fireEvent.change(amount, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('mayor a 0');
    expect(cash.registerCashMovement).not.toHaveBeenCalled();
  });
});
