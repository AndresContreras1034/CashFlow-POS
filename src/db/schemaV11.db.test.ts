// Migración 11 (venta fraccionada, F-5): `snapshot_products.fractional/stock_milli`, `sale_edits.stock_delta_milli`
// y stock en milésimas. Desde una base V10 con datos reales (ventas, líneas, stock, fiados, devoluciones, ediciones):
// sin pérdida, idempotente, y con respaldos V10 ↔ V11. Corre contra el SQLite real que trae Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, PRODUCTS_WITH_STOCK, migrate, openMobileDb, parseMobileBackup, type SqlDb } from './mobileDb';
import { parseInventorySnapshot } from '../utils/mobileWorkday';
import { parseCapabilities } from '../utils/pcCapabilities';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}

type Row = Record<string, unknown>;
const version = async (sql: SqlDb) => (await sql.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version;
const stockOf = async (sql: SqlDb) => Object.fromEntries(
  (await sql.select<{ barcode: string; stock: number; stock_milli: number; fractional: number }[]>(PRODUCTS_WITH_STOCK))
    .map(row => [row.barcode, row]));

/** Una base V10 con datos de todo tipo. */
async function seedV10(sql: SqlDb) {
  await migrate(sql, MIGRATIONS.slice(0, 10));
  expect(await version(sql)).toBe(10);
  for (const [id, barcode, name] of [[1, 'A', 'Uno'], [2, 'B', 'Caja de A'], [3, 'C', 'Tres']] as const) {
    await sql.execute('INSERT INTO products (id, barcode, name, price) VALUES ($1, $2, $3, 1000)', [id, barcode, name]);
  }
  const inventory = {
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22',
    applied_shift_ids: ['S0'], partial_shift_ids: [], unapplied_sale_ids: [],
    products: [
      { barcode: 'A', name: 'Uno', stock: 30, price: 1000 },
      { barcode: 'B', name: 'Caja de A', stock: 5, price: 5000, base_barcode: 'A', units: 6 },
      { barcode: 'C', name: 'Tres', stock: -2, price: 1000 },
    ],
  };
  await sql.execute('INSERT INTO snapshots (payload) VALUES ($1)', [JSON.stringify(inventory)]);
  const sale = (items: Row[], extra: Row = {}) => JSON.stringify({
    status: 'completed', total: 3000, created_by: 'Andrés', created_at: '2026-12-22T15:00:00.000Z',
    items, payments: [{ method: 'cash', amount: 1000 }], ...extra,
  });
  await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES (1, $1, $2)', ['k1', sale([{ variant_id: 1, quantity: 3 }, { variant_id: 3, quantity: 1 }])]);
  // Venta con fiado (pago mixto) y otra anulada; una con presentación.
  await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES (2, $1, $2)', ['k2', sale([{ variant_id: 1, quantity: 2 }], {
    credit: { id: 'cr-1', amount: 2000, customer_id: '7' }, payments: [{ method: 'cash', amount: 1000 }],
  })]);
  await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES (3, $1, $2)', ['k3', sale([{ variant_id: 1, quantity: 9 }], { status: 'cancelled' })]);
  await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES (4, $1, $2)', ['k4', sale([{ variant_id: 2, quantity: 2 }])]);
  await sql.execute('INSERT INTO credit_payments (id, credit_id, sale_id, worker_id, amount, paid_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    ['cp-1', 'cr-1', 2, 'w1', 500, '2026-12-22T16:00:00Z', '2026-12-22T16:00:00Z']);
  await sql.execute(
    `INSERT INTO return_reports (id, worker_id, created_at, report_date, store_name, reason, items)
     VALUES ('r1', 'w1', '2026-12-22T17:00:00Z', '2026-12-22', 'Tienda', 'damaged', '[{"barcode":"A","quantity":1}]')`);
  // Ediciones: una sin enviar (resta su Δ) y otra ya aplicada (no resta).
  const edit = (id: string, revision: number, delta: Row, sent: string | null, decision: string | null) => sql.execute(
    `INSERT INTO sale_edits (id, sale_id, worker_id, revision, edited_at, reason, previous, current, stock_delta, sent_export_id, decision)
     VALUES ($1, 4, 'w1', $2, '2026-12-22T18:00:00Z', 'error', '{}', '{}', $3, $4, $5)`,
    [id, revision, JSON.stringify(delta), sent, decision]);
  await edit('e1', 3, { 1: 2, 3: -1 }, null, null);
  await edit('e2', 2, { 1: 5 }, 'exp-S0', 'applied');
  await sql.execute('INSERT INTO exports (workdays, sent_sales, sent_reports) VALUES ($1, $2, $3)', [
    JSON.stringify([{ shift: { id: 'S0' }, export_id: 'exp-S0' }]), JSON.stringify({ 4: 'S0' }), '[]']);
}

