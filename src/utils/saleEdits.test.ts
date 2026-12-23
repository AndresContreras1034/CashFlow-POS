import { describe, expect, it } from 'vitest';
import { decidedLabel, isOpen, lineChangeText, needsAttention } from './saleEdits';

describe('ediciones de ventas', () => {
  it('solo espera decisión lo que está en revisión o huérfano', () => {
    expect(isOpen({ status: 'en_revision' })).toBe(true);
    expect(isOpen({ status: 'orphan' })).toBe(true);
    expect(isOpen({ status: 'applied' })).toBe(false);
    expect(isOpen({ status: 'rejected' })).toBe(false);
  });

  it('dice quién decidió', () => {
    expect(decidedLabel({ status: 'applied', decided_by: 'automático', folded: false })).toContain('sola');
    expect(decidedLabel({ status: 'applied', decided_by: 'Andrés', folded: false })).toBe('Decidió Andrés');
    expect(decidedLabel({ status: 'en_revision', decided_by: null, folded: false })).toContain('tu decisión');
    expect(decidedLabel({ status: 'applied', decided_by: 'automático', folded: true })).toContain('antes de enviarse');
  });

  it('describe cada línea cambiada', () => {
    const state = (quantity: number) => ({ quantity, unit_price: 100, discount: 0 });
    expect(lineChangeText({ barcode: 'A', name: 'A', kind: 'changed', before: state(6), after: state(4) })).toBe('6 → 4 uds');
    expect(lineChangeText({ barcode: 'A', name: 'A', kind: 'removed', before: state(3), after: null })).toBe('se quitó (3 uds)');
    expect(lineChangeText({ barcode: 'A', name: 'A', kind: 'added', before: null, after: state(2) })).toBe('se añadió (2 uds)');
    expect(lineChangeText({ barcode: 'A', name: 'A', kind: 'changed', before: state(2), after: state(2) })).toContain('precio');
  });

  it('cuenta lo que necesita atención en una jornada', () => {
    expect(needsAttention({ en_revision: 1, rejected: 2, orphan: 0 })).toBe(3);
    expect(needsAttention({ en_revision: 0, rejected: 0, orphan: 0 })).toBe(0);
  });
});
