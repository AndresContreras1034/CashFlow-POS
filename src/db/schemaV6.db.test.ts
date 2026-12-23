// Esquema 6 (M1): migración aditiva desde V5, respaldos de V5 en V6 y contrato nuevo de la jornada.
// Corre contra un SQLite real: el que trae Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import type { SaleEditRecord, WorkdayExport } from '../types/workforce';
import { encodeBackup, openBackupFile, writeParts } from '../utils/backupFile';
import { buildMobileWorkdays } from '../utils/mobileWorkday';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import type { ReturnReportRecord } from '../utils/returnReports';
import { validateWorkday } from '../utils/workday';
import { MIGRATIONS, migrate, openMobileDb, parseMobileBackup, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}

type Db = Awaited<ReturnType<typeof openMobileDb>>;
const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const NOW = new Date('2026-12-22T20:00:00Z');
const UUID_A = '3f0d6a1e-5b7c-4c1e-9a52-0d9b1c2e7a10';
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [],
  products: [{ barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 100, price: 420000 }],
};
const version = async (sql: SqlDb) =>
  (await sql.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version;

/** Una venta guardada como las de V5 (sin ningún campo nuevo). */
const oldSaleData = (createdAt: string) => JSON.stringify({
  id: 1, store_id: MOCK_STORES[0].id, customer_id: null, subtotal: 840000, tax: 0, discount: 0, total: 840000,
  status: 'completed', notes: null, courtesy_reason: null, cash_received: null, change_given: null,
  created_by: 'Andrés Rojas', created_at: createdAt, voided_at: null, void_reason: null, voided_by: null,
  items: [{ id: 1, sale_id: 1, variant_id: 1, quantity: 2, unit_price: 420000, unit_cost: null, discount: 0, tax: 0, subtotal: 840000 }],
  payments: [{ id: 1, sale_id: 1, method: 'cash', amount: 840000 }],
  item_names: [{ item_id: 1, product_name: 'Gomitas Trululu 80 g', sku: null, attributes: {} }],
});

/** Una base tal como la deja la app V5, con datos de todos los tipos. */
async function v5Database(): Promise<SqlDb> {
  const sql = memoryDb();
  expect(MIGRATIONS.length).toBeGreaterThanOrEqual(6);
  await migrate(sql, MIGRATIONS.slice(0, 5));
  expect(await version(sql)).toBe(5);
  await sql.execute("INSERT INTO products (id, barcode, name, price) VALUES (1, '7700000000043', 'Gomitas Trululu 80 g', 420000)");
  await sql.execute("INSERT INTO sales (id, idempotency_key, data) VALUES (1, 'k1', $1)", [oldSaleData('2026-12-22T15:00:00.000Z')]);
  await sql.execute('INSERT INTO snapshots (id, payload) VALUES (1, $1)', [JSON.stringify({
    ...inventory, products: inventory.products,
  })]);
  await sql.execute(
    `INSERT INTO return_reports (id, worker_id, created_at, report_date, store_id, store_name, reason, note, items)
     VALUES ($1, 'w1', '2026-12-22T15:30:00.000Z', '2026-12-22', $2, $3, 'damaged', 'Caja mojada', $4)`,
    [UUID_A, MOCK_STORES[0].id, MOCK_STORES[0].name, JSON.stringify([{ productId: '7700000000043', name: 'Gomitas', quantity: 3 }])],
  );
  return sql;
}

describe('migración 6 desde la versión 5 con datos', () => {
  it('agrega columnas y tabla sin tocar una sola fila existente', async () => {
    const sql = await v5Database();
    const before = {
      products: await sql.select('SELECT * FROM products'),
      sales: await sql.select('SELECT * FROM sales'),
      snapshots: await sql.select('SELECT * FROM snapshots'),
    };
    const [oldReport] = await sql.select<Record<string, unknown>[]>('SELECT * FROM return_reports');

    expect(await migrate(sql)).toBe(MIGRATIONS.length);
    expect(await version(sql)).toBe(MIGRATIONS.length); // V7 solo agrega snapshot_products
    expect(await sql.select('SELECT * FROM products')).toEqual(before.products);
    expect(await sql.select('SELECT * FROM sales')).toEqual(before.sales);
    expect(await sql.select('SELECT * FROM snapshots')).toEqual(before.snapshots);

    const [report] = await sql.select<Record<string, unknown>[]>('SELECT * FROM return_reports');
    // Todo lo anterior igual; lo nuevo con su valor por defecto.
    expect(report).toMatchObject(oldReport);
    expect(report).toMatchObject({
      kind: 'return', sale_local_id: null, sale_invoice: null, sale_created_at: null, sale_total: null,
      validation_status: null, accepted_qty: null, validation_note: null, validated_at: null, link: null,
    });
    expect(await sql.select('SELECT * FROM sale_edits')).toEqual([]);
    // Repetirla no hace nada.
    expect(await migrate(sql)).toBe(MIGRATIONS.length);
  });

  it('la app lee el informe viejo igual que antes y lo exporta sin campos nuevos', async () => {
    const sql = await v5Database();
    const db = await openMobileDb(sql);
    const [report] = await db.listReturnReports('w1');
    expect(report).toEqual({
      id: UUID_A, workerId: 'w1', createdAt: '2026-12-22T15:30:00.000Z', reportDate: '2026-12-22',
      storeId: MOCK_STORES[0].id, storeName: MOCK_STORES[0].name, reason: 'damaged', note: 'Caja mojada',
      items: [{ productId: '7700000000043', name: 'Gomitas', quantity: 3 }], sentExportId: null,
    });
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES, NOW);
    expect(day.returnReports).toEqual([{
      id: UUID_A, createdAt: '2026-12-22T15:30:00.000Z', reportDate: '2026-12-22', storeId: `TDA:${MOCK_STORES[0].id}`,
      storeName: MOCK_STORES[0].name, reason: 'damaged', note: 'Caja mojada',
      items: [{ productId: '7700000000043', name: 'Gomitas', quantity: 3 }],
    }]);
    // La venta vieja sale con su forma de siempre, más solo `local_id`.
    expect(day.sales).toHaveLength(1);
    expect(day.sales[0].local_id).toBe(1);
    expect(day.sales[0].payments).toEqual([{ method: 'cash', amount: 840000 }]);
    for (const key of ['edit', 'creditSales', 'saleEdits']) {
      expect(key in day.sales[0] || key in day).toBe(false);
    }
  });

  it('un informe nuevo con venta y «se arrepintió» se guarda, se lee y viaja', async () => {
    const db = await openMobileDb(memoryDb());
    await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
    const record: ReturnReportRecord = {
      id: UUID_A, workerId: 'w1', createdAt: '2026-12-22T16:00:00.000Z', reportDate: '2026-12-22',
      storeId: MOCK_STORES[0].id, storeName: MOCK_STORES[0].name, reason: 'regret', kind: 'regret',
      note: 'Se arrepintió', items: [{ productId: '7700000000043', name: 'Gomitas', quantity: 2 }],
      saleLocalId: 118, saleInvoice: 'W1-118', saleCreatedAt: '2026-12-22T14:41:07.000Z', saleTotal: 15000000,
      sentExportId: null,
    };
    await db.saveReturnReport(record);
    expect(await db.listReturnReports('w1')).toEqual([record]);
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES, NOW);
    expect(day.returnReports).toEqual([{
      id: UUID_A, createdAt: '2026-12-22T16:00:00.000Z', reportDate: '2026-12-22', storeId: `TDA:${MOCK_STORES[0].id}`,
      storeName: MOCK_STORES[0].name, reason: 'regret', kind: 'regret', note: 'Se arrepintió',
      items: [{ productId: '7700000000043', name: 'Gomitas', quantity: 2 }],
      saleLocalId: 118, saleInvoice: 'W1-118', saleCreatedAt: '2026-12-22T14:41:07.000Z', saleTotal: 15000000,
    }]);
  });
});

