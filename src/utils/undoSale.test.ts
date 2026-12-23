import { describe, expect, it } from 'vitest';
import { UNDO_REASON, UNDO_WINDOW_MS, undoBlockedText, undoLeftText, undoVerdict, type UndoFacts } from './undoSale';

const T0 = Date.parse('2026-12-23T15:00:00.000Z');
const facts = (patch: Partial<UndoFacts> = {}): UndoFacts => ({
  status: 'completed', createdAt: new Date(T0).toISOString(), sent: false, hasFollowUps: false, ...patch,
});

describe('undoVerdict (≤ 5 min y sin enviar)', () => {
  it('se puede justo al hacerla y hasta el minuto 5 exacto', () => {
    expect(undoVerdict(facts(), T0)).toEqual({ kind: 'can', expiresAt: T0 + UNDO_WINDOW_MS });
    expect(undoVerdict(facts(), T0 + UNDO_WINDOW_MS).kind).toBe('can');
  });
  it('un milisegundo después del plazo ya es tarde', () => {
    expect(undoVerdict(facts(), T0 + UNDO_WINDOW_MS + 1)).toEqual({ kind: 'late' });
  });
  it('una venta ya enviada no se deshace aunque sea reciente', () => {
    expect(undoVerdict(facts({ sent: true }), T0)).toEqual({ kind: 'sent' });
  });
  it('con devolución o abono no se deshace', () => {
    expect(undoVerdict(facts({ hasFollowUps: true }), T0)).toEqual({ kind: 'followups' });
  });
  it('fecha ilegible = tarde (nunca se deja deshacer a ciegas)', () => {
    expect(undoVerdict(facts({ createdAt: 'basura' }), T0)).toEqual({ kind: 'late' });
  });
  it('ya anulada: «deshecha» si fue por este botón, «anulada» si no', () => {
    expect(undoVerdict(facts({ status: 'cancelled', voidReason: UNDO_REASON }), T0)).toEqual({ kind: 'done' });
    expect(undoVerdict(facts({ status: 'cancelled', voidReason: 'otra' }), T0)).toEqual({ kind: 'cancelled' });
    expect(undoVerdict(facts({ status: 'refunded' }), T0)).toEqual({ kind: 'cancelled' });
  });
  it('los textos de bloqueo llevan al flujo existente (editar / arrepentimiento)', () => {
    for (const kind of ['sent', 'late', 'followups'] as const) {
      expect(undoBlockedText({ kind })).toMatch(/Editar venta.*Arrepentimiento/);
    }
    expect(undoBlockedText({ kind: 'can', expiresAt: 0 })).toBeNull();
    expect(undoBlockedText({ kind: 'done' })).toBeNull();
  });
  it('texto de tiempo restante', () => {
    expect(undoLeftText(T0 + 240_000, T0)).toBe('quedan 4 min');
    expect(undoLeftText(T0 + 40_000, T0)).toBe('quedan 40 s');
    expect(undoLeftText(T0 - 5, T0)).toBe('quedan 0 s');
  });
});
