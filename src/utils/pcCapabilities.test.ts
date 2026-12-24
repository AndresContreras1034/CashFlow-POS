import { describe, expect, it } from 'vitest';
import { parseAgenda } from './agenda';
import { ALL_CAPABILITIES, NO_CAPABILITIES, parseCapabilities, parseStoredCapabilities } from './pcCapabilities';

const agendaText = (extra: Record<string, unknown> = {}) => JSON.stringify({
  version: 1, workerId: 'V003', role: 'seller', updatedAt: '2026-12-23T08:00:00-05:00', weeks: {}, ...extra,
});

describe('parseCapabilities (tolerante: lo raro queda apagado)', () => {
  it('ausente, null, texto, número o lista = todo apagado', () => {
    for (const raw of [undefined, null, 'fiados', 7, true, [], [1, 1], () => 1]) {
      expect(parseCapabilities(raw)).toEqual(NO_CAPABILITIES);
    }
  });
  it('todas encendidas', () => {
    expect(parseCapabilities({ fiados: 1, saleEdits: 1, returnAttribution: 1, regret: 1 })).toEqual(ALL_CAPABILITIES);
  });
  it('solo algunas', () => {
    expect(parseCapabilities({ fiados: 1, regret: 1 })).toEqual({ fiados: true, saleEdits: false, returnAttribution: false, regret: true, fractionalSales: false, relayAutoLink: false, deliveryDetail: false, rolePerDay: false });
  });
  it('solo 1 o true encienden; "1", 2, 0, null, objetos y listas no', () => {
    expect(parseCapabilities({ fiados: true }).fiados).toBe(true);
    for (const value of ['1', 2, 0, -1, null, {}, [1], 'si', 1.5, NaN]) {
      expect(parseCapabilities({ fiados: value, saleEdits: value })).toEqual(NO_CAPABILITIES);
    }
  });
  it('claves desconocidas se ignoran y no se cuelan', () => {
    const parsed = parseCapabilities({ fiados: 1, futuro: 1, __proto__: { saleEdits: 1 } });
    expect(parsed).toEqual({ ...NO_CAPABILITIES, fiados: true });
    expect(Object.keys(parsed)).toHaveLength(8);
  });
});

describe('parseStoredCapabilities', () => {
  it('JSON roto, vacío o de otro tipo = todo apagado, sin lanzar', () => {
    for (const text of [undefined, null, '', '{', 'null', '[]', '"x"', '{"capabilities":5}']) {
      expect(parseStoredCapabilities(text).capabilities).toEqual(NO_CAPABILITIES);
    }
  });
  it('lee lo guardado', () => {
    expect(parseStoredCapabilities('{"capabilities":{"fiados":1},"at":"2026-12-23T08:00:00Z"}'))
      .toEqual({ capabilities: { ...NO_CAPABILITIES, fiados: true }, at: '2026-12-23T08:00:00Z' });
  });
});

describe('parseAgenda con capabilities', () => {
  it('sin el campo: no aparece (PC viejo); la agenda sigue válida', () => {
    expect('capabilities' in parseAgenda(agendaText()).agenda).toBe(false);
  });
  it('con el campo: se lee', () => {
    expect(parseAgenda(agendaText({ capabilities: { fiados: 1, saleEdits: 1 } })).agenda.capabilities)
      .toEqual({ fiados: true, saleEdits: true, returnAttribution: false, regret: false, fractionalSales: false, relayAutoLink: false, deliveryDetail: false, rolePerDay: false });
  });
  it('capabilities roto o de tipo raro NO tumba la agenda: queda todo apagado', () => {
    for (const bad of ['si', 5, [1], null, { fiados: 'x' }]) {
      const { agenda } = parseAgenda(agendaText({ capabilities: bad }));
      expect(agenda.capabilities).toEqual(NO_CAPABILITIES);
      expect(agenda.workerId).toBe('V003');
    }
  });
});
