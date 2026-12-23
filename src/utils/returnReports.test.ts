import { describe, expect, it } from 'vitest';
import {
  RETURN_REASONS, RETURN_REASON_LABEL, longDate, returnableByProduct, validationLabel, kindOfReason, type SaleOption, mergeItems, newReturnId, returnReportText, toExportReport, totalUnits,
  validateReturnDraft, type ReturnDraft,
} from './returnReports';

const draft = (patch: Partial<ReturnDraft> = {}): ReturnDraft => ({
  reportDate: '2026-12-21', storeId: 'store-1', storeName: 'Tienda La Esquina', reason: 'damaged', note: '',
  items: [{ productId: '7700000000043', name: 'Gomitas Trululu 80 g', quantity: 2 }], saleLocalId: 118, ...patch,
});

describe('validación del informe de devolución', () => {
  it('acepta un informe completo', () => {
    expect(validateReturnDraft(draft(), '2026-12-22')).toBeNull();
  });
  it('pide tienda, motivo y productos', () => {
    expect(validateReturnDraft(draft({ storeName: '' }), '2026-12-22')).toMatch(/tienda/i);
    expect(validateReturnDraft(draft({ reason: '' }), '2026-12-22')).toMatch(/motivo/i);
    expect(validateReturnDraft(draft({ items: [] }), '2026-12-22')).toMatch(/producto/i);
  });
  it('«otro» exige nota; los demás motivos no', () => {
    expect(validateReturnDraft(draft({ reason: 'other', note: '  ' }), '2026-12-22')).toMatch(/nota es obligatoria/i);
    expect(validateReturnDraft(draft({ reason: 'other', note: 'Se mojó' }), '2026-12-22')).toBeNull();
    expect(validateReturnDraft(draft({ reason: 'expired' }), '2026-12-22')).toBeNull();
  });
  it('solo cantidades enteras mayores que cero', () => {
    for (const quantity of [0, -1, 1.5, Number.NaN]) {
      expect(validateReturnDraft(draft({ items: [{ name: 'X', quantity }] }), '2026-12-22')).toMatch(/entero/);
    }
  });
  it('no admite fechas futuras ni mal formadas', () => {
    expect(validateReturnDraft(draft({ reportDate: '2026-12-23' }), '2026-12-22')).toMatch(/futura/);
    expect(validateReturnDraft(draft({ reportDate: '' }), '2026-12-22')).toMatch(/fecha/i);
  });
});

describe('utilidades del informe', () => {
  it('une renglones repetidos', () => {
    expect(mergeItems([
      { productId: 'a', name: 'A', quantity: 1 }, { productId: 'a', name: 'A', quantity: 2 }, { name: ' b ', quantity: 1 },
    ])).toEqual([{ productId: 'a', name: 'A', quantity: 3 }, { name: 'b', quantity: 1 }]);
  });
  it('lo que viaja no lleva campos internos ni claves vacías', () => {
    const record = { id: 'u', createdAt: '2026-12-21T15:00:00.000Z', reportDate: '2026-12-21', storeName: 'T', reason: 'expired' as const,
      note: '  ', items: [{ name: 'A', quantity: 1 }], workerId: 'w1', sentExportId: null };
    const out = toExportReport(record as never);
    expect(out).toEqual({ id: 'u', createdAt: '2026-12-21T15:00:00.000Z', reportDate: '2026-12-21', storeName: 'T', reason: 'expired', items: [{ name: 'A', quantity: 1 }] });
    expect('workerId' in out || 'note' in out || 'storeId' in out).toBe(false);
  });
  it('los UUID son v4 y distintos', () => {
    const a = newReturnId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newReturnId()).not.toBe(a);
  });
  it('arma el texto para compartir', () => {
    const text = returnReportText(toExportReport(draftRecord()), 'Andrés Rojas');
    expect(text).toContain('Tienda: Tienda La Esquina');
    expect(text).toContain('Motivo: ' + RETURN_REASON_LABEL.damaged);
    expect(text).toContain('• 2 × Gomitas Trululu 80 g');
    expect(text).toContain('no cambia el inventario');
    expect(totalUnits(draftRecord())).toBe(2);
    expect(longDate('2026-01-05')).toBe('5 ene 2026');
  });
});

function draftRecord() {
  return { id: 'u', createdAt: '2026-12-21T15:00:00.000Z', reportDate: '2026-12-21', storeName: 'Tienda La Esquina', reason: 'damaged' as const,
    items: [{ name: 'Gomitas Trululu 80 g', quantity: 2 }] };
}