const compress = async (db: Db, transform?: (row: [string, Record<string, unknown>]) => boolean, schema?: number) => {
  const parts: Uint8Array[] = [];
  await db.streamBackup((header, rows) => {
    async function* filtered() {
      for await (const row of rows) if (!transform || transform(row)) yield row;
    }
    return writeParts(
      encodeBackup(schema ? { ...header, schema_version: schema } : header, filtered()),
      async bytes => { parts.push(bytes); },
    );
  }, NOW, worker.id);
  return new Blob(parts as BlobPart[]);
};
const restore = async (db: Db, file: Blob) => {
  const source = await openBackupFile(file);
  return 'legacy' in source ? db.restoreBackup(source.legacy, worker.id) : db.restoreFrom(source, worker.id);
};
const dumpSales = (sql: SqlDb) => sql.select<unknown[]>('SELECT * FROM sales ORDER BY id');

describe('respaldos de V5 restaurados en V6', () => {
  it('JSON anterior (sin sale_edits, esquema 5): restaura y deja sale_edits vacía', async () => {
    const source = await openMobileDb(await v5Database());
    const legacy = JSON.parse(JSON.stringify(await source.exportBackup(NOW, worker.id)));
    delete legacy.sale_edits;
    legacy.schema_version = 5;
    expect(() => parseMobileBackup(legacy)).not.toThrow();

    const target = memoryDb();
    const fresh = await openMobileDb(target);
    expect(await restore(fresh, new Blob([JSON.stringify(legacy)]))).toEqual({ sales: 1, generatedAt: NOW.toISOString() });
    expect(await target.select('SELECT * FROM sale_edits')).toEqual([]);
    expect((await fresh.listSales()).map(sale => sale.id)).toEqual([1]);
    expect(await version(target)).toBe(MIGRATIONS.length);
  });

  it('comprimido anterior (sin filas de sale_edits, esquema 5): restaura igual', async () => {
    const source = memoryDb();
    const db = await openMobileDb(source);
    await db.applyInventory(inventory);
    const [product] = await db.listProducts();
    await db.createSale({
      idempotency_key: 'a', items: [{ variant_id: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: product.price }], created_by: worker.name,
    }, MOCK_STORES[0].id);
    const file = await compress(db, ([table]) => table !== 'sale_edits', 5);

    const target = memoryDb();
    expect(await restore(await openMobileDb(target), file)).toEqual({ sales: 1, generatedAt: NOW.toISOString() });
    expect(await dumpSales(target)).toEqual(await dumpSales(source));
  });

  it('un respaldo de una versión más nueva (13) se sigue rechazando', async () => {
    const db = await openMobileDb(memoryDb());
    await expect(restore(db, await compress(db, undefined, 13))).rejects.toThrow('más nueva');
    expect(() => parseMobileBackup({ type: 'mobile_backup', schema_version: 13 })).toThrow('más nueva');
  });
});

