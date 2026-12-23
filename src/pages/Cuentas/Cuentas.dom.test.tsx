// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import type { FiadoRow } from '../../types/fiados';

vi.mock('../../context/AppContext', () => ({
  useSettings: () => ({ settings: { timezone: 'America/Bogota', currency_decimals: 0 } }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => null, confirm: async () => true }));
vi.mock('../../components/customers/CustomerPicker', () => ({ CustomerPicker: () => null }));
vi.mock('../../services/reports.service', () => ({ saveReportCsv: vi.fn() }));
vi.mock('../../services/debts.service', () => ({ getDebtSummary: vi.fn() }));
vi.mock('../../services/fiados.service', () => ({
  listFiados: vi.fn(), listRejectedFiadoImports: vi.fn(), getFiado: vi.fn(), createFiado: vi.fn(),
  registerFiadoPayment: vi.fn(), voidFiadoPayment: vi.fn(), voidFiado: vi.fn(), getFiadoTotals: vi.fn(),
}));
// La pantalla «Deudas» tiene sus propias pruebas: aquí solo importa que Cuentas la monte en su pestaña.
vi.mock('../Debts/Debts', () => ({ Debts: () => <p>Pantalla de deudas</p> }));

import { getDebtSummary } from '../../services/debts.service';
import { getFiadoTotals, listFiados, listRejectedFiadoImports } from '../../services/fiados.service';
import Cuentas from './Cuentas';

setupDom();

const fiado = (id: number, status: FiadoRow['status'], balance: number): FiadoRow => ({
  id, origin: 'pc', customer_id: id, customer_name: `Cliente ${id}`, customer_address: null, store_name: 'T', worker_id: null,
  worker_name: null, credit_date: '2026-12-01', due_date: null, total: balance, paid: 0, balance, last_payment_at: null,
  payments_count: 0, status, days_old: 4, days_overdue: status === 'overdue' ? 3 : 0, note: null,
});

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
const mount = (url: string) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes><Route path="/cuentas/:tab?" element={<><Cuentas /><Where /></>} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  vi.mocked(listRejectedFiadoImports).mockResolvedValue([]);
  // Importes en centavos (2 decimales): 700000 = $7.000.
  vi.mocked(listFiados).mockResolvedValue({ data: [fiado(1, 'open', 400_000), fiado(2, 'overdue', 300_000)], workers: [], truncated: false });
  // Totales sumados en la base (ADM-03): mismos 700000 / 300000 que daba la lista.
  vi.mocked(getFiadoTotals).mockResolvedValue({ balance: 700_000, overdue_balance: 300_000, overdue_count: 1, open_count: 2 });
  vi.mocked(getDebtSummary).mockResolvedValue({ pending_total: 900_000, overdue_total: 250_000, overdue_count: 2 } as never);
});

describe('página Cuentas: pestañas y resumen (interacción real)', () => {
  it('el resumen separa «Me deben» ($7.000, vencido $3.000) de «Debo» ($9.000, vencido $2.500)', async () => {
    mount('/cuentas/cobrar');
    const summary = screen.getByRole('region', { name: 'Resumen de cuentas' });
    await waitFor(() => expect(within(summary).getByRole('button', { name: /Me deben/ }).textContent).toMatch(/\$\s7\.000/));
    expect(within(summary).getByRole('button', { name: /Me deben/ }).textContent).toMatch(/Vencido \$\s3\.000 · 1/);
    const debo = within(summary).getByRole('button', { name: /Debo/ });
    expect(debo.textContent).toMatch(/\$\s9\.000/);
    expect(debo.textContent).toMatch(/Vencido \$\s2\.500 · 2/);
    expect(screen.getByRole('tab', { name: /Por cobrar/ })).toHaveTextContent('1');
  });

  it('clic en la pestaña «Por pagar» cambia de pantalla y de ruta; la tarjeta «Me deben» regresa', async () => {
    const u = user();
    mount('/cuentas/cobrar');
    expect(await screen.findByText('Cliente 1', {}, { timeout: 8000 })).toBeInTheDocument();
    await u.click(screen.getByRole('tab', { name: /Por pagar/ }));
    expect(await screen.findByText('Pantalla de deudas', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/cuentas/pagar');
    expect(screen.getByRole('tab', { name: /Por pagar/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Mostrando: Por pagar · Deudas')).toBeInTheDocument();
    const summary = screen.getByRole('region', { name: 'Resumen de cuentas' });
    await u.click(within(summary).getByRole('button', { name: /Me deben/ }));
    expect(await screen.findByText('Cliente 1', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/cuentas/cobrar');
  });

  it('si el resumen falla avisa y «Reintentar» lo recalcula', async () => {
    const u = user();
    vi.mocked(getDebtSummary).mockRejectedValueOnce(new Error('BD caída'));
    mount('/cuentas/cobrar');
    expect(await screen.findByText(/No se pudo calcular el resumen: BD caída/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByText(/No se pudo calcular/)).not.toBeInTheDocument());
    expect(getDebtSummary).toHaveBeenCalledTimes(2);
  });

  it('«/cuentas» sin pestaña redirige a la última usada (por defecto «cobrar»)', async () => {
    mount('/cuentas');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/cuentas\/(cobrar|pagar)$/));
    expect(screen.getAllByRole('tab')).toHaveLength(2);
  });
});
