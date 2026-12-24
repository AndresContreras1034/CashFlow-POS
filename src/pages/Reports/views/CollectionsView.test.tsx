import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => null }));
vi.mock('../../../context/AppContext', () => ({
  useSettings: () => ({ settings: { timezone: 'America/Bogota', currency_decimals: 0 } }),
}));

import CollectionsView from './CollectionsView';
import { collectionMessage, dormantCsv, monthsOwedText, receivablesCsv } from '../../../utils/collections';
import type { DormantCapital, StoreReceivable } from '../../../services/receivables.service';

const store: StoreReceivable = {
  customer_id: 1, store_name: 'Tienda Sol', unlinked: false, worker_name: 'Ana', debt: 700000, buckets: [100000, 0, 0, 600000],
  overdue: 600000, fiados: 2, max_days: 90, over_30_bps: 8571, paid_ratio_bps: 3636, sales_12m: 1200000, months_owed_x100: 700,
  risk: 'red', reason: 'Tiene deuda de más de 60 días',
};

describe('cobros y capital', () => {
  it('pide los datos al mostrarse: mientras llegan dice «Cargando»', () => {
    const html = renderToStaticMarkup(<MemoryRouter><CollectionsView filter={{ date_from: '2026-12-01', date_to: '2026-12-23', granularity: 'day', compare_previous: false, compare_year_over_year: false }} /></MemoryRouter>);
    expect(html).toContain('Fiados por cobrar');
    expect(html).toContain('Mercancía que no se mueve');
    expect(html).toContain('Quién rinde');
    expect(html).toContain('Qué comprar');
    expect(html).toContain('Cómo te pagan');
    expect(html).toContain('Esta semana contra la pasada');
    expect(html).toContain('Qué productos te dejan plata');
    expect(html).toContain('Descuentos y regalos');
    expect(html).toContain('Devoluciones: qué, por qué y de quién');
    expect(html.match(/Cargando…/g)?.length).toBe(9);
  });

  it('el mensaje de cobro no trae jerga y el CSV lleva cada cubeta', () => {
    const message = collectionMessage(store, 0);
    expect(message).toContain('2 fiados');
    expect(message).toContain('más de 60 días');
    const csv = receivablesCsv([store], '2026-12-23', 0);
    expect(csv.filename).toBe('fiados-por-cobrar-2026-12-23.csv');
    expect(csv.rows[0]).toEqual(['Tienda Sol', 'Ana', 'Rojo', 'Tiene deuda de más de 60 días', '7000', '1000', '0', '0', '6000', '6000', 2, 90]);
    expect(monthsOwedText(240)).toBe('2,4 meses de compra');
    expect(monthsOwedText(null)).toBe('Sin compras en 12 meses');
  });

  it('el CSV de capital marca los productos sin costo', () => {
    const report: DormantCapital = {
      today: '2026-12-23', inventory_value: 1, dormant_value: 1, dormant_from: 61, dormant_share_bps: 100, buckets: [], truncated: false,
      products: [{ variant_id: 1, product_name: 'Jabón', attributes: {}, category_name: 'Aseo', stock_milli: 2500, cost: 0, value: 0, cost_missing: true, last_sale: null, last_entry: null, days_idle: 70 }],
    };
    const csv = dormantCsv(report, 0);
    expect(csv.rows[0]).toEqual(['Jabón', 'Aseo', '2,5', '0', '0', 70, '', '', 'Sí']);
  });
});
