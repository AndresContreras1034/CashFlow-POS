// H-09 (celular): `applied_before` del inventario del PC = toda jornada enviada ANTES de esa fecha ya está aplicada.
// Base SQLite real de Node. El PC solo lista en `applied_shift_ids` los últimos 120 días.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { parseInventorySnapshot } from '../utils/mobileWorkday';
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
const inventory = (extra: Record<string, unknown> = {}) => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [] as string[],
  products: [{ barcode: BARCODE, name: 'Gomitas Trululu 80 g', stock: 1000, price: PRICE }], ...extra,
});

type Db = Awaited<ReturnType<typeof openMobileDb>>;
let db: Db;
let variant: number;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const sell = (key: string) => db.createSale({
  idempotency_key: key, items: [{ variant_id: variant, quantity: 1 }], payments: [{ method: 'cash', amount: PRICE }], created_by: worker.name,
}, STORE);
const stock = async () => (await db.listProducts()).find(product => product.barcode === BARCODE)!.stock;
/** Una venta el día dado y su cierre ese mismo día: jornada `shift-w1-<día>-<día>…`. */
async function oldShift(day = '2026-05-01') {
  at(`${day}T15:00:00Z`);
  await sell(`s-${day}`);
  const [workday] = await db.closeWorkday(worker, [], MOCK_STORES, new Date(`${day}T22:00:00Z`));
  return workday;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-04-01T12:00:00Z');
  db = await openMobileDb(memoryDb());
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventory());
  variant = (await db.listProducts()).find(product => product.barcode === BARCODE)!.id;
});
afterEach(() => { vi.useRealTimers(); });

describe('H-09: jornadas anteriores a applied_before', () => {
  it('sin applied_before (PC viejo) todo sigue igual: la jornada que el PC no lista queda pendiente y resta stock', async () => {
    const workday = await oldShift();
    await db.applyInventory(inventory());
    expect(await stock()).toBe(999);
    expect((await db.unconfirmedExports()).map(day => day.shift.id)).toEqual([workday.shift.id]);
  });

  it('con applied_before posterior: ya está aplicada (no resta, no se reenvía, sale confirmada)', async () => {
    const workday = await oldShift();
    await db.applyInventory(inventory({ applied_before: '2026-08-25' }));
    expect(await stock()).toBe(1000);
    expect(await db.unconfirmedExports()).toEqual([]);
    const page = await db.listExports({ page: 1, pageSize: 10 });
    expect(page.items.map(item => [item.exportId, item.confirmed])).toEqual([[workday.export_id, true]]);
  });

  it('es estricto: la jornada enviada el MISMO día de applied_before y las posteriores siguen pendientes', async () => {
    const same = await oldShift('2026-08-25');
    const later = await oldShift('2026-09-02');
    await db.applyInventory(inventory({ applied_before: '2026-08-25' }));
    expect(await stock()).toBe(998);
    expect((await db.unconfirmedExports()).map(day => day.shift.id)).toEqual([same.shift.id, later.shift.id]);
    // Con la marca un día después, la del 25 ya cuenta como aplicada y la del 2-sep sigue pendiente.
    await db.applyInventory(inventory({ applied_before: '2026-08-26' }));
    expect(await stock()).toBe(999);
    expect((await db.unconfirmedExports()).map(day => day.shift.id)).toEqual([later.shift.id]);
  });

  it('si el PC la lista en applied_shift_ids sigue aplicada (la marca no estorba) y una jornada parcial sigue restando lo no aplicado', async () => {
    const listed = await oldShift('2026-09-10');
    await db.applyInventory(inventory({ applied_before: '2026-08-25', applied_shift_ids: [listed.shift.id] }));
    expect(await stock()).toBe(1000);
    const old = await oldShift('2026-05-02');
    const saleKey = `sale-${old.shift.id}-${old.sales[0].local_id}`;
    // Parcial: el PC recibió la jornada vieja pero NO descontó esa venta → sigue restando aunque la jornada sea anterior a la marca.
    await db.applyInventory(inventory({ applied_before: '2026-08-25', applied_shift_ids: [listed.shift.id], partial_shift_ids: [old.shift.id], unapplied_sale_ids: [saleKey] }));
    expect(await stock()).toBe(999);
    await db.applyInventory(inventory({ applied_before: '2026-08-25', applied_shift_ids: [listed.shift.id], partial_shift_ids: [old.shift.id], unapplied_sale_ids: [] }));
    expect(await stock()).toBe(1000);
  });

  it('un día partido en lotes: los tres ids (-p2, -p3) anteriores a la marca cuentan como aplicados', async () => {
    for (let index = 0; index < 310; index += 1) {
      at(`2026-05-01T14:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}Z`);
      await sell(`lote-${index}`);
    }
    const days = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-05-01T23:00:00Z'));
    expect(days.map(day => day.shift.id.replace(/^.*-(\d{14})/, '$1'))).toEqual(['20260501180000', '20260501180000-p2', '20260501180000-p3']);
    await db.applyInventory(inventory({ applied_before: '2026-08-25' }));
    expect(await stock()).toBe(1000);
    expect(await db.unconfirmedExports()).toEqual([]);
    // Sin la marca, las 310 ventas restan y los 3 lotes están sin confirmar.
    await db.applyInventory(inventory());
    expect(await stock()).toBe(690);
    expect(await db.unconfirmedExports()).toHaveLength(3);
  }, 60_000);

  it('applied_before mal formado se ignora (el inventario se acepta y nada se da por aplicado)', async () => {
    await oldShift();
    for (const bad of ['ayer', '20260825', '2026-13-45', 20260825, null, '']) {
      await db.applyInventory(inventory({ applied_before: bad }));
      expect(await stock(), String(bad)).toBe(999);
    }
  });
});

describe('H-09: el parser acepta el inventario con y sin el campo', () => {
  it('sin el campo (PC viejo) queda sin él; con una fecha válida la conserva; si no es fecha, la quita', () => {
    expect('applied_before' in parseInventorySnapshot(inventory())).toBe(false);
    expect(parseInventorySnapshot(inventory({ applied_before: '2026-08-25' })).applied_before).toBe('2026-08-25');
    for (const bad of ['ayer', '2026-13-45', 5, null]) expect('applied_before' in parseInventorySnapshot(inventory({ applied_before: bad }))).toBe(false);
  });
});
