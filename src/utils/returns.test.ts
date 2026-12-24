import { describe, expect, it } from 'vitest';
import type { SaleReturn } from '../types/returns';
import { deliveryLabel, parseQuantity, reasonNeedsNote, registeredOnNote, returnsToCsv } from './returns';

const row = (patch: Partial<SaleReturn> = {}): SaleReturn => ({
  id: 7, sale_id: 12, customer_id: null, customer_name: 'Tienda "La 20"; centro',
  route_id: null, deliverer_id: null, deliverer_name: null, return_date: '2026-12-20',
  reason_code: 'damaged', reason_note: '=cmd', status: 'confirmed',
  total_value: 123_450, total_tax: 19_712, total_units: 3, created_by: 'ana',
  created_at: '2026-12-20T10:00:00Z', voided_at: null, void_reason: null, voided_by: null,
  ...patch,
});

describe('parseQuantity', () => {
  it('acepta enteros entre 0 y el máximo', () => {
    expect(parseQuantity('3', 5)).toBe(3);
    expect(parseQuantity(' 5 ', 5)).toBe(5);
    expect(parseQuantity('0', 5)).toBe(0);
  });
  it.each(['', '6', '-1', '1.5', '1,5', 'abc', '1e2', '99999999999999999999'])('rechaza «%s»', text => {
    expect(parseQuantity(text, 5)).toBeNull();
  });
});

describe('motivo y entregador', () => {
  it('solo «Otro» exige nota', () => {
    expect(reasonNeedsNote('other')).toBe(true);
    expect(reasonNeedsNote('damaged')).toBe(false);
  });
  it('no inventa nombres', () => {
    expect(deliveryLabel(row())).toBe('—');
    expect(deliveryLabel(row({ deliverer_id: 4 }))).toBe('Entregador sin nombre guardado');
    expect(deliveryLabel(row({ deliverer_name: 'Luis' }))).toBe('Luis');
  });
});

describe('returnsToCsv', () => {
  it('usa BOM, «;» y coma decimal sin flotantes', () => {
    const csv = returnsToCsv([row()], 2);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0].split(';')).toHaveLength(11);
    expect(lines[1]).toContain(';1234,50');
    expect(lines[1]).not.toContain('197,12');
    expect(lines[1]).toContain('"Tienda ""La 20""; centro"');
  });
  it('neutraliza fórmulas y redondea al decimal de la moneda', () => {
    const line = returnsToCsv([row({ total_value: 123_450 })], 0).split('\r\n')[1];
    expect(line).toContain("'=cmd");
    expect(line).toContain(';1235');
    expect(line).not.toContain(';197');
  });
});

describe('registeredOnNote', () => {
  it('no avisa si se registró el mismo día de la fecha de la devolución', () => {
    expect(registeredOnNote('2026-12-20', '2026-12-20T15:00:00Z', 'America/Bogota')).toBe('');
  });
  it('avisa con la fecha de registro cuando es otro día', () => {
    expect(registeredOnNote('2026-11-12', '2026-12-24T15:00:00Z', 'America/Bogota')).toBe('registrada el 2026-12-24');
  });
  it('usa la zona del negocio: las 02:00 UTC del 21 son el 20 en Bogotá', () => {
    expect(registeredOnNote('2026-12-20', '2026-12-21T02:00:00Z', 'America/Bogota')).toBe('');
    expect(registeredOnNote('2026-12-20', '2026-12-21T02:00:00Z', 'UTC')).toBe('registrada el 2026-12-21');
  });
  it('con datos inválidos no inventa un aviso', () => {
    expect(registeredOnNote('2026-12-20', 'ayer', 'America/Bogota')).toBe('');
    expect(registeredOnNote('2026-12-20', '2026-12-21T02:00:00Z', 'No/Existe')).toBe('');
  });
});

describe('motivo «regret» de los informes del vendedor', () => {
  it('tiene etiqueta en informes, pero no se ofrece como motivo de devolución de dinero', async () => {
    const { SELLER_REASON_LABELS, REASON_CODES, sellerReasonLabel } = await import('./returns');
    expect(SELLER_REASON_LABELS.regret).toBe('Se arrepintió');
    expect(REASON_CODES).not.toContain('regret');
    expect(sellerReasonLabel('damaged')).toBe('Producto dañado');
    expect(sellerReasonLabel('algo_nuevo')).toBe('algo_nuevo');
  });
});
