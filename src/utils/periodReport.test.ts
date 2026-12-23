import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import { parsePeriod, periodRange, summarizePeriod } from './periodReport';
import { summarizeWeek } from './weekReport';
import { paymentLines } from './saleCollection';
import type { ReturnReportRecord } from './returnReports';

let next = 1;
const sale = (over: Partial<SaleDetail> & { total: number }): SaleDetail => ({
  id: next++, customer_id: null, store_id: 's1', subtotal: over.total, tax: 0, discount: 0, status: 'completed', notes: null,
  courtesy_reason: null, cash_received: null, change_given: null, created_by: 'w', created_at: '2026-12-22T15:00:00Z',
  voided_at: null, void_reason: null, voided_by: null,
  items: [{ id: 1, sale_id: 0, variant_id: 1, quantity: 2, unit_price: over.total / 2, unit_cost: null, discount: 0, tax: 0, subtotal: over.total }],
  payments: [], item_names: [{ item_id: 1, product_name: 'Arequipe', sku: null, attributes: {} }],
  ...over,
} as SaleDetail);
const names = (id: string) => ({ s1: 'La Esquina', s2: 'El Parque' } as Record<string, string>)[id];
const range = { from: '2026-12-22', to: '2026-12-22' };
const ret = (day: string, qty: number): ReturnReportRecord => ({
  id: `r${day}${qty}`, createdAt: day, reportDate: day, storeName: 'x', reason: 'damaged', items: [{ name: 'Arequipe', quantity: qty }],
  workerId: 'w', sentExportId: null,
});

describe('resumen por período', () => {
  it('rangos: hoy, lunes→hoy y día 1→hoy; filtro desconocido cae en hoy', () => {
    expect(periodRange('hoy', '2026-12-22')).toEqual({ from: '2026-12-22', to: '2026-12-22' });
    expect(periodRange('semana', '2026-12-22')).toEqual({ from: '2026-12-21', to: '2026-12-22' });
    expect(periodRange('mes', '2026-12-22')).toEqual({ from: '2026-12-01', to: '2026-12-22' });
    expect(parsePeriod('xx')).toBe('hoy');
    expect(parsePeriod('mes')).toBe('mes');
  });

  it('sin datos: todo en cero y listas vacías', () => {
    const s = summarizePeriod([], [], names, range);
    expect([s.sales, s.total, s.credit, s.collected, s.returnReports]).toEqual([0, 0, 0, 0, 0]);
    expect(s.methods).toEqual([]);
  });

  it('el total de ventas coincide con summarizeWeek (misma suma que salesByDayStore); anuladas no cuentan', () => {
    const sales = [sale({ total: 10_000 }), sale({ total: 5_000, store_id: 's2' }), sale({ total: 99_000, status: 'cancelled' })];
    const s = summarizePeriod(sales, [], names, range);
    const rows = [
      { day: '2026-12-22', storeId: 's1', sales: 1, total: 10_000, unsent: 0 },
      { day: '2026-12-22', storeId: 's2', sales: 1, total: 5_000, unsent: 0 },
    ];
    expect(s.total).toBe(summarizeWeek('2026-12-21', rows, []).total);
    expect(s.sales).toBe(2);
    expect(s.stores.map(x => [x.name, x.total])).toEqual([['La Esquina', 10_000], ['El Parque', 5_000]]);
    expect(s.products).toEqual([{ name: 'Arequipe', quantity: 4, total: 15_000 }]);
  });

  it('venta vieja con método y nueva «Pagado»/«Fiado»: métodos solo de las viejas', () => {
    const vieja = sale({ total: 8_000, payments: [{ id: 1, sale_id: 0, method: 'cash', amount: 8_000 }] });
    const nuevaPagada = sale({ total: 6_000, payment_mode: 'paid', paid_amount: 6_000, payments: [{ id: 2, sale_id: 0, method: 'cash', amount: 6_000, declared: false }] });
    const nuevaFiada = sale({ total: 4_000, payment_mode: 'mixed', paid_amount: 1_000, credit: { id: 'c', amount: 3_000, due_date: '2026-12-30' },
      payments: [{ id: 3, sale_id: 0, method: 'cash', amount: 1_000, declared: false }] });
    const s = summarizePeriod([vieja, nuevaPagada, nuevaFiada], [], names, range);
    expect(s.total).toBe(18_000);
    expect(s.credit).toBe(3_000);
    expect(s.collected).toBe(15_000);
    expect(s.hasLegacyMethods).toBe(true);
    expect(s.methods).toEqual([{ label: 'Pagado', amount: 7_000 }, { label: 'Fiado', amount: 3_000 }, { label: 'Efectivo', amount: 8_000 }]);
    expect(s.credits).toEqual([{ saleId: nuevaFiada.id, storeName: 'La Esquina', amount: 3_000, dueDate: '2026-12-30' }]);
    // mismas etiquetas que el historial
    expect(paymentLines(nuevaFiada).map(l => l.label)).toEqual(['Pagado', 'Fiado']);
  });

  it('solo ventas nuevas: no aparece ningún método viejo', () => {
    const s = summarizePeriod([sale({ total: 1_000, payment_mode: 'paid', payments: [{ id: 9, sale_id: 0, method: 'transfer', amount: 1_000, declared: false }] })], [], names, range);
    expect(s.hasLegacyMethods).toBe(false);
    expect(s.methods.map(m => m.label)).toEqual(['Pagado']);
  });

  it('devoluciones: solo las del rango, por producto', () => {
    const s = summarizePeriod([], [ret('2026-12-22', 3), ret('2026-12-22', 2), ret('2026-12-10', 9)], names, range);
    expect(s.returnReports).toBe(2);
    expect(s.returnUnits).toBe(5);
    expect(s.returns).toEqual([{ name: 'Arequipe', quantity: 5 }]);
  });

  it('tienda desconocida: «Sin tienda»', () => {
    expect(summarizePeriod([sale({ total: 1, store_id: null })], [], names, range).stores[0].name).toBe('Sin tienda');
  });
});
