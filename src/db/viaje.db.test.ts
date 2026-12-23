// Corre contra un SQLite real: el que trae Node. Pruebas del «viaje» (H-05, R-04/R-14) con la base real.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import type { SaleDetail } from '../types';
import { validateWorkday } from '../utils/workday';
import type { Agenda } from '../utils/agenda';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { MAX_SALES_PER_WORKDAY } from '../utils/mobileWorkday';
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

const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const STORE = MOCK_STORES[0].id;
const BARCODE = '7700000000043';
const PRICE = 420000;
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [] as string[],
  products: [{ barcode: BARCODE, name: 'Gomitas Trululu 80 g', stock: 100000, price: PRICE }],
};

type Db = Awaited<ReturnType<typeof openMobileDb>>;
let db: Db;
let variant: number;
const sell = (key: string): Promise<SaleDetail> => db.createSale({
  idempotency_key: key, items: [{ variant_id: variant, quantity: 1 }], payments: [{ method: 'cash', amount: PRICE }], created_by: worker.name,
}, STORE);

beforeEach(async () => {
  db = await openMobileDb(memoryDb());
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventory);
  variant = (await db.listProducts()).find(product => product.barcode === BARCODE)!.id;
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

describe('R-14: un día grande sale en lotes con la base real', () => {
  it('310 ventas: 3 lotes (150/150/10), cada venta en uno solo, todos válidos y reenviables por su id', async () => {
    for (let index = 0; index < 310; index += 1) await sell(`k${index}`);
    const days = await db.closeWorkday(worker, [], MOCK_STORES, new Date());
    expect(days.map(day => day.sales.length)).toEqual([MAX_SALES_PER_WORKDAY, MAX_SALES_PER_WORKDAY, 10]);
    expect(new Set(days.map(day => day.export_id)).size).toBe(3);
    for (const day of days) expect(validateWorkday(JSON.parse(JSON.stringify(day)))).toBeTruthy();
    const localIds = days.flatMap(day => day.sales.map(item => item.local_id as number));
    expect(new Set(localIds).size).toBe(310);
    // Guardadas juntas: cada una se puede volver a pedir por su id y es idéntica (reenviar no cambia nada).
    for (const day of days) expect(await db.getExport(day.export_id)).toEqual(day);
    expect((await db.unconfirmedExports()).map(day => day.export_id)).toEqual(days.map(day => day.export_id));
    // Ya no queda nada pendiente: otro cierre no repite ni duplica ventas.
    await expect(db.closeWorkday(worker, [], MOCK_STORES, new Date(Date.now() + 60_000))).rejects.toThrow(/No hay ventas/);
    expect((await db.pendingWork([])).sales).toHaveLength(0);
  }, 60_000);
});
