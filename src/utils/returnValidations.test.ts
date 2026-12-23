import { describe, expect, it } from 'vitest';
import { parseAgenda } from './agenda';
import { parseReturnValidations } from './returnValidations';

const good = { reportId: 'r1', status: 'adjusted', acceptedQty: 2, note: 'Una abierta', at: '2026-12-22T21:30:00Z', link: 'linked' };

describe('returnValidations del agenda.json', () => {
  it('lee cada estado y omite lo dañado', () => {
    const list = parseReturnValidations([
      good,
      { ...good, reportId: 'r2', status: 'accepted' },
      { ...good, reportId: 'r3', status: 'rejected', acceptedQty: 0, link: 'raro' },
      { ...good, reportId: 'r4', status: 'otro' },
      { ...good, reportId: 'r5', acceptedQty: -1 },
      { ...good, reportId: 'r6', at: 'nunca' },
      { ...good, reportId: 'r1' }, // repetido: gana el primero
      'basura', null,
    ]);
    expect(list.map(item => [item.reportId, item.status])).toEqual([['r1', 'adjusted'], ['r2', 'accepted'], ['r3', 'rejected']]);
    expect(list[2].link).toBeUndefined();
  });
  it('sin el campo o con otro tipo, lista vacía', () => {
    expect(parseReturnValidations(undefined)).toEqual([]);
    expect(parseReturnValidations({})).toEqual([]);
  });
  it('parseAgenda las trae; sin ellas la agenda queda igual que antes', () => {
    const base = { version: 1, workerId: 'w1', role: 'seller', updatedAt: '2026-12-22T10:00:00Z', weeks: {} };
    expect(parseAgenda(JSON.stringify({ ...base, returnValidations: [good] })).agenda.returnValidations).toHaveLength(1);
    expect('returnValidations' in parseAgenda(JSON.stringify(base)).agenda).toBe(false);
  });
  it('M5: lee origin:import, moneyReturned y saleLocalId; ignora lo que no cuadra', () => {
    const [imported, money, weird] = parseReturnValidations([
      { reportId: 'i1', status: 'rejected', acceptedQty: 0, note: 'El motivo «foo» no es válido', at: '2026-12-22T21:30:00Z', origin: 'import' },
      { ...good, reportId: 'm1', status: 'accepted', saleLocalId: 118, moneyReturned: true },
      { ...good, reportId: 'w1', saleLocalId: 0, moneyReturned: 'sí', origin: 'otro' },
    ]);
    expect(imported).toMatchObject({ origin: 'import', status: 'rejected', acceptedQty: 0 });
    expect(money).toMatchObject({ saleLocalId: 118, moneyReturned: true, link: 'linked' });
    expect('origin' in money).toBe(false);
    expect('saleLocalId' in weird || 'moneyReturned' in weird || 'origin' in weird).toBe(false);
  });
  it('M5: origin:import solo cuenta en un rechazo', () => {
    const [accepted] = parseReturnValidations([{ ...good, reportId: 'a1', status: 'accepted', origin: 'import' }]);
    expect('origin' in accepted).toBe(false);
  });
});
