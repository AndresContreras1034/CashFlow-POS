import { describe, expect, it } from 'vitest';
import { marksBySale, saleBadges, unitsWithBoxes } from './saleMarks';

const base = { sale_id: 1, revision: 0, edits_pending: 0, return_reports: 0, regret_reports: 0, money_returns: 0 };

describe('etiquetas del historial de ventas', () => {
  it('una venta sin marcas no lleva etiquetas', () => {
    expect(saleBadges(base)).toEqual([]);
    expect(saleBadges(undefined)).toEqual([]);
  });

  it('«Editada» solo con revisión aplicada; una edición por decidir se avisa aparte', () => {
    expect(saleBadges({ ...base, revision: 2 }).map(b => b.label)).toEqual(['Editada']);
    expect(saleBadges({ ...base, edits_pending: 1 }).map(b => b.label)).toEqual(['Edición por decidir']);
    expect(saleBadges({ ...base, edits_pending: 3 }).map(b => b.label)).toEqual(['3 ediciones por decidir']);
  });

  it('devolución (informada o de dinero) y arrepentimiento son etiquetas distintas', () => {
    expect(saleBadges({ ...base, return_reports: 1 }).map(b => b.label)).toEqual(['Devolución']);
    expect(saleBadges({ ...base, money_returns: 2 }).map(b => b.label)).toEqual(['Devolución']);
    expect(saleBadges({ ...base, revision: 1, regret_reports: 1, money_returns: 1 }).map(b => b.label))
      .toEqual(['Editada', 'Devolución', 'Arrepentimiento']);
  });

  it('indexa por venta', () => {
    expect(marksBySale([base, { ...base, sale_id: 7 }]).get(7)?.sale_id).toBe(7);
    expect(marksBySale(undefined).size).toBe(0);
  });
});

describe('unidades base y cajas', () => {
  it('sin presentación solo dice las unidades', () => {
    expect(unitsWithBoxes(1, null)).toBe('1 ud');
    expect(unitsWithBoxes(5, undefined)).toBe('5 uds');
    expect(unitsWithBoxes(5, 1)).toBe('5 uds');
  });

  it('con caja muestra las cajas enteras y lo que sobra', () => {
    expect(unitsWithBoxes(24, 12)).toBe('24 uds (2 cajas de 12)');
    expect(unitsWithBoxes(12, 12)).toBe('12 uds (1 caja de 12)');
    expect(unitsWithBoxes(25, 12)).toBe('25 uds (2 cajas de 12 + 1 ud)');
    expect(unitsWithBoxes(5, 12)).toBe('5 uds');
  });
});
