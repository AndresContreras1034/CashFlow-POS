// QOE-10 (celular): migración 14 y entrega parcial contra un SQLite real (el de Node).
// Los datos de agenda/jornada son ESCRITOS A MANO según el contrato; el PC real todavía no los publica ni los valida.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import type { DeliveryResultRecord } from '../utils/deliveryResults';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { MIGRATIONS, migrate, openMobileDb, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}
const version = async (sql: SqlDb) => (await sql.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version;
const columns = async (sql: SqlDb) => (await sql.select<{ name: string }[]>('PRAGMA table_info(delivery_results)')).map(column => column.name);

const worker = { id: 'w1', name: 'Luis Pérez', role: 'Entregador' };
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-09', applied_shift_ids: [],
  products: [{ barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 10, price: 420000 }],
};
const UUID = '0d7c1f2e-0000-4000-8000-00000000abcd';
const result = (id: string, patch: Partial<DeliveryResultRecord> = {}): DeliveryResultRecord => ({
  id, workerId: 'w1', saleId: '4821', entryDay: '2026-12-24', status: 'delivered', at: '2026-12-24T15:02:11.000Z', collected: 12_000_000, sentExportId: null, ...patch,
});
const partial = (id: string, patch: Partial<DeliveryResultRecord> = {}) => result(id, {
  partial: true, items: [{ lineId: '9911', delivered: 2 }, { lineId: '9912', delivered: 1, deliveredMilli: 1500 }], note: 'Faltó: 1 Arroz; 1 Aceite', ...patch,
});

describe('migración 14: entrega parcial', () => {
  it('desde la V13 con una entrega guardada: agrega dos columnas, no toca la fila y se repite sin error', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 13));
    expect(await version(sql)).toBe(13);
    expect(await columns(sql)).not.toContain('partial');
    await sql.execute(
      "INSERT INTO delivery_results (id, worker_id, sale_id, entry_day, status, at, collected) VALUES ('viejo', 'w1', '1', '2026-12-21', 'delivered', '2026-12-21T10:00:00Z', 500)",
    );
    const before = await sql.select<Record<string, unknown>[]>('SELECT * FROM delivery_results');
    expect(MIGRATIONS.length).toBe(15);
    expect(await migrate(sql)).toBe(15);
    expect(await version(sql)).toBe(15);
    expect(await columns(sql)).toEqual(expect.arrayContaining(['partial', 'partial_items']));
    const after = await sql.select<Record<string, unknown>[]>('SELECT * FROM delivery_results');
    expect(after).toEqual([{ ...before[0], partial: null, partial_items: null }]);
    expect(await migrate(sql)).toBe(15);
    const db = await openMobileDb(sql);
    const [old] = await db.listDeliveryResults('w1');
    expect(old.partial).toBeUndefined();
    expect(old.items).toBeUndefined();
  });

  it('migración cortada (columna ya creada, versión sin subir) se completa sin error', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 13));
    await sql.execute('ALTER TABLE delivery_results ADD COLUMN partial INTEGER');
    expect(await migrate(sql)).toBe(15);
    expect(await columns(sql)).toContain('partial_items');
  });

  it('una base nueva ya nace en la versión 14', async () => {
    const sql = memoryDb();
    await openMobileDb(sql);
    expect(await version(sql)).toBe(15);
  });
});

describe('entrega parcial en la base', () => {
  let sql: SqlDb;
  let db: Awaited<ReturnType<typeof openMobileDb>>;
  beforeEach(async () => { sql = memoryDb(); db = await openMobileDb(sql); await db.applyInventory(inventory); });

  it('guarda y lee los renglones; se puede editar mientras no se envíe y volver a completa', async () => {
    await db.saveDeliveryResult(partial(UUID));
    const [saved] = await db.listDeliveryResults('w1');
    expect(saved).toMatchObject({ partial: true, items: [{ lineId: '9911', delivered: 2 }, { lineId: '9912', delivered: 1, deliveredMilli: 1500 }] });
    await db.saveDeliveryResult(result(UUID, { note: undefined }));
    const [again] = await db.listDeliveryResults('w1');
    expect(again.partial).toBeUndefined();
    expect(again.items).toBeUndefined();
    expect((await sql.select<{ partial: number | null; partial_items: string | null }[]>('SELECT partial, partial_items FROM delivery_results'))[0]).toEqual({ partial: null, partial_items: null });
  });

  it('un «no entregado» nunca guarda parcial aunque llegue con items', async () => {
    await db.saveDeliveryResult(partial(UUID, { status: 'not_delivered', reason: 'closed', collected: undefined }));
    const [saved] = await db.listDeliveryResults('w1');
    expect(saved.partial).toBeUndefined();
  });

  it('JSON dañado en partial_items se lee como entrega completa (no rompe la lista)', async () => {
    await db.saveDeliveryResult(partial(UUID));
    for (const broken of ['{', 'null', '[]', '[{"lineId":1,"delivered":1}]', '[{"lineId":"a","delivered":-1}]', '[7]']) {
      await sql.execute('UPDATE delivery_results SET partial_items = $1', [broken]);
      const [row] = await db.listDeliveryResults('w1');
      expect(row.partial, broken).toBeUndefined();
    }
  });

  it('sin capacidad en el PC: la jornada sale sin partial ni items (con la nota); con la capacidad sí, una sola vez', async () => {
    await db.saveDeliveryResult(partial(UUID));
    const [off] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-24T22:00:00Z'));
    expect(off.deliveryResults).toEqual([{ id: UUID, saleId: '4821', status: 'delivered', note: 'Faltó: 1 Arroz; 1 Aceite', at: '2026-12-24T15:02:11.000Z', collected: 12_000_000 }]);
    expect(JSON.stringify(off)).not.toContain('"partial"');

    const sql2 = memoryDb();
    const on = await openMobileDb(sql2);
    await on.applyInventory(inventory);
    await on.saveCapabilities({ ...ALL_CAPABILITIES, deliveryDetail: true }, '2026-12-23T00:00:00Z');
    await on.saveDeliveryResult(partial(UUID));
    const [withDetail] = await on.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-24T22:00:00Z'));
    expect(withDetail.deliveryResults).toEqual([{
      id: UUID, saleId: '4821', status: 'delivered', note: 'Faltó: 1 Arroz; 1 Aceite', at: '2026-12-24T15:02:11.000Z', collected: 12_000_000,
      partial: true, items: [{ lineId: '9911', delivered: 2 }, { lineId: '9912', delivered: 1, deliveredMilli: 1500 }],
    }]);
    // Idempotente: ya enviado no se edita y el reenvío de la misma jornada trae lo mismo.
    await expect(on.saveDeliveryResult(partial(UUID, { items: [{ lineId: '9911', delivered: 0 }] }))).rejects.toThrow(/ya se envió/);
    expect((await on.getExport(withDetail.export_id)).deliveryResults).toEqual(withDetail.deliveryResults);
  });

  it('no mueve inventario, ventas ni dinero', async () => {
    const stock = (await db.listProducts())[0].stock;
    await db.saveDeliveryResult(partial(UUID));
    await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-24T22:00:00Z'));
    expect((await db.listProducts())[0].stock).toBe(stock);
    expect(await db.listSales()).toHaveLength(0);
    expect(await sql.select('SELECT * FROM credit_payments')).toEqual([]);
  });
});