/** Todas las tablas de datos del usuario, para comparar antes y después. */
const USER_TABLES = ['products', 'sales', 'snapshots', 'exports', 'customers', 'visits', 'credit_payments', 'return_reports', 'sent_sales'];
const dump = async (sql: SqlDb) => Object.fromEntries(
  await Promise.all(USER_TABLES.map(async table => [table, await sql.select<Row[]>(`SELECT * FROM ${table} ORDER BY 1`)])));

describe('migración 11 desde V10 con datos', () => {
  it('no pierde ni cambia ningún dato; el stock queda igual (×1000 exacto) y las ediciones se rellenan', async () => {
    const sql = memoryDb();
    await seedV10(sql);
    const before = await dump(sql);
    const editsBefore = await sql.select<Row[]>('SELECT * FROM sale_edits ORDER BY id');

    const db = await openMobileDb(sql, () => []);
    expect(await version(sql)).toBe(11);
    expect(MIGRATIONS.length).toBe(11);
    expect(await dump(sql)).toEqual(before);

    // Ediciones: mismas filas + stock_delta_milli = Δ × 1000, `stock_delta` intacto.
    const edits = await sql.select<Row[]>('SELECT * FROM sale_edits ORDER BY id');
    expect(edits.map(({ stock_delta_milli: _, ...row }) => row)).toEqual(editsBefore);
    expect(edits.map(row => JSON.parse(row.stock_delta_milli as string))).toEqual([{ 1: 2000, 3: -1000 }, { 1: 5000 }]);

    // Ediciones sobre la venta 4 (enviada en S0, aplicada): e2 (rev 2) ya está aplicada y no resta; e1 (rev 3) sí.
    // A = 30 − (3+2 vendidas sin enviar) − Δ(e1) 2 = 23. C = −2 − 1 (venta 1) + 1 (Δ −1) = −2. B (cajas) = floor(23/6) = 3.
    const stock = await stockOf(sql);
    expect(stock.A).toMatchObject({ stock: 23, stock_milli: 23000, fractional: 0 });
    expect(stock.C).toMatchObject({ stock: -2, stock_milli: -2000, fractional: 0 });
    expect(stock.B).toMatchObject({ stock: 3, stock_milli: 3000, fractional: 0 });
    const listed = await db.listProducts();
    for (const product of listed) {
      expect(product.stock_milli).toBe(product.stock * 1000);
      expect(product.fractional).toBe(false);
    }
  });

  it('es idempotente: repetir las sentencias de V11 (también con un ALTER ya hecho) deja lo mismo', async () => {
    const sql = memoryDb();
    await seedV10(sql);
    await migrate(sql);
    const once = { stock: await stockOf(sql), edits: await sql.select<Row[]>('SELECT * FROM sale_edits ORDER BY id'), user: await dump(sql) };
    // Migración cortada antes de subir user_version: migrate vuelve a correr V11 completa (el ALTER repetido se tolera).
    await sql.execute('PRAGMA user_version = 10');
    expect(await migrate(sql)).toBe(11);
    await sql.execute('PRAGMA user_version = 10');
    await migrate(sql);
    expect({ stock: await stockOf(sql), edits: await sql.select<Row[]>('SELECT * FROM sale_edits ORDER BY id'), user: await dump(sql) }).toEqual(once);
    expect(await version(sql)).toBe(11);
  });

  it('un error de ALTER que no es «columna repetida» no se traga', async () => {
    const sql = memoryDb();
    await expect(migrate(sql, [['ALTER TABLE no_existe ADD COLUMN x TEXT']])).rejects.toThrow();
  });

  it('una instalación nueva (V1→V11) deja el mismo esquema que la migrada desde V10', async () => {
    const fresh = memoryDb();
    await migrate(fresh);
    const migrated = memoryDb();
    await migrate(migrated, MIGRATIONS.slice(0, 10));
    await migrate(migrated);
    const shape = (sql: SqlDb) => sql.select<Row[]>(
      "SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
    expect(await shape(fresh)).toEqual(await shape(migrated));
    const columns = (sql: SqlDb) => sql.select<Row[]>('PRAGMA table_info(snapshot_products)');
    expect((await columns(fresh)).map(c => c.name)).toEqual(['barcode', 'stock', 'base_barcode', 'units', 'fractional', 'stock_milli']);
  });
});

describe('inventario del PC: fractional y stock_milli', () => {
  const inventory = (products: Row[], extra: Row = {}) => ({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-23', applied_shift_ids: [], products, ...extra,
  });
  const apply = async (products: Row[], extra: Row = {}) => {
    const sql = memoryDb();
    const db = await openMobileDb(sql, () => []);
    await db.applyInventory(inventory(products, extra));
    return { sql, db };
  };
  const flat = (sql: SqlDb) => sql.select<Row[]>('SELECT barcode, stock, fractional, stock_milli FROM snapshot_products ORDER BY barcode');

  it('un PC viejo (sin los campos): producto entero', async () => {
    const { sql, db } = await apply([{ barcode: 'A', name: 'Uno', stock: 4, price: 100 }]);
    expect(await flat(sql)).toEqual([{ barcode: 'A', stock: 4, fractional: 0, stock_milli: 4000 }]);
    expect(await db.listProducts()).toEqual([expect.objectContaining({ stock: 4, stock_milli: 4000, fractional: false })]);
  });

  it('una variante «Caja»: stock exacto 2,5 → stock 2 y stock_milli 2500', async () => {
    const { db } = await apply([{ barcode: 'Q', name: 'Queso', stock: 2, stock_milli: 2500, fractional: 1, price: 100 }]);
    expect(await db.listProducts()).toEqual([expect.objectContaining({ stock: 2, stock_milli: 2500, fractional: true })]);
  });

  it('stock negativo fraccionario: −0,5 → stock −1 (hacia abajo) y stock_milli −500', async () => {
    const { db } = await apply([{ barcode: 'Q', name: 'Queso', stock: -1, stock_milli: -500, fractional: 1, price: 100 }]);
    expect(await db.listProducts()).toEqual([expect.objectContaining({ stock: -1, stock_milli: -500 })]);
  });

  it('lo mal formado se ignora: fractional distinto de 1, stock_milli incoherente o sin fractional, presentaciones', async () => {
    const { sql } = await apply([
      { barcode: 'A', name: 'a', stock: 2, stock_milli: 2500, price: 1 }, // sin fractional: stock_milli no vale
      { barcode: 'B', name: 'b', stock: 2, stock_milli: 9000, fractional: 1, price: 1 }, // incoherente
      { barcode: 'C', name: 'c', stock: 2, stock_milli: 2500, fractional: true, price: 1 }, // true no es 1
      { barcode: 'D', name: 'd', stock: 2, stock_milli: 2500, fractional: '1', price: 1 }, // texto
      { barcode: 'E', name: 'e', stock: 2, stock_milli: 2.5, fractional: 1, price: 1 }, // decimal
      { barcode: 'F', name: 'f', stock: 1, stock_milli: 1500, fractional: 1, base_barcode: 'Q', units: 6, price: 1 }, // presentación
      { barcode: 'Q', name: 'q', stock: 6, stock_milli: 6000, fractional: 1, price: 1 },
    ]);
    expect(await flat(sql)).toEqual([
      { barcode: 'A', stock: 2, fractional: 0, stock_milli: 2000 },
      { barcode: 'B', stock: 2, fractional: 1, stock_milli: 2000 },
      { barcode: 'C', stock: 2, fractional: 0, stock_milli: 2000 },
      { barcode: 'D', stock: 2, fractional: 0, stock_milli: 2000 },
      { barcode: 'E', stock: 2, fractional: 1, stock_milli: 2000 },
      { barcode: 'F', stock: 1, fractional: 0, stock_milli: 1000 },
      { barcode: 'Q', stock: 6, fractional: 1, stock_milli: 6000 },
    ]);
  });

  it('una venta entera sobre una «Caja» resta en milésimas: 2,5 − 1 = 1,5 (stock 1)', async () => {
    const { sql, db } = await apply([{ barcode: 'Q', name: 'Queso', stock: 2, stock_milli: 2500, fractional: 1, price: 100 }]);
    const [q] = await db.listProducts();
    await db.createSale({ idempotency_key: 'k', items: [{ variant_id: q.id, quantity: 1 }], payments: [{ method: 'cash', amount: 100 }], created_by: 'x' }, 'store');
    expect(await db.listProducts()).toEqual([expect.objectContaining({ stock: 1, stock_milli: 1500, fractional: true })]);
    // Una línea con `qty_milli` (la escribirá F-10) ya resta exacto: 0,25.
    const data = JSON.parse((await sql.select<{ data: string }[]>('SELECT data FROM sales'))[0].data);
    data.items = [{ variant_id: q.id, quantity: 0, qty_milli: 250 }];
    await sql.execute('UPDATE sales SET data = $1', [JSON.stringify(data)]);
    expect(await db.listProducts()).toEqual([expect.objectContaining({ stock: 2, stock_milli: 2250 })]);
  });

  it('parseInventorySnapshot: conserva lo válido, descarta lo raro y lee currency_decimals', () => {
    const parsed = parseInventorySnapshot(inventory([
      { barcode: 'Q', name: 'q', stock: 2, stock_milli: 2500, fractional: 1, price: 1 },
      { barcode: 'R', name: 'r', stock: 2, stock_milli: 9999, fractional: 1, price: 1 },
      { barcode: 'S', name: 's', stock: 2, stock_milli: 2500, fractional: 2, price: 1 },
      { barcode: 'T', name: 't', stock: 1, fractional: 1, base_barcode: 'Q', units: 6, price: 1 },
    ], { currency_decimals: 2 }));
    expect(parsed.currency_decimals).toBe(2);
    expect(parsed.products[0]).toMatchObject({ fractional: 1, stock_milli: 2500 });
    expect(parsed.products[1]).toMatchObject({ fractional: 1 });
    expect(parsed.products[1]).not.toHaveProperty('stock_milli');
    expect(parsed.products[2]).not.toHaveProperty('fractional');
    expect(parsed.products[3]).not.toHaveProperty('fractional');
    for (const bad of [3, -1, 1.5, '2', null]) {
      expect(parseInventorySnapshot(inventory([], { currency_decimals: bad }))).not.toHaveProperty('currency_decimals');
    }
    expect(parseInventorySnapshot(inventory([]))).not.toHaveProperty('currency_decimals');
  });
});

describe('capacidad fractionalSales: se lee, pero el celular la declara apagada', () => {
  it('ausente = apagada; solo el 1 la enciende', () => {
    expect(parseCapabilities({}).fractionalSales).toBe(false);
    expect(parseCapabilities({ fractionalSales: 0 }).fractionalSales).toBe(false);
    expect(parseCapabilities({ fractionalSales: '1' }).fractionalSales).toBe(false);
    expect(parseCapabilities({ fractionalSales: 1 }).fractionalSales).toBe(true);
  });
});

describe('respaldos V10 ↔ V11', () => {
  const NOW = new Date('2026-12-23T20:00:00Z');
  const salesOf = (sql: SqlDb) => sql.select<Row[]>('SELECT * FROM sales ORDER BY id');
  const editsOf = (sql: SqlDb) => sql.select<Row[]>('SELECT * FROM sale_edits ORDER BY id');

  it('un respaldo de V10 (ediciones sin stock_delta_milli) restaura en V11 y rellena el Δ ×1000', async () => {
    const source = memoryDb();
    await seedV10(source);
    // El respaldo que habría hecho la app V10: el JSON de esa versión no conoce la columna nueva.
    const legacy = JSON.parse(JSON.stringify(await (await openMobileDb(source, () => [])).exportBackup(NOW, 'w1')));
    legacy.schema_version = 10;
    for (const row of legacy.sale_edits) delete row.stock_delta_milli;
    expect(() => parseMobileBackup(legacy)).not.toThrow();

    const target = memoryDb();
    const db = await openMobileDb(target, () => []);
    await db.restoreBackup(legacy, 'w1');
    expect((await editsOf(target)).map(row => JSON.parse(row.stock_delta_milli as string))).toEqual([{ 1: 2000, 3: -1000 }, { 1: 5000 }]);
    expect(await salesOf(target)).toEqual(await salesOf(source));
    expect(await stockOf(target)).toEqual(await stockOf(source));
  });

  it('el respaldo de una V11 trae stock_delta_milli y se restaura idéntico; uno de V12 se rechaza', async () => {
    const source = memoryDb();
    await seedV10(source);
    const sdb = await openMobileDb(source, () => []);
    const backup = JSON.parse(JSON.stringify(await sdb.exportBackup(NOW, 'w1')));
    expect(backup.schema_version).toBe(11);
    expect(backup.sale_edits[0]).toHaveProperty('stock_delta_milli');
    const target = memoryDb();
    await (await openMobileDb(target, () => [])).restoreBackup(backup, 'w1');
    expect(await editsOf(target)).toEqual(await editsOf(source));
    expect(await stockOf(target)).toEqual(await stockOf(source));
    // La tabla aplanada se rehace al restaurar, con las columnas nuevas.
    expect(await target.select('SELECT barcode, fractional, stock_milli FROM snapshot_products ORDER BY barcode'))
      .toEqual(await source.select('SELECT barcode, fractional, stock_milli FROM snapshot_products ORDER BY barcode'));
    expect(() => parseMobileBackup({ ...backup, schema_version: 12 })).toThrow('más nueva');
  });
});
