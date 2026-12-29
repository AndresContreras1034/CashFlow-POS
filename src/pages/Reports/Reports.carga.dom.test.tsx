// @vitest-environment jsdom
// Mide cuántas consultas lanza la pantalla de Reportes y que las respuestas viejas no pisen a las nuevas.
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';

vi.mock('../../context/AppContext', () => ({
  useSettings: () => ({ settings: { timezone: 'America/Bogota', currency: 'COP', currency_decimals: 0 } }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => null }));
vi.mock('../../components/reports/SalesChart', () => ({ SalesChart: () => <div>grafica-ventas</div> }));
vi.mock('../../components/reports/PaymentMethodChart', () => ({ PaymentMethodChart: () => <div>grafica-pagos</div> }));
vi.mock('../../components/reports/SalesHeatmap', () => ({ SalesHeatmap: () => <div>mapa-calor</div> }));
vi.mock('../../components/reports/WorkerPerformanceChart', () => ({ WorkerPerformanceChart: () => <div>grafica-equipo</div> }));
vi.mock('../../components/reports/AiAdviceCard', () => ({ AiAdviceCard: () => null }));
vi.mock('recharts', () => {
  const Stub = () => null;
  return { Bar: Stub, BarChart: Stub, CartesianGrid: Stub, ResponsiveContainer: Stub, Tooltip: Stub, XAxis: Stub, YAxis: Stub };
});
vi.mock('../../services/reports.service', () => ({
  getDashboardKpis: vi.fn(), getSalesSeries: vi.fn(), getSalesByPaymentMethod: vi.fn(), getSalesHeatmap: vi.fn(),
  getTopProducts: vi.fn(), getSalesByCategory: vi.fn(), getStaleProducts: vi.fn(),
  getInventoryValuation: vi.fn(), getInventoryTurnover: vi.fn(), getStockAlerts: vi.fn(),
  getPayablesSummary: vi.fn(), getPayablesAging: vi.fn(), getTopCreditors: vi.fn(), getUpcomingDues: vi.fn(),
  saveReportCsv: vi.fn(),
}));
vi.mock('../../services/inventory.service', () => ({ listCategories: vi.fn() }));
vi.mock('../../services/fieldTeam.service', () => ({ getWorkerSales: vi.fn() }));
vi.mock('../../services/commercialCalendar.service', () => ({
  getAiSettings: vi.fn(), getCommercialContext: vi.fn(),
}));

import * as reports from '../../services/reports.service';
import { listCategories } from '../../services/inventory.service';
import { getWorkerSales } from '../../services/fieldTeam.service';
import { getAiSettings, getCommercialContext } from '../../services/commercialCalendar.service';
import { WORKDAYS_IMPORTED } from '../../services/autoImport';
import { invalidateReportCache } from '../../services/reportCache';
import { ReportLoading } from '../../components/reports/ReportLoading';
import Reports from './Reports';

setupDom();

const kpis = (sales: number) => ({
  range: { from: '2026-12-17', to: '2026-12-23' }, previous_range: null,
  current: {
    tickets: 3, gross_sales: sales, discount_total: 0, tax_total: 0, net_sales: sales, avg_ticket: 1, cogs: 0,
    gross_profit: 0, margin_bps: 0, units_sold: 1, items_without_cost: 0, cancelled_count: 0, refunded_count: 0,
    courtesy_count: 0, courtesy_cost: 0, uncosted_tickets: 0, profit_base_net_sales: 0, courtesy_value: 0,
  },
  previous: null,
  gross_sales_delta: { change_bps: null }, gross_profit_delta: { change_bps: null },
  tickets_delta: { change_bps: null }, avg_ticket_delta: { change_bps: null },
});

const FNS = [
  'getDashboardKpis', 'getSalesSeries', 'getSalesByPaymentMethod', 'getSalesHeatmap',
  'getTopProducts', 'getSalesByCategory', 'getStaleProducts',
  'getInventoryValuation', 'getInventoryTurnover', 'getStockAlerts',
  'getPayablesSummary', 'getPayablesAging', 'getTopCreditors', 'getUpcomingDues',
] as const;

const total = () => FNS.reduce((sum, name) => sum + vi.mocked(reports[name]).mock.calls.length, 0)
  + vi.mocked(listCategories).mock.calls.length + vi.mocked(getWorkerSales).mock.calls.length;
const callsOf = (name: (typeof FNS)[number]) => vi.mocked(reports[name]).mock.calls.length;

beforeEach(() => {
  invalidateReportCache();
  vi.mocked(reports.getDashboardKpis).mockResolvedValue(kpis(123_400) as never);
  vi.mocked(reports.getSalesSeries).mockResolvedValue([]);
  vi.mocked(reports.getSalesByPaymentMethod).mockResolvedValue([]);
  vi.mocked(reports.getSalesHeatmap).mockResolvedValue([]);
  vi.mocked(reports.getTopProducts).mockResolvedValue([]);
  vi.mocked(reports.getSalesByCategory).mockResolvedValue([]);
  vi.mocked(reports.getStaleProducts).mockResolvedValue([]);
  vi.mocked(reports.getInventoryValuation).mockResolvedValue({ by_category: [], total_value: 0 } as never);
  vi.mocked(reports.getInventoryTurnover).mockResolvedValue({} as never);
  vi.mocked(reports.getStockAlerts).mockResolvedValue([]);
  vi.mocked(reports.getPayablesSummary).mockResolvedValue({ by_category: [] } as never);
  vi.mocked(reports.getPayablesAging).mockResolvedValue([]);
  vi.mocked(reports.getTopCreditors).mockResolvedValue([]);
  vi.mocked(reports.getUpcomingDues).mockResolvedValue([]);
  vi.mocked(listCategories).mockResolvedValue([]);
  vi.mocked(getWorkerSales).mockResolvedValue([]);
  vi.mocked(getAiSettings).mockResolvedValue({} as never);
  vi.mocked(getCommercialContext).mockResolvedValue(null as never);
});

const tab = (name: string) => screen.getByRole('tab', { name });

describe('Reportes: consultas al abrir y al cambiar de pestaña', () => {
  it('MEDICIÓN: llamadas por pestaña y al volver', async () => {
    const u = user();
    render(<Reports />);
    await screen.findByText('grafica-ventas', {}, { timeout: 15000 });
    const abrir = total();
    const resumen = FNS.map(n => `${n}=${callsOf(n)}`).filter(s => !s.endsWith('=0')).join(' ');

    await u.click(tab('Productos'));
    await waitFor(() => expect(callsOf('getTopProducts')).toBeGreaterThan(0), { timeout: 15000 });
    await u.click(tab('Inventario'));
    await waitFor(() => expect(callsOf('getStockAlerts')).toBeGreaterThan(0), { timeout: 15000 });
    await u.click(tab('Obligaciones'));
    await waitFor(() => expect(callsOf('getUpcomingDues')).toBeGreaterThan(0), { timeout: 15000 });
    await u.click(tab('Trabajadores'));
    await waitFor(() => expect(getWorkerSales).toHaveBeenCalled(), { timeout: 15000 });
    const recorrido = total();
    const resumen2 = FNS.map(n => `${n}=${callsOf(n)}`).filter(s => !s.endsWith('=0')).join(' ');

    await u.click(tab('Resumen'));
    await screen.findByText('grafica-ventas', {}, { timeout: 15000 });
    await u.click(tab('Productos'));
    await u.click(tab('Inventario'));
    await u.click(tab('Obligaciones'));
    await u.click(tab('Trabajadores'));
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const volver = total() - recorrido;
    const fsName = 'node:fs';
    const out = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env.MEDIDA_OUT;
    if (out) (await import(/* @vite-ignore */ fsName)).writeFileSync(out, `MEDIDA abrir=${abrir} [${resumen}] recorrido=${recorrido} [${resumen2}] volver=${volver} payablesSummary=${callsOf('getPayablesSummary')}\n`);
    // Presupuesto: sin cascadas ni repeticiones.
    expect(callsOf('getPayablesSummary')).toBe(1);
    expect(volver).toBe(0);
    expect(vi.mocked(listCategories)).toHaveBeenCalledTimes(1);
  });
  it('al cambiar «Ordenar por» solo se vuelve a pedir el Top, no categorías ni sin movimiento', async () => {
    const u = user();
    render(<Reports />);
    await u.click(tab('Productos'));
    await waitFor(() => expect(callsOf('getStaleProducts')).toBe(1), { timeout: 15000 });
    await waitFor(() => expect(callsOf('getTopProducts')).toBe(1));
    await u.selectOptions(await screen.findByLabelText('Ordenar por'), 'units');
    await waitFor(() => expect(callsOf('getTopProducts')).toBe(2));
    expect(callsOf('getSalesByCategory')).toBe(1);
    expect(callsOf('getStaleProducts')).toBe(1);
  });

  it('una respuesta lenta vieja NO pisa a la nueva', async () => {
    const u = user();
    let resolveOld: (rows: never) => void = () => undefined;
    const top = (name: string) => [{
      variant_id: 1, product_name: name, attributes: null, units: 1, revenue: 100, gross_revenue: 100, profit: 10,
      margin_bps: 1000, share_bps: 10000, uncosted_units: 0,
    }] as never;
    vi.mocked(reports.getTopProducts)
      .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve as never; }))
      .mockResolvedValueOnce(top('Producto nuevo'));
    render(<Reports />);
    await u.click(tab('Productos'));
    await waitFor(() => expect(callsOf('getTopProducts')).toBe(1), { timeout: 15000 });
    await u.selectOptions(await screen.findByLabelText('Ordenar por'), 'units');
    expect(await screen.findByText('Producto nuevo')).toBeInTheDocument();
    await act(async () => { resolveOld(top('Producto viejo')); await new Promise(r => setTimeout(r, 20)); });
    expect(screen.queryByText('Producto viejo')).not.toBeInTheDocument();
    expect(screen.getByText('Producto nuevo')).toBeInTheDocument();
  });

  it('Actualizar invalida la caché y vuelve a pedir; sin Actualizar, volver a la pestaña no pide nada', async () => {
    const u = user();
    render(<Reports />);
    await screen.findByText('grafica-ventas', {}, { timeout: 15000 });
    await u.click(tab('Productos'));
    await waitFor(() => expect(callsOf('getStaleProducts')).toBe(1), { timeout: 15000 });
    await u.click(tab('Resumen'));
    await screen.findByText('grafica-ventas');
    expect(callsOf('getDashboardKpis')).toBe(1);
    await u.click(screen.getByRole('button', { name: /Actualizar/ }));
    await waitFor(() => expect(callsOf('getDashboardKpis')).toBe(2));
    expect(callsOf('getSalesSeries')).toBe(4);
  });

  it('jornadas importadas invalidan la caché', async () => {
    render(<Reports />);
    await screen.findByText('grafica-ventas', {}, { timeout: 15000 });
    act(() => { window.dispatchEvent(new Event(WORKDAYS_IMPORTED)); });
    await waitFor(() => expect(callsOf('getDashboardKpis')).toBe(2));
  });

  it('cada tarjeta se pinta al llegar: la gráfica aparece aunque el mapa de calor siga calculando', async () => {
    vi.mocked(reports.getSalesHeatmap).mockImplementation(() => new Promise(() => undefined));
    render(<Reports />);
    expect(await screen.findByText('grafica-ventas', {}, { timeout: 15000 })).toBeInTheDocument();
    expect(await screen.findByText('grafica-pagos')).toBeInTheDocument();
    expect(screen.queryByText('mapa-calor')).not.toBeInTheDocument();
    expect(screen.getByText('Actividad por día y hora')).toBeInTheDocument();
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
  });

  it('escribir una fecha dígito a dígito pide los datos UNA vez al terminar (debounce)', async () => {
    render(<Reports />);
    await screen.findByText('grafica-ventas', {}, { timeout: 15000 });
    const antes = callsOf('getDashboardKpis');
    const desde = screen.getByLabelText('Desde');
    for (const value of ['2026-12-01', '2026-12-02', '2026-12-03']) fireEvent.change(desde, { target: { value } });
    expect(callsOf('getDashboardKpis')).toBe(antes);
    await waitFor(() => expect(callsOf('getDashboardKpis')).toBe(antes + 1), { timeout: 3000 });
    await new Promise(r => setTimeout(r, 700));
    expect(callsOf('getDashboardKpis')).toBe(antes + 1);
  });

  it('avisa en lenguaje simple cuando el rango pasa de 1 año y permite quitar la comparación', async () => {
    const u = user();
    render(<Reports />);
    await screen.findByText('grafica-ventas', {}, { timeout: 15000 });
    expect(screen.queryByText(/Este rango es largo/)).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Últimos 12 meses' }));
    expect(screen.queryByText(/Este rango es largo/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: new Date(Date.now() - 500 * 86_400_000).toISOString().slice(0, 10) } });
    const aviso = await screen.findByText(/Este rango es largo/);
    expect(aviso.textContent).toMatch(/puede tardar/);
    await u.click(within(aviso).getByRole('button', { name: /Quitar comparación/ }));
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });
});

describe('ReportLoading', () => {
  it('pasados 2 s dice «Calculando…» con el tiempo transcurrido', async () => {
    vi.useFakeTimers();
    try {
      render(<ReportLoading />);
      expect(screen.getByRole('status')).toHaveTextContent('Cargando…');
      await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
      expect(screen.getByRole('status')).toHaveTextContent('Calculando… 3 s');
    } finally {
      vi.useRealTimers();
    }
  });
});
