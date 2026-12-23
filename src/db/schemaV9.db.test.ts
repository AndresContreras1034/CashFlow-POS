// Migración 9 / P2 (R-16: índices y sale_methods) sobre una base del esquema anterior con datos, y
// equivalencia exacta: las consultas nuevas devuelven lo mismo que las anteriores.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, PRODUCTS_WITH_STOCK, migrate, openMobileDb, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return {
    execute: async (query, values) => run(query, values),
    select: async <T>(query: string, values?: unknown[]) => run(query, values) as T,
  };
}

const version = async (sql: SqlDb) =>
  (await sql.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version;

/** El catálogo no cambia en V9 (se descartó la reescritura de `uncounted`: ver docs/RENDIMIENTO-CELULAR-P2.md). */

const METHODS = ['cash', 'card', 'transfer', 'credit'];
const SELLERS = ['Andrés', 'Laura', 'Pedro'];

/** Ventas variadas: varios pagos, pagos repetidos, sin pagos, anuladas y de días distintos. */
function saleData(i: number, productIds: number[]) {
  const status = i % 7 === 0 ? 'cancelled' : 'completed';
  const payments = i % 11 === 0 ? [] // sin pagos
    : i % 5 === 0 ? [{ method: METHODS[i % 4], amount: 1000 }, { method: METHODS[(i + 1) % 4], amount: 2000 }]
      : i % 13 === 0 ? [{ method: 'cash', amount: 1500 }, { method: 'cash', amount: 1500 }] // medio repetido
        : [{ method: METHODS[i % 4], amount: 3000 }];
  return JSON.stringify({
    status, total: 3000, created_by: SELLERS[i % 3],
    created_at: new Date(Date.UTC(2026, 10, 1) + i * 5 * 3_600_000).toISOString(),
    items: [{ variant_id: productIds[i % productIds.length], quantity: 1 + (i % 3) }],
    payments,
  });
}

async function seedV8(sql: SqlDb) {
  await migrate(sql, MIGRATIONS.slice(0, 8));
  expect(await version(sql)).toBe(8);
  for (let p = 1; p <= 6; p += 1) {
    await sql.execute('INSERT INTO products (id, barcode, name, price) VALUES ($1, $2, $3, 1000)', [p, `77${p}`, `Producto ${p}`]);
  }
  const snapshot = {
    products: [1, 2, 3, 4, 5, 6].map(p => ({ barcode: `77${p}`, stock: 100, price: 1000 })),
    applied_shift_ids: ['S0', 'S1'],
    partial_shift_ids: ['S2'],
    unapplied_sale_ids: ['sale-S2-30', 'sale-S2-31'],
  };
  await sql.execute('INSERT INTO snapshots (payload) VALUES ($1)', [JSON.stringify(snapshot)]);
  const ids = [1, 2, 3, 4, 5, 6];
  for (let i = 1; i <= 60; i += 1) {
    await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES ($1, $2, $3)', [i, `k${i}`, saleData(i, ids)]);
  }
  // Voids por UPDATE, como hace la app.
  await sql.execute("UPDATE sales SET data = json_set(data, '$.status', 'cancelled') WHERE id IN (3, 17)");
  // Jornadas: S0 y S1 aplicadas, S2 parcial, S3 recibida sin aplicar; el resto (51-60) sin enviar.
  const sent: Record<string, string> = {};
  for (let i = 1; i <= 50; i += 1) sent[i] = i <= 15 ? 'S0' : i <= 25 ? 'S1' : i <= 35 ? 'S2' : 'S3';
  const workdays = ['S0', 'S1', 'S2', 'S3'].map(id => ({
    shift: { id, opened_at: '2026-11-01T10:00:00Z', closed_at: '2026-11-01T20:00:00Z' },
    export_id: `E-${id}`, summary: { sales_count: 1, sales_total: 1 },
  }));
  await sql.execute('INSERT INTO exports (workdays, sent_sales, sent_reports) VALUES ($1, $2, $3)', [
    JSON.stringify(workdays), JSON.stringify(sent), '[]',
  ]);
}

/** Consulta de ventas tal como era antes: recorre el JSON de todas. */
async function oldPage(sql: SqlDb, q: { status?: string; createdBy?: string; method?: string; from?: string; to?: string }) {
  const where: string[] = [];
  const args: unknown[] = [];
  const bind = (v: unknown) => '$' + args.push(v);
  const day = "date(json_extract(data, '$.created_at'), '-5 hours')";
  if (q.status) where.push(`json_extract(data, '$.status') = ${bind(q.status)}`);
  if (q.createdBy) where.push(`json_extract(data, '$.created_by') = ${bind(q.createdBy)}`);
  if (q.from) where.push(`${day} >= ${bind(q.from)}`);
  if (q.to) where.push(`${day} <= ${bind(q.to)}`);
  if (q.method) where.push(`EXISTS (SELECT 1 FROM json_each(data, '$.payments') p WHERE json_extract(p.value, '$.method') = ${bind(q.method)})`);
  const condition = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const [totals] = await sql.select<{ total: number; amount: number | null }[]>(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN json_extract(data, '$.status') = 'completed' THEN json_extract(data, '$.total') ELSE 0 END) AS amount FROM sales ${condition}`,
    args,
  );
  const rows = await sql.select<{ id: number }[]>(`SELECT id FROM sales ${condition} ORDER BY id DESC`, args);
  return { ids: rows.map(row => row.id), total: totals.total, amount: totals.amount ?? 0 };
}

const FILTERS = (() => {
  const out: Parameters<typeof oldPage>[1][] = [{}];
  for (const status of [undefined, 'completed', 'cancelled', 'nada']) {
    for (const createdBy of [undefined, ...SELLERS, 'Nadie']) {
      for (const method of [undefined, ...METHODS, 'crypto']) {
        for (const range of [{}, { from: '2026-11-03', to: '2026-11-05' }, { from: '2026-11-10' }]) {
          out.push({ status, createdBy, method, ...range });
        }
      }
    }
  }
  return out;
})();

describe('migración 9: índices y medios de pago', () => {
  it('sobre una base del esquema anterior con datos: mismas respuestas y resumen completo', async () => {
    const sql = memoryDb();
    await seedV8(sql);

    // Respuestas ANTES (consultas y SQL del esquema 8).
    const beforePages = await Promise.all(FILTERS.map(filter => oldPage(sql, filter)));
    const beforeStock = await sql.select<unknown[]>(PRODUCTS_WITH_STOCK);
    const beforeSales = await sql.select<unknown[]>('SELECT * FROM sales ORDER BY id');

    const db = await openMobileDb(sql);
    expect(await version(sql)).toBe(MIGRATIONS.length);
    expect(MIGRATIONS.length).toBe(10);

    // Las ventas no se tocan; el stock es idéntico, fila por fila.
    expect(await sql.select<unknown[]>('SELECT * FROM sales ORDER BY id')).toEqual(beforeSales);
    expect(await sql.select<unknown[]>(PRODUCTS_WITH_STOCK)).toEqual(beforeStock);
    const stocks = (await sql.select<{ stock: number }[]>(PRODUCTS_WITH_STOCK)).map(row => row.stock);
    expect(new Set(stocks).size).toBeGreaterThan(1); // la prueba no es trivial

    // Cada filtro devuelve las mismas ventas, cantidad y suma.
    let nonEmpty = 0;
    for (const [index, filter] of FILTERS.entries()) {
      const page = await db.listSalesPage({
        status: filter.status, createdBy: filter.createdBy, paymentMethod: filter.method,
        dateFrom: filter.from, dateTo: filter.to, page: 1, pageSize: 1000,
      });
      expect({ ids: page.sales.map(sale => sale.id), total: page.total, amount: page.totalAmount }, JSON.stringify(filter))
        .toEqual(beforePages[index]);
      if (page.total > 0) nonEmpty += 1;
    }
    expect(nonEmpty).toBeGreaterThan(100);

    // sale_methods se rellenó con todo el historial: igual a lo que dicen los JSON.
    const fromJson = await sql.select<unknown[]>(
      `SELECT DISTINCT json_extract(p.value, '$.method') AS method, s.id AS sale_id
       FROM sales s, json_each(s.data, '$.payments') p
       WHERE json_extract(p.value, '$.method') IS NOT NULL ORDER BY 1, 2`,
    );
    expect(await sql.select<unknown[]>('SELECT method, sale_id FROM sale_methods ORDER BY 1, 2')).toEqual(fromJson);
    expect(fromJson.length).toBeGreaterThan(40);
  });

  it('usa los índices nuevos y mantiene sale_methods al vender, anular y borrar', async () => {
    const sql = memoryDb();
    await seedV8(sql);
    const db = await openMobileDb(sql);
    const plan = async (query: string) =>
      (await sql.select<{ detail: string }[]>(`EXPLAIN QUERY PLAN ${query}`)).map(row => row.detail).join(' | ');
    expect(await plan("SELECT COUNT(*) FROM sales WHERE json_extract(data, '$.created_by') = 'Laura'")).toContain('sales_creator');
    expect(await plan("SELECT id FROM sales WHERE id IN (SELECT sale_id FROM sale_methods WHERE method = 'card')")).toContain('sale_methods');

    const methodsOf = async (id: number) =>
      (await sql.select<{ method: string }[]>('SELECT method FROM sale_methods WHERE sale_id = $1 ORDER BY 1', [id])).map(r => r.method);
    // Vender (el cierre de la jornada y el stock siguen funcionando con la tabla nueva).
    const [product] = await db.listProducts();
    const sale = await db.createSale({
      items: [{ variant_id: product.id, quantity: 1 }],
      payments: [{ method: 'transfer', amount: product.price - 100 }, { method: 'cash', amount: 100 }],
      created_by: 'Laura',
    }, null);
    expect(await methodsOf(sale.id)).toEqual(['cash', 'transfer']);
    expect((await db.listSalesPage({ paymentMethod: 'transfer', createdBy: 'Laura', page: 1, pageSize: 5 })).sales.map(s => s.id))
      .toContain(sale.id);
    // Anular (UPDATE del JSON): los medios siguen, el estado cambia en las consultas.
    await db.voidSale(sale.id, { target_status: 'cancelled', reason: 'prueba', performed_by: 'Laura' });
    expect(await methodsOf(sale.id)).toEqual(['cash', 'transfer']);
    const voided = await db.listSalesPage({ paymentMethod: 'transfer', status: 'cancelled', createdBy: 'Laura', page: 1, pageSize: 100 });
    expect(voided.sales.map(s => s.id)).toContain(sale.id);
    // Un UPDATE que cambia los pagos se refleja; borrar la venta limpia la tabla.
    await sql.execute("UPDATE sales SET data = json_set(data, '$.payments', json('[{\"method\":\"card\",\"amount\":1}]')) WHERE id = $1", [sale.id]);
    expect(await methodsOf(sale.id)).toEqual(['card']);
    await sql.execute('DELETE FROM sales WHERE id = $1', [sale.id]);
    expect(await methodsOf(sale.id)).toEqual([]);
  });

  it('repetir la migración (corte a medias) no cambia nada', async () => {
    const sql = memoryDb();
    await seedV8(sql);
    await openMobileDb(sql);
    const snapshot = () => sql.select<unknown[]>('SELECT method, sale_id FROM sale_methods ORDER BY 1, 2');
    const before = await snapshot();
    // Como si user_version no hubiera llegado a guardarse.
    await sql.execute('PRAGMA user_version = 8');
    // La V10 (columnas de `return_reports`) tampoco había llegado: se quitan para repetir desde la V9.
    for (const column of ['validation_origin', 'money_returned', 'linked_sale_local_id']) {
      await sql.execute(`ALTER TABLE return_reports DROP COLUMN ${column}`);
    }
    await migrate(sql);
    expect(await version(sql)).toBe(MIGRATIONS.length);
    expect(await snapshot()).toEqual(before);
  });

  it('respaldos V7, V8 y V9 se restauran en V9: sale_methods se rehace y no viaja en el respaldo', async () => {
    const source = memoryDb();
    await seedV8(source);
    const sdb = await openMobileDb(source, () => []);
    const backup = (await sdb.exportBackup(new Date('2026-12-22T20:00:00Z'))) as unknown as Record<string, unknown>;
    expect(Object.keys(backup)).not.toContain('sale_methods');
    const rows = (sql: SqlDb) => sql.select<unknown[]>('SELECT method, sale_id FROM sale_methods ORDER BY 1, 2');
    for (const schema of [7, 8, 9]) {
      const target = memoryDb();
      const tdb = await openMobileDb(target, () => []);
      await tdb.restoreBackup({ ...backup, schema_version: schema });
      expect(await version(target)).toBe(MIGRATIONS.length);
      expect(await rows(target)).toEqual(await rows(source));
      expect((await rows(target)).length).toBeGreaterThan(40);
      expect(await tdb.listSalesPage({ paymentMethod: 'card', page: 1, pageSize: 1000 }))
        .toEqual(await sdb.listSalesPage({ paymentMethod: 'card', page: 1, pageSize: 1000 }));
      expect(await tdb.listProducts()).toEqual(await sdb.listProducts());
    }
  });
});