const editRow = (id: string, saleId: number, patch: Record<string, unknown> = {}) => ({
  id, sale_id: saleId, worker_id: 'w1', revision: 1, edited_at: '2026-12-23T13:15:00.000Z', reason: 'error',
  note: 'Eran 4, no 6',
  previous: JSON.stringify({ total: 1, discount: 0, notes: null, paid: 1, credit: 0, items: [] }),
  current: JSON.stringify({ sale: { observations: null, subtotal: 1, discount: 0, tax: 0, total: 1, items: [], payments: [] }, credit: null }),
  stock_delta: JSON.stringify({ 1: -2 }), sent_export_id: null, decision: null, decision_note: null, decided_at: null,
  ...patch,
});
const insertEdit = (sql: SqlDb, row: Record<string, unknown>) => {
  const columns = Object.keys(row);
  return sql.execute(
    `INSERT INTO sale_edits (${columns.join()}) VALUES (${columns.map((_, i) => `$${i + 1}`).join()})`,
    Object.values(row),
  );
};

describe('respaldo V6 con ediciones', () => {
  it('ida y vuelta comprimida y en JSON: las ediciones vuelven idénticas', async () => {
    const source = await v5Database();
    const db = await openMobileDb(source);
    await insertEdit(source, editRow('e1', 1));
    await insertEdit(source, editRow('e2', 1, { revision: 2, sent_export_id: 'exp-1', decision: 'applied', decision_note: 'ok', decided_at: '2026-12-24T00:00:00Z' }));
    const edits = (sql: SqlDb) => sql.select<unknown[]>('SELECT * FROM sale_edits ORDER BY id');

    const packed = memoryDb();
    await restore(await openMobileDb(packed), await compress(db));
    expect(await edits(packed)).toEqual(await edits(source));
    expect(await edits(packed)).toHaveLength(2);

    const json = memoryDb();
    await restore(await openMobileDb(json), new Blob([JSON.stringify(await db.exportBackup(NOW, worker.id))]));
    expect(await edits(json)).toEqual(await edits(source));
  });

  it('rechaza una edición con JSON ilegible o una sale_edits que no es lista, sin tocar la base', async () => {
    const source = await v5Database();
    const db = await openMobileDb(source);
    await insertEdit(source, editRow('e1', 1));
    const good = JSON.parse(JSON.stringify(await db.exportBackup(NOW, worker.id)));
    const bad = { ...good, sale_edits: [{ ...good.sale_edits[0], previous: '{no es json' }] };
    const fresh = memoryDb();
    const target = await openMobileDb(fresh);
    await expect(restore(target, new Blob([JSON.stringify(bad)]))).rejects.toThrow('dañado');
    expect(() => parseMobileBackup({ ...good, sale_edits: 'x' })).toThrow('incompleto');
    expect(await target.listSales()).toHaveLength(0);
  });
});

