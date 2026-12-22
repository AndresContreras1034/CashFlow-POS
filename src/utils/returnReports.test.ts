import { describe, expect, it } from 'vitest';
import {
  RETURN_REASON_LABEL, longDate, mergeItems, newReturnId, returnReportText, toExportReport, totalUnits,
  validateReturnDraft, type ReturnDraft,
} from './returnReports';

const draft = (patch: Partial<ReturnDraft> = {}): ReturnDraft => ({
  reportDate: '2026-12-21', storeId: 'store-1', storeName: 'Tienda La Esquina', reason: 'damaged', note: '',
  items: [{ productId: '7700000000043', name: 'Gomitas Trululu 80 g', quantity: 2 }], ...patch,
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