const sale: SaleOption = {
  saleLocalId: 118, createdAt: '2026-12-21T10:00:00-05:00', total: 1_500_000,
  lines: [{ productId: '7700000000043', name: 'Gomitas Trululu 80 g', quantity: 5 }],
};
const report = (id: string, quantity: number, patch: Record<string, unknown> = {}) => ({
  id, workerId: 'w1', createdAt: 'x', reportDate: '2026-12-21', storeName: 'T', reason: 'damaged' as const,
  items: [{ productId: '7700000000043', name: 'G', quantity }], sentExportId: null, saleLocalId: 118, ...patch,
});

describe('M3: devolución atribuida a una venta', () => {
  it('el motivo «se arrepintió» se ofrece y viaja como kind=regret', () => {
    expect(RETURN_REASONS).toContain('regret');
    expect(kindOfReason('regret')).toBe('regret');
    expect(kindOfReason('damaged')).toBe('return');
    const exported = toExportReport({
      id: 'r', createdAt: 'c', reportDate: '2026-12-21', storeName: 'T', reason: 'regret',
      items: [{ name: 'A', quantity: 1 }], saleLocalId: 118,
    });
    expect(exported).toMatchObject({ kind: 'regret', saleLocalId: 118, reason: 'regret' });
  });

  it('de una venta existente: válida con cantidades dentro de lo vendido', () => {
    const limits = returnableByProduct(sale, []);
    expect(validateReturnDraft(draft(), '2026-12-22', limits)).toBeNull();
  });

  it('sin elegir venta ni «Sin venta registrada» se bloquea', () => {
    expect(validateReturnDraft(draft({ saleLocalId: undefined }), '2026-12-22')).toMatch(/venta de origen/i);
  });

  it('«Sin venta registrada» con nota pasa; sin nota (o muy corta) se bloquea', () => {
    const none = { saleLocalId: undefined, noSale: true };
    expect(validateReturnDraft(draft({ ...none, note: 'Mercancía anterior al celular' }), '2026-12-22')).toBeNull();
    expect(validateReturnDraft(draft({ ...none, note: '' }), '2026-12-22')).toMatch(/nota es obligatoria/i);
    expect(validateReturnDraft(draft({ ...none, note: 'ok' }), '2026-12-22')).toMatch(/nota es obligatoria/i);
  });

  it('un arrepentimiento también exige venta o nota', () => {
    expect(validateReturnDraft(draft({ reason: 'regret', saleLocalId: undefined, noSale: true }), '2026-12-22')).toMatch(/nota/i);
    expect(validateReturnDraft(draft({ reason: 'regret' }), '2026-12-22', returnableByProduct(sale, []))).toBeNull();
  });

  it('cantidad mayor a lo vendido se bloquea', () => {
    const limits = returnableByProduct(sale, []);
    const over = draft({ items: [{ productId: '7700000000043', name: 'Gomitas', quantity: 6 }] });
    expect(validateReturnDraft(over, '2026-12-22', limits)).toMatch(/solo se pueden devolver 5/);
  });

  it('descuenta lo ya declarado en otros informes de esa venta, salvo rechazados y el que se edita', () => {
    const prior = [report('a', 2), report('b', 2, { validationStatus: 'rejected' }), report('c', 1, { saleLocalId: 999 })];
    expect(returnableByProduct(sale, prior).get('7700000000043')!.max).toBe(3);
    expect(returnableByProduct(sale, prior, 'a').get('7700000000043')!.max).toBe(5);
    const four = draft({ items: [{ productId: '7700000000043', name: 'Gomitas', quantity: 4 }] });
    expect(validateReturnDraft(four, '2026-12-22', returnableByProduct(sale, prior))).toMatch(/solo se pueden devolver 3/);
    const all = [report('a', 5)];
    expect(validateReturnDraft(draft(), '2026-12-22', returnableByProduct(sale, all))).toMatch(/ya no queda nada/);
  });

  it('un producto que no está en la venta se bloquea', () => {
    const other = draft({ items: [{ productId: '999', name: 'Otro', quantity: 1 }] });
    expect(validateReturnDraft(other, '2026-12-22', returnableByProduct(sale, []))).toMatch(/no está en la venta/);
  });

  it('etiquetas de validación: pendiente, validada, rechazada, ajustada (e informe viejo = pendiente)', () => {
    expect(validationLabel({})).toBe('Pendiente');
    expect(validationLabel({ validationStatus: 'accepted' })).toBe('Validada');
    expect(validationLabel({ validationStatus: 'rejected' })).toBe('Rechazada');
    expect(validationLabel({ validationStatus: 'adjusted' })).toBe('Ajustada');
  });

  it('un informe viejo sin campos nuevos sale idéntico', () => {
    const old = { id: 'r', createdAt: 'c', reportDate: '2026-12-01', storeName: 'T', reason: 'damaged' as const, items: [{ name: 'A', quantity: 1 }] };
    expect(toExportReport(old)).toEqual(old);
  });
});