describe('jornada: campos nuevos del contrato', () => {
  const sale = (id: number, patch: Record<string, unknown> = {}) => ({
    sale: { ...JSON.parse(oldSaleData('2026-12-22T15:00:00.000Z')), id, ...patch },
    barcodes: { 1: '7700000000043' },
  });
  const base = { worker, reports: [], stores: MOCK_STORES, now: NOW, capabilities: ALL_CAPABILITIES };

  it('jornada vieja sin campos nuevos: solo se agrega local_id a las ventas', () => {
    const [day] = buildMobileWorkdays({ ...base, sales: [sale(7) as never] });
    const { local_id: localId, ...rest } = day.sales[0];
    expect(localId).toBe(7);
    expect(Object.keys(rest).sort()).toEqual([
      'created_at', 'customer_key', 'discount', 'id', 'invoice', 'items', 'observations', 'payments', 'status',
      'subtotal', 'tax', 'total', 'visit_id',
    ]);
    expect(day.sales[0].payments).toEqual([{ method: 'cash', amount: 840000 }]);
    for (const key of ['creditSales', 'saleEdits', 'returnReports', 'deliveryResults']) expect(key in day).toBe(false);
  });

  it('jornada nueva con todo: fiado, pago no declarado, venta editada, edición de venta enviada e informe con venta', () => {
    const previous = { total: 1800, discount: 0, notes: null, paid: 1800, credit: 0, items: [{ barcode: '7700000000043', name: 'Gomitas', quantity: 6, unit_price: 300, discount: 0 }] };
    const edited = sale(120, {
      total: 15000000, subtotal: 15000000, payment_mode: 'mixed', paid_amount: 10000000, revision: 1,
      payments: [{ id: 1, sale_id: 120, method: 'cash', amount: 10000000, declared: false }],
      credit: { id: 'c0a8d4f2-6e2b-4b3e-9f10-0a1b2c3d4e5f', amount: 5000000, due_date: '2026-12-29', note: null },
      edit: { id: 'e5b0', revision: 1, edited_at: '2026-12-22T15:05:00-05:00', reason: 'payment', note: null, previous },
    });
    const edit: SaleEditRecord = {
      id: 'e5b0c3a1', saleId: 118, workerId: 'w1', revision: 2, editedAt: '2026-12-23T13:15:00.000Z', reason: 'error',
      note: ' Eran 4, no 6 ', previous, stockDelta: { 1: 2 }, saleCreatedAt: '2026-12-22T14:41:07.000Z', saleTotal: 18000000,
      current: {
        sale: { observations: null, subtotal: 12000000, discount: 0, tax: 0, total: 12000000, items: [], payments: [{ method: 'cash', amount: 12000000, declared: false }] },
        credit: null,
      },
      sentExportId: null,
    };
    const days = buildMobileWorkdays({ ...base, sales: [edited as never], saleEdits: [edit] });
    // La edición es del 23: viaja en la jornada de ese día, que no tiene ventas.
    expect(days.map(day => day.shift.id.split('-')[2])).toEqual(['20261222', '20261223']);
    const [d22, d23] = days;
    expect(d22.sales[0]).toMatchObject({ local_id: 120, payments: [{ method: 'cash', amount: 10000000, declared: false }], edit: { id: 'e5b0', revision: 1, previous } });
    expect(d22.creditSales).toEqual([{
      id: 'c0a8d4f2-6e2b-4b3e-9f10-0a1b2c3d4e5f', saleId: d22.sales[0].id, storeId: `TDA:${MOCK_STORES[0].id}`,
      storeName: MOCK_STORES[0].name, date: '2026-12-22', dueDate: '2026-12-29', amount: 5000000,
    }]);
    expect('saleEdits' in d22).toBe(false);
    expect(d23.sales).toEqual([]);
    expect(d23.saleEdits).toEqual([{
      id: 'e5b0c3a1', localId: 118, baseRevision: 1, revision: 2, editedAt: '2026-12-23T08:15:00-05:00', reason: 'error',
      note: 'Eran 4, no 6', saleCreatedAt: '2026-12-22T09:41:07-05:00', saleTotal: 18000000, previous,
      sale: edit.current.sale, credit: null,
    }]);
    expect(Date.parse(d23.shift.closed_at)).toBeGreaterThan(Date.parse(d23.shift.opened_at));
  });

  it('ida y vuelta: la jornada firmada con todo sobrevive a JSON y a la validación sin perder campos', () => {
    const [day] = buildMobileWorkdays({
      ...base,
      sales: [sale(5, {
        payments: [{ id: 1, sale_id: 5, method: 'cash', amount: 839900, declared: false }],
        credit: { id: 'c1', amount: 100, due_date: null, note: ' nota ' },
      }) as never],
      returnReports: [{
        id: UUID_A, workerId: 'w1', createdAt: '2026-12-22T16:00:00.000Z', reportDate: '2026-12-22', storeName: 'T',
        reason: 'regret', kind: 'regret', items: [{ name: 'A', quantity: 1 }], saleLocalId: 5, sentExportId: null,
      }],
    });
    const text = JSON.stringify(day);
    const result = validateWorkday(JSON.parse(text));
    expect(result.errors).toEqual([]);
    const back = result.workday as WorkdayExport;
    expect(JSON.stringify(back)).toBe(text);
    expect(back.creditSales).toEqual([expect.objectContaining({ id: 'c1', amount: 100, note: 'nota' })]);
    expect(back.sales[0].payments[0].declared).toBe(false);
    expect(back.returnReports![0]).toMatchObject({ kind: 'regret', saleLocalId: 5 });
  });

  it('un fiado sin tienda o de una venta anulada no se informa', () => {
    const credit = { id: 'c1', amount: 100 };
    const [day] = buildMobileWorkdays({
      ...base,
      sales: [sale(1, { store_id: null, credit }), sale(2, { status: 'cancelled', credit }), sale(3, { credit: { id: 'c3', amount: 0 } })] as never,
    });
    expect('creditSales' in day).toBe(false);
  });
});
