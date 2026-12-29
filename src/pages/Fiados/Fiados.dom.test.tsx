// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { last, setupDom, user } from '../../test/dom';
import type { FiadoList, FiadoRow } from '../../types/fiados';

vi.mock('../../context/AppContext', () => ({
  useSettings: () => ({ settings: { timezone: 'America/Bogota', currency_decimals: 0 } }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => null, confirm: async () => true }));
vi.mock('../../components/customers/CustomerPicker', () => ({ CustomerPicker: () => null }));
vi.mock('../../services/fiados.service', () => ({
  listFiados: vi.fn(), listRejectedFiadoImports: vi.fn(), getFiado: vi.fn(), createFiado: vi.fn(),
  registerFiadoPayment: vi.fn(), voidFiadoPayment: vi.fn(), voidFiado: vi.fn(),
}));
vi.mock('../../services/reports.service', () => ({ saveReportCsv: vi.fn() }));

import { listFiados, listRejectedFiadoImports } from '../../services/fiados.service';
import Fiados from './Fiados';

setupDom();

const row = (id: number, over: Partial<FiadoRow>): FiadoRow => ({
  id, origin: 'pc', customer_id: id, customer_name: `Cliente ${id}`, customer_address: null, store_name: `Tienda ${id}`,
  worker_id: null, worker_name: null, credit_date: '2026-12-01', due_date: null, total: 100_000, paid: 0, balance: 100_000,
  last_payment_at: null, payments_count: 0, status: 'open', days_old: 3, days_overdue: 0, note: null, ...over,
});
// Importes en centavos (2 decimales): 360000 = $3.600.
const ROWS: FiadoRow[] = [
  row(1, { customer_name: 'Ana Pérez', total: 100_000, paid: 40_000, balance: 60_000, days_old: 5 }),
  row(2, { customer_name: 'Beto Ruiz', total: 250_000, balance: 250_000, status: 'overdue', days_overdue: 12, days_old: 20, worker_id: 'w1', worker_name: 'Carla' }),
  row(3, { customer_name: 'Ana Pérez', customer_id: 1, total: 50_000, balance: 50_000, days_old: 2 }),
];
const list = (data: FiadoRow[]): FiadoList => ({ data, workers: [{ id: 'w1', name: 'Carla' }], truncated: false });

beforeEach(() => {
  vi.mocked(listRejectedFiadoImports).mockResolvedValue([]);
  vi.mocked(listFiados).mockImplementation(async filter => {
    const term = filter.search?.toLowerCase();
    return list(ROWS.filter(r => (!term || (r.customer_name ?? '').toLowerCase().includes(term))
      && (!filter.worker_id || r.worker_id === filter.worker_id)));
  });
});

const lastCall = () => last(vi.mocked(listFiados).mock.calls)[0];

describe('pantalla Fiados (interacción real)', () => {
  it('los totales salen de TODO lo que tiene saldo: $3.600 por cobrar, $2.500 vencido, 2 clientes', async () => {
    render(<Fiados />);
    const summary = await screen.findByRole('region', { name: 'Resumen de fiados' });
    await waitFor(() => expect(within(summary).getByText('3 fiados con saldo')).toBeInTheDocument());
    const saldo = within(summary).getByText('Saldo por cobrar').parentElement!;
    expect(saldo.textContent).toMatch(/\$\s3\.600/);
    const vencido = within(summary).getByText('Vencido').parentElement!;
    expect(vencido.textContent).toMatch(/\$\s2\.500/);
    expect(vencido).toHaveTextContent('1 vencido');
    const clientes = within(summary).getByText('Clientes con saldo').parentElement!;
    expect(clientes).toHaveTextContent('2');
    const abonado = within(summary).getByText('Abonado').parentElement!;
    expect(abonado.textContent).toMatch(/\$\s400/);
  });

  it('si no se pudieron leer los rechazados, lo dice y deja reintentar (no parece que no haya)', async () => {
    vi.mocked(listRejectedFiadoImports).mockRejectedValueOnce(new Error('sin base'));
    const u = user();
    render(<Fiados />);
    expect(await screen.findByText(/No se pudo leer los fiados y abonos rechazados/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByText(/No se pudo leer/)).not.toBeInTheDocument());
  });

  it('buscar por nombre pide al servidor ese término, pero los totales siguen sin filtro', async () => {
    const u = user();
    render(<Fiados />);
    await screen.findByText('Beto Ruiz');
    await u.type(screen.getByLabelText('Cliente'), 'beto');
    await waitFor(() => expect(screen.queryAllByText('Ana Pérez')).toHaveLength(0));
    expect(screen.getByText('Beto Ruiz')).toBeInTheDocument();
    const calls = vi.mocked(listFiados).mock.calls.map(([f]) => f);
    expect(calls.some(f => f.search === 'beto' && f.status === 'pending')).toBe(true);
    // la consulta de totales nunca lleva búsqueda
    expect(calls.filter(f => f.status === 'pending' && !f.search).length).toBeGreaterThan(0);
    const summary = screen.getByRole('region', { name: 'Resumen de fiados' });
    expect(within(summary).getByText('Saldo por cobrar').parentElement!.textContent).toMatch(/\$\s3\.600/);
  });

  it('el filtro de estado y el de trabajador viajan al servidor', async () => {
    const u = user();
    render(<Fiados />);
    await screen.findByText('Beto Ruiz');
    await u.selectOptions(screen.getByLabelText('Estado'), 'overdue');
    await waitFor(() => expect(lastCall().status).toBeDefined());
    expect(vi.mocked(listFiados).mock.calls.some(([f]) => f.status === 'overdue')).toBe(true);
    await u.selectOptions(screen.getByLabelText('Trabajador'), 'w1');
    await waitFor(() => expect(vi.mocked(listFiados).mock.calls.some(([f]) => f.worker_id === 'w1')).toBe(true));
    await waitFor(() => expect(screen.queryByText('Ana Pérez')).not.toBeInTheDocument());
    expect(screen.getByText('Beto Ruiz')).toBeInTheDocument();
  });

  it('sin resultados muestra el aviso vacío y deshabilita «Exportar CSV»', async () => {
    const u = user();
    render(<Fiados />);
    await screen.findByText('Beto Ruiz');
    expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBeEnabled();
    await u.type(screen.getByLabelText('Cliente'), 'zzz');
    expect(await screen.findByText('No hay fiados con esos filtros')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBeDisabled();
  });

  it('la vista «Por cliente» agrupa: Ana con 2 fiados y $1.100, Beto con vencidos', async () => {
    const u = user();
    render(<Fiados />);
    await screen.findByText('Beto Ruiz');
    await u.click(screen.getByRole('button', { name: 'Por cliente' }));
    expect(screen.getByRole('button', { name: 'Por cliente' })).toHaveAttribute('aria-pressed', 'true');
    const ana = screen.getByRole('cell', { name: 'Ana Pérez' }).closest('tr')!;
    expect(within(ana).getByText('2')).toBeInTheDocument();
    expect(ana.textContent).toMatch(/\$\s1\.100/);
    expect(ana).toHaveTextContent('Al día');
    const beto = screen.getByRole('cell', { name: 'Beto Ruiz' }).closest('tr')!;
    expect(beto).toHaveTextContent('Con vencidos');
  });

  it('un error del servidor se avisa con role=alert', async () => {
    vi.mocked(listFiados).mockRejectedValue(new Error('BD caída'));
    render(<Fiados />);
    expect(await screen.findByRole('alert')).toHaveTextContent('BD caída');
  });

  it('hacer clic en una fila (o Enter) abre el detalle de ese fiado', async () => {
    const { getFiado } = await import('../../services/fiados.service');
    vi.mocked(getFiado).mockResolvedValue({ ...ROWS[1], payments: [], void_reason: null });
    const u = user();
    render(<Fiados />);
    const cell = await screen.findByText('Beto Ruiz');
    await u.click(cell);
    await waitFor(() => expect(getFiado).toHaveBeenCalledWith(2, expect.any(String)));
  });
});
