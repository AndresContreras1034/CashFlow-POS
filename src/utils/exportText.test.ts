import { describe, expect, it } from 'vitest';
import { MAX_QUANTITY, toExportReport } from './returnReports';
import { safeText } from './exportText';

describe('safeText (M5 D-01): el PC rechaza «<», «>» y controles', () => {
  it('sustituye por equivalentes visuales y respeta salto de línea y tabulador', () => {
    expect(safeText('Faltaban < 5 cajas > 3')).toBe('Faltaban ‹ 5 cajas › 3');
    expect(safeText('a\u0000b\u0007c\nd\te')).toBe('a b c\nd\te');
    expect(safeText('Niño — 50% “ok”')).toBe('Niño — 50% “ok”');
  });
  it('el informe exportado ya no trae nada que el PC rechace', () => {
    const exported = toExportReport({
      id: 'r', createdAt: '2026-12-21T15:30:00.000Z', reportDate: '2026-12-21', storeName: 'Tienda <1>', reason: 'damaged',
      note: 'Caja < 5', items: [{ name: 'Gomitas <80 g>', quantity: 1 }],
    });
    expect(JSON.stringify(exported)).not.toMatch(/[<>]/);
  });
  it('el tope de cantidad es el del PC (10 000)', () => {
    expect(MAX_QUANTITY).toBe(10_000);
  });
});
