import { describe, expect, it } from 'vitest';
import {
  abbreviatedNames, baselineOf, diffInventory, evaluateInventory, hasChanges, inventoryNoticeText, readBaseline, writeBaseline,
} from './inventoryChanges';

const e = (id: number, name: string, stock: number) => ({ id, name, stock });

describe('diffInventory', () => {
  it('sin base anterior no avisa', () => {
    expect(hasChanges(diffInventory(null, [e(1, 'A', 5)]))).toBe(false);
  });
  it('separa lo que subió de lo que se agotó y calla lo demás', () => {
    const base = baselineOf([e(1, 'Arequipe', 0), e(2, 'Leche', 4), e(3, 'Pan', 9), e(4, 'Sal', 3), e(5, 'Té', 0)]);
    const next = [e(1, 'Arequipe', 12), e(2, 'Leche', 0), e(3, 'Pan', 7), e(4, 'Sal', 3), e(5, 'Té', 0), e(6, 'Nuevo', 5), e(7, 'Nuevo sin stock', 0)];
    const result = diffInventory(base, next);
    expect(result.risen.map(item => item.name)).toEqual(['Arequipe', 'Nuevo']);
    expect(result.soldOut.map(item => item.name)).toEqual(['Leche']);
  });
  it('un negativo que sigue sin existencias no es «se agotó»', () => {
    const result = diffInventory({ 1: -2 }, [e(1, 'A', 0)]);
    expect(hasChanges(result)).toBe(false);
  });
  it('de 3 a -1 sí se agotó', () => {
    expect(diffInventory({ 1: 3 }, [e(1, 'A', -1)]).soldOut).toHaveLength(1);
  });
});

describe('textos', () => {
  it('singular, plural y solo agotados', () => {
    expect(inventoryNoticeText({ risen: [{ id: 1, name: 'A', from: 0, to: 1 }], soldOut: [] })).toBe('Llegó mercancía: 1 producto subió');
    const two = { id: 1, name: 'A', from: 0, to: 1 };
    expect(inventoryNoticeText({ risen: [two, two], soldOut: [two] })).toBe('Llegó mercancía: 2 productos subieron / 1 se agotó');
    expect(inventoryNoticeText({ risen: [], soldOut: [two, two] })).toBe('Cambió el inventario: 2 se agotaron');
  });
  it('abrevia la lista', () => {
    const list = ['A', 'B', 'C', 'D', 'E'].map(name => ({ name }));
    expect(abbreviatedNames(list)).toBe('A, B, C y 2 más');
    expect(abbreviatedNames(list.slice(0, 2))).toBe('A, B');
    expect(abbreviatedNames([{ name: 'A' }, { name: 'A' }])).toBe('A');
  });
});

describe('evaluateInventory', () => {
  const entries = [e(1, 'A', 5)];
  it('primera vez: guarda la base, sin aviso', () => {
    const result = evaluateInventory(null, 's1', entries);
    expect(result.changes).toBeNull();
    expect(result.baseline).toEqual({ snapshotId: 's1', stock: { 1: 5 } });
  });
  it('mismo snapshot: actualiza el stock sin avisar (ventas propias)', () => {
    const result = evaluateInventory({ snapshotId: 's1', stock: { 1: 9 } }, 's1', entries);
    expect(result.changes).toBeNull();
    expect(result.baseline.stock).toEqual({ 1: 5 });
  });
  it('snapshot nuevo con cambios avisa; sin cambios calla', () => {
    expect(evaluateInventory({ snapshotId: 's1', stock: { 1: 2 } }, 's2', entries).changes?.risen).toHaveLength(1);
    expect(evaluateInventory({ snapshotId: 's1', stock: { 1: 5 } }, 's2', entries).changes).toBeNull();
  });
});

describe('baseline guardada', () => {
  it('ida y vuelta y datos dañados', () => {
    const data: Record<string, string> = {};
    const storage = { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; } };
    writeBaseline({ snapshotId: 's', stock: { 1: 2 } }, storage);
    expect(readBaseline(storage)).toEqual({ snapshotId: 's', stock: { 1: 2 } });
    Object.keys(data).forEach(k => { data[k] = '{no json'; });
    expect(readBaseline(storage)).toBeNull();
  });
});
