// Corre contra un SQLite real: el que trae Node. Pruebas del «viaje» (H-05, R-04/R-14) con la base real.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Agenda } from '../utils/agenda';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { applyAgendaDecisions } from './agendaApply';
import { openMobileDb, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}

const BARCODE = '7700000000043';
const PRICE = 420000;
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [] as string[],
  products: [{ barcode: BARCODE, name: 'Gomitas Trululu 80 g', stock: 100000, price: PRICE }],
};

type Db = Awaited<ReturnType<typeof openMobileDb>>;
let db: Db;

beforeEach(async () => {
  db = await openMobileDb(memoryDb());
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventory);
});

describe('H-05: las entregas rechazadas por el PC viajan en la agenda sin tocar la agenda guardada', () => {
  const agenda = (extra: Partial<Agenda> = {}): Agenda => ({
    version: 1, workerId: 'w1', role: 'deliverer', updatedAt: '2026-12-23T10:00:00Z',
    weeks: { '1': [], '2': [], '3': [], '4': [], '5': [], '6': [], '7': [] }, ...extra,
  });

  it('applyAgendaDecisions devuelve las marcas y la agenda que se guarda no las lleva', async () => {
    const states = [{ resultId: 'r-1', status: 'rejected' as const, note: 'Fecha futura' }];
    const applied = await applyAgendaDecisions(db, agenda({ deliveryResultStates: states }));
    expect(applied.deliveryResultStates).toEqual(states);
    expect('deliveryResultStates' in applied.plain).toBe(false);
    expect((await applyAgendaDecisions(db, agenda())).deliveryResultStates).toEqual([]);
  });
});
