import { describe, expect, it } from 'vitest';
import type { SellerReport } from '../types/sellerReports';
import {
  acceptedUnits,
  buildSuggestion,
  canReturnMoney,
  needsSaleConfirmation,
  saleLabel,
  normalizeName,
  suggestedQuantity,
  summaryToCsv,
  totalUnits,
  unmappedItems,
} from './sellerReports';

const report: SellerReport = {
  id: 1, report_id: 'u', worker_id: 'w1', worker_name: 'Andrés', store_id: 'TDA:5',
  store_name: 'La Esquina', customer_id: 5, report_date: '2026-12-22',
  reported_at: '2026-12-22T15:00:00Z', reason_code: 'damaged', note: null, status: 'pendiente',
  sale_return_id: null, handled_by: null, handled_at: null, handled_note: null,
  validation_status: 'por_validar', validated_by: null, validated_at: null, validation_note: null,
  stock_applied: false,
  kind: 'return', sale_id: null, sale_number: null, sale_local_id: null, sale_invoice: null,
  sale_created_at: null, sale_total: null, sale_link: 'none', linked_by: null, linked_at: null,
  money_returned: false,
  items: [{ product_id: null, name: 'Gomitas 80 g', quantity: 3 }, { product_id: null, name: 'Chicle', quantity: 2 }],
};

describe('informes de vendedores', () => {
  it('suma unidades', () => expect(totalUnits(report)).toBe(5));

  it('normaliza tildes y mayúsculas', () => expect(normalizeName('  CAFÉ  Molido ')).toBe('cafe molido'));

  it('sugiere cantidad solo si el nombre coincide y la limita a lo disponible', () => {
    const items = buildSuggestion(report).items;
    expect(suggestedQuantity('gomitas 80 G', items, 10)).toBe('3');
    expect(suggestedQuantity('Gomitas 80 g', items, 2)).toBe('2');
    expect(suggestedQuantity('Chocolatina', items, 10)).toBe('');
    expect(suggestedQuantity('', items, 10)).toBe('');
    expect(suggestedQuantity('Gomitas 80 g', items, 0)).toBe('');
  });

  it('la sugerencia lleva tienda, motivo y cliente solo si se conoce', () => {
    const suggestion = buildSuggestion(report);
    expect(suggestion.customer).toEqual({ id: 5, name: 'La Esquina' });
    expect(suggestion.reason).toBe('damaged');
    expect(buildSuggestion({ ...report, customer_id: null }).customer).toBeNull();
  });
});


describe('validación de devoluciones', () => {
  const report = {
    items: [
      { id: 1, product_id: '1', name: 'A', quantity: 4, accepted_qty: 3, variant_id: 7 },
      { id: 2, product_id: null, name: '=cmd', quantity: 2, accepted_qty: null, variant_id: null },
    ],
  };

  it('cuenta lo aceptado y señala lo que no existe en el inventario', () => {
    expect(acceptedUnits(report)).toBe(3);
    expect(unmappedItems(report).map(item => item.name)).toEqual(['=cmd']);
  });

  it('el CSV del informe neutraliza fórmulas', () => {
    const row = {
      key: 'k', label: '=cmd', reports: 1, declared_units: 2, pending_units: 2, accepted_units: 0,
      rejected_units: 0, declared_value: 20000, pending_value: 20000, accepted_value: 0, unmapped_units: 2,
    };
    const csv = summaryToCsv('Producto', [row], r => r.label);
    expect(csv.split('\n')[1].startsWith("'=cmd")).toBe(true);
    expect(csv.split('\n')[1]).toContain('200');
  });
});

describe('atribución a una venta y arrepentimiento', () => {
  it('«regret» se sugiere como «otro» con su nota, porque sale_returns no lo admite', () => {
    const regret: SellerReport = { ...report, reason_code: 'regret', kind: 'regret', note: 'las gomitas' };
    const suggestion = buildSuggestion(regret);
    expect(suggestion.reason).toBe('other');
    expect(suggestion.note).toBe('Se arrepintió: las gomitas');
  });

  it('muestra la venta atribuida: la del PC si está vinculada, si no la que declaró el celular', () => {
    expect(saleLabel(report)).toBe('—');
    expect(saleLabel({ ...report, sale_local_id: 118, sale_invoice: 'W1-118', sale_link: 'pending' })).toBe('W1-118');
    expect(saleLabel({ ...report, sale_local_id: 118, sale_link: 'pending' })).toBe('Venta local 118');
    expect(saleLabel({ ...report, sale_link: 'linked', sale_id: 7, sale_number: 'W1-118' })).toBe('W1-118');
    expect(saleLabel({ ...report, sale_link: 'linked', sale_id: 7 })).toBe('Venta #7');
  });

  it('pide confirmar solo si declaró una venta que no está vinculada', () => {
    expect(needsSaleConfirmation(report)).toBe(false);
    expect(needsSaleConfirmation({ ...report, sale_local_id: 5, sale_link: 'pending' })).toBe(true);
    expect(needsSaleConfirmation({ ...report, sale_local_id: 5, sale_link: 'mismatch' })).toBe(true);
    expect(needsSaleConfirmation({ ...report, sale_local_id: 5, sale_link: 'linked' })).toBe(false);
  });

  it('la devolución de dinero exige informe validado, vinculado y sin otra hecha', () => {
    const done: SellerReport = {
      ...report, validation_status: 'accepted', sale_link: 'linked', sale_id: 7,
      items: [{ product_id: null, name: 'G', quantity: 2, accepted_qty: 2 }],
    };
    expect(canReturnMoney(done)).toBe(true);
    expect(canReturnMoney({ ...done, money_returned: true })).toBe(false);
    expect(canReturnMoney({ ...done, sale_link: 'none' })).toBe(false);
    expect(canReturnMoney({ ...done, validation_status: 'por_validar' })).toBe(false);
    expect(canReturnMoney({ ...done, validation_status: 'rejected' })).toBe(false);
  });
});

import { batchAcceptBlock, isAwaitingValidation } from './sellerReports';

describe('aceptar informes en lote: solo los que no necesitan revisión', () => {
  const mapped = { ...report, items: report.items.map((item, index) => ({ ...item, id: index + 1, variant_id: 10 + index })) };
  it('un informe normal y con productos conocidos se puede aceptar', () => {
    expect(isAwaitingValidation(mapped)).toBe(true);
    expect(batchAcceptBlock(mapped)).toBeNull();
  });
  it('una venta declarada sin vincular exige revisión individual', () => {
    expect(batchAcceptBlock({ ...mapped, sale_local_id: 12, sale_link: 'mismatch' })).toContain('no está vinculada');
    expect(batchAcceptBlock({ ...mapped, sale_local_id: 12, sale_link: 'linked' })).toBeNull();
  });
  it('un producto que no existe en el inventario exige revisión individual', () => {
    const unknown = { ...mapped, items: [...mapped.items, { product_id: null, name: 'Raro', quantity: 1, variant_id: null }] };
    expect(batchAcceptBlock(unknown)).toContain('no existen en el inventario');
  });
  it('uno ya validado o sin unidades no entra', () => {
    expect(batchAcceptBlock({ ...mapped, validation_status: 'accepted' })).toContain('Ya no está por validar');
    expect(batchAcceptBlock({ ...mapped, items: [] })).toContain('No trae unidades');
  });
});
