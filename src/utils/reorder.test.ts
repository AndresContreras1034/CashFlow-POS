import { describe, expect, it } from 'vitest';
import type { ReorderLine, ReorderReport, SupplierOrder } from '../services/receivables.service';
import { coverageText, orderMessage, reorderCsv, reorderHeadline } from './collections';

const line: ReorderLine = {
  variant_id: 1, product_name: 'Chocolate', attributes: { Sabor: 'Leche' }, category_name: 'Dulces', stock_milli: 5000, stock_min: 0,
  incoming_milli: 0, sold_milli: 28000, daily_milli: 1000, coverage_days_x10: 50, lead_days: 7, suggested_qty: 19, cost: 500,
  estimated_cost: 9500, cost_missing: false, urgency: 'red', trend_changed: false, recent_daily_milli: 1000,
};
const order: SupplierOrder = { supplier_id: 3, supplier_name: 'Distribuidora Ana', lead_days: 7, lines: [line, { ...line, variant_id: 2, product_name: 'Gomitas', attributes: null, suggested_qty: 9, cost_missing: true, estimated_cost: 0, urgency: 'amber' }], estimated_cost: 9500, urgent: 1 };
const report: ReorderReport = { today: '2026-12-24', window_days: 28, target_days: 14, products: 2, estimated_cost: 9500, stockout_before_arrival: 1, negative_stock: 0, suppliers: [order], truncated: false };

describe('qué comprar', () => {
  it('la tarjeta de arriba dice qué pedir y cuánto se agota antes de que llegue', () => {
    expect(reorderHeadline(report, 0)).toContain('Hoy conviene pedir 2 productos por');
    expect(reorderHeadline(report, 0)).toContain('1 se agota antes de que llegue el pedido.');
    expect(reorderHeadline({ ...report, products: 0, suppliers: [] }, 0)).toBe('Hoy no hace falta pedir nada.');
  });

  it('el mensaje de pedido y la cobertura son legibles', () => {
    expect(orderMessage(order)).toBe('Pedido para Distribuidora Ana:\n- Chocolate (Sabor: Leche): 19\n- Gomitas: 9');
    expect(coverageText(0)).toBe('Agotado');
    expect(coverageText(52)).toBe('5,2 días');
  });

  it('el CSV trae una fila por producto con su proveedor y marca lo que no tiene costo', () => {
    const csv = reorderCsv(report, 0);
    expect(csv.rows).toHaveLength(2);
    expect(csv.rows[0][0]).toBe('Distribuidora Ana');
    expect(csv.rows[1][12]).toBe('Sí');
    expect(csv.filename).toBe('que-comprar-2026-12-24.csv');
  });
});
