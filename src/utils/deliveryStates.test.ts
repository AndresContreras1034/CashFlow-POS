/** H-05: marcas de «el PC no pudo guardar esta entrega» (rejected) y su limpieza (resolved / ausente). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDeliveryStates, loadRejectedDeliveries, parseDeliveryResultStates, rejectedDeliveryText, type DeliveryResultState } from './deliveryStates';

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  });
});

const rejected = (id: string, note = 'La venta no existe o está anulada'): DeliveryResultState => ({ resultId: id, status: 'rejected', note });
const resolved = (id: string): DeliveryResultState => ({ resultId: id, status: 'resolved', note: 'Registrada a mano' });

describe('parseDeliveryResultStates', () => {
  it('limpia el texto, limita el largo y descarta ids repetidos, estados raros y basura', () => {
    const { states, skipped } = parseDeliveryResultStates([
      { resultId: 'a', status: 'rejected', note: 'uno\n\u0007  dos ' + 'x'.repeat(600), saleId: 41, at: 'ayer' },
      { resultId: 'a', status: 'resolved' },
      { resultId: 'b', status: 'pendiente' },
      { resultId: '', status: 'rejected' },
      { resultId: 'y'.repeat(65), status: 'rejected' },
      null, 'x', 7,
    ]);
    expect(states).toHaveLength(1);
    expect(states[0].note!.startsWith('uno dos xxx')).toBe(true);
    expect(states[0].note!.length).toBe(500);
    expect(states[0]).toMatchObject({ resultId: 'a', saleId: '41' });
    expect(states[0].at).toBeUndefined(); // fecha inválida: se ignora, el estado sigue valiendo
    expect(skipped).toBe(7);
  });

  it('no es lista o no existe: nada', () => {
    expect(parseDeliveryResultStates(undefined)).toEqual({ states: [], skipped: 0 });
    expect(parseDeliveryResultStates({ resultId: 'a' })).toEqual({ states: [], skipped: 0 });
  });

  it('máximo 200', () => {
    const many = Array.from({ length: 230 }, (_, index) => ({ resultId: `r${index}`, status: 'rejected' }));
    const { states, skipped } = parseDeliveryResultStates(many);
    expect(states).toHaveLength(200);
    expect(skipped).toBe(30);
  });
});

describe('applyDeliveryStates', () => {
  it('rejected deja la marca y avisa solo de las nuevas; repetir la misma agenda no vuelve a avisar', () => {
    const first = applyDeliveryStates([rejected('a'), rejected('b')], '2026-12-23T10:00:00Z');
    expect(first.added.map(state => state.resultId)).toEqual(['a', 'b']);
    expect(first.changed).toBe(true);
    expect(Object.keys(loadRejectedDeliveries()).sort()).toEqual(['a', 'b']);
    const again = applyDeliveryStates([rejected('a'), rejected('b')], '2026-12-23T10:00:00Z');
    expect(again).toEqual({ added: [], changed: false });
    const more = applyDeliveryStates([rejected('a'), rejected('b'), rejected('c')], '2026-12-23T11:00:00Z');
    expect(more.added.map(state => state.resultId)).toEqual(['c']);
  });

  it('resolved quita la marca', () => {
    applyDeliveryStates([rejected('a'), rejected('b')], '2026-12-23T10:00:00Z');
    const result = applyDeliveryStates([resolved('a'), rejected('b')], '2026-12-23T12:00:00Z');
    expect(result.changed).toBe(true);
    expect(Object.keys(loadRejectedDeliveries())).toEqual(['b']);
  });

  it('ausente (PC viejo o nada que contar) con agenda igual o más nueva: sin marcas, como hoy', () => {
    applyDeliveryStates([rejected('a')], '2026-12-23T10:00:00Z');
    applyDeliveryStates([], '2026-12-23T10:00:00Z');
    expect(loadRejectedDeliveries()).toEqual({});
    expect(applyDeliveryStates([], '2026-12-23T10:00:00Z')).toEqual({ added: [], changed: false });
  });

  it('una agenda más vieja que la aplicada no cambia nada (el reloj del PC pudo retroceder)', () => {
    applyDeliveryStates([rejected('a')], '2026-12-23T10:00:00Z');
    const old = applyDeliveryStates([], '2026-12-22T10:00:00Z');
    expect(old).toEqual({ added: [], changed: false });
    expect(Object.keys(loadRejectedDeliveries())).toEqual(['a']);
  });

  it('el texto dice el motivo y que no se reenvía sola', () => {
    expect(rejectedDeliveryText({ note: 'Fecha futura' })).toMatch(/^El PC no pudo guardar esta entrega: Fecha futura\./);
    expect(rejectedDeliveryText({})).toContain('sin detalle');
    expect(rejectedDeliveryText({})).toContain('No se reenvía sola');
  });
});
