// Respaldo comprimido contra un SQLite real: ida y vuelta, y archivos dañados.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import type { peerSold } from '../utils/advances';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { encodeBackup, openBackupFile, writeParts } from '../utils/backupFile';
import { MIGRATIONS, migrate, openMobileDb, type SqlDb } from './mobileDb';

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

type Db = Awaited<ReturnType<typeof openMobileDb>>;
const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const NOW = new Date('2026-12-09T20:00:00Z');
const DATA_TABLES = ['products', 'sales', 'snapshots', 'exports', 'customers', 'visits'];

/** Todas las tablas, incluidas las de resumen. */
const dump = async (sql: SqlDb) => {
  const tables: Record<string, unknown[]> = {};
  for (const table of [...DATA_TABLES, 'sent_sales', 'sent_reports', 'shifts']) {
    tables[table] = await sql.select<unknown[]>(`SELECT * FROM ${table} ORDER BY 1, 2`);
  }
  return tables;
};

async function fill(sql: SqlDb, db: Db) {
  await db.applyInventory({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-09', applied_shift_ids: [],
    products: [{ barcode: '7700000000043', name: 'Gomitas "Trululu" ñ 🍬\n80 g', stock: 10_000, price: 420000 }],
  });
  const [product] = await db.listProducts();
  await db.saveStore({ ...MOCK_STORES[0], id: 'store-ñ', name: 'La Ñapa 🍭' }, worker.id);
  const report = {
    worker_id: worker.id, store_id: 'store-ñ', report_date: '2026-12-09', outcome: 'closed' as const,
    no_sale_reason: null, sales_total: null, notes: 'Línea 1\nLínea 2 "comillas" \\   fin',
    submitted_at: '2026-12-09T15:00:00.000Z',
  };
  await db.saveReports([report]);
  for (let i = 0; i < 300; i += 1) {
    await db.createSale({
      idempotency_key: `a${i}`,
      items: [{ variant_id: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: product.price }],
      created_by: worker.name,
    }, MOCK_STORES[0].id);
  }
  await db.closeWorkday(worker, [report], [{ ...MOCK_STORES[0], id: 'store-ñ' }], NOW);
  // Filas grandes para que el archivo salga en varias partes comprimidas.
  for (let i = 0; i < 1500; i += 1) {
    const noise = Array.from({ length: 40 }, () => Math.random().toString(36)).join('');
    await sql.execute('INSERT INTO sales (idempotency_key, data) VALUES ($1, $2)', [
      `b${i}`,
      JSON.stringify({ n: i, noise, status: 'completed', items: [], payments: [], created_at: '2026-12-09T15:00:00.000Z' }),
    ]);
  }
}

const compress = async (db: Db) => {
  const parts: Uint8Array[] = [];
  await db.streamBackup(
    (header, rows) => writeParts(encodeBackup(header, rows), async bytes => { parts.push(bytes); }, 16 * 1024),
    NOW, worker.id,
  );
  return { parts, file: new Blob(parts as BlobPart[]) };
};

const restore = async (db: Db, file: Blob, workerId = worker.id) => {
  const source = await openBackupFile(file);
  return 'legacy' in source
    ? db.restoreBackup(source.legacy, workerId)
    : db.restoreFrom(source, workerId);
};

const gzip = (text: string) => new Response(
  new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
).blob();
const gunzip = (file: Blob) => new Response(
  file.stream().pipeThrough(new DecompressionStream('gzip')),
).text();

describe('stock tras bajar el inventario del PC', () => {
  const product = (barcode: string, stock: number) => ({ barcode, name: barcode, stock, price: 1000 });
  const snapshot = (products: unknown[], extra: Record<string, unknown> = {}) => ({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-09', applied_shift_ids: [] as string[],
    products, ...extra,
  });
  const sell = (db: Db, key: string, id: number, quantity: number) => db.createSale({
    idempotency_key: key,
    items: [{ variant_id: id, quantity }],
    payments: [{ method: 'cash', amount: 1000 * quantity }],
    created_by: worker.name,
  }, MOCK_STORES[0].id);

  it('solo vuelve a restar las ventas que el PC no descontó', async () => {
    const db = await openMobileDb(memoryDb());
    await db.applyInventory(snapshot([product('a', 10)]));
    const [{ id }] = await db.listProducts();
    await sell(db, 'k1', id, 2);
    await sell(db, 'k2', id, 3);
    const [workday] = await db.closeWorkday(worker, [], [MOCK_STORES[0]], NOW);
    const rejected = workday.sales.find(sale => sale.items[0].quantity === 3)!;
    // El PC descontó la venta de 2 (10 - 2 = 8) y rechazó la de 3.
    await db.applyInventory(snapshot([product('a', 8)], {
      partial_shift_ids: [workday.shift.id], unapplied_sale_ids: [rejected.id],
    }));
    expect((await db.listProducts())[0].stock).toBe(5);
  });

  it('dos celulares se restan las ventas mediante sus avances, sin contar dos veces', async () => {
    const seller = await openMobileDb(memoryDb());
    let shared: Parameters<typeof peerSold>[0] = [];
    const other = await openMobileDb(memoryDb(), () => shared);
    const stockOfOther = async () => (await other.listProducts())[0].stock;
    await seller.applyInventory(snapshot([product('a', 10)]));
    await other.applyInventory(snapshot([product('a', 10)]));
    const publish = async () => {
      shared = [{
        format: 'cashflow-advance', format_version: 1, worker_id: 'w2',
        generated_at: new Date().toISOString(), sales: await seller.advanceSales(),
      }];
    };
    const [{ id }] = await seller.listProducts();
    await sell(seller, 'k1', id, 4);
    await publish();
    expect(await stockOfOther()).toBe(6);
    const [workday] = await seller.closeWorkday(worker, [], [MOCK_STORES[0]], NOW);
    await publish();
    expect(await stockOfOther()).toBe(6);
    // El PC la importa: quien baja ese inventario ya no la resta otra vez.
    await other.applyInventory(snapshot([product('a', 6)], { applied_shift_ids: [workday.shift.id] }));
    expect(await stockOfOther()).toBe(6);
  });

  it('no ofrece productos que el PC dejó de enviar, pero conserva su código', async () => {
    const db = await openMobileDb(memoryDb());
    await db.applyInventory(snapshot([product('a', 5), product('b', 5)]));
    const gone = (await db.listProducts()).find(item => item.barcode === 'b')!;
    await sell(db, 'k1', gone.id, 1);
    await db.applyInventory(snapshot([product('a', 5)]));
    expect((await db.listProducts()).map(item => item.barcode)).toEqual(['a']);
    await expect(sell(db, 'k2', gone.id, 1)).rejects.toThrow('no existe');
    const [workday] = await db.closeWorkday(worker, [], [MOCK_STORES[0]], NOW);
    expect(workday.sales[0].items[0].barcode).toBe('b');
  });
});

// Cada prueba arma y comprime una base grande: bajo carga (compilación, otras pruebas en paralelo)
// pasa de los 5 s por defecto. El tiempo no es lo que se prueba, así que el límite es holgado.
describe('respaldo comprimido', { timeout: 120_000 }, () => {
  let sql: SqlDb;
  let db: Db;
  let backup: Awaited<ReturnType<typeof compress>>;

  beforeEach(async () => {
    sql = memoryDb();
    db = await openMobileDb(sql);
    await fill(sql, db);
    backup = await compress(db);
  }, 120_000);

  it('devuelve exactamente los mismos datos', async () => {
    expect(backup.parts.length).toBeGreaterThan(3);
    expect(Math.max(...backup.parts.slice(0, -1).map(part => part.length))).toBeLessThan(128 * 1024);
    const plain = JSON.stringify(await db.exportBackup(NOW, worker.id));
    expect(backup.file.size).toBeLessThan(plain.length / 1.5);

    const target = memoryDb();
    const fresh = await openMobileDb(target);
    expect(await restore(fresh, backup.file)).toEqual({ sales: 1800, generatedAt: NOW.toISOString() });
    expect(await dump(target)).toEqual(await dump(sql));
  });

  it('sigue restaurando los respaldos .json anteriores', async () => {
    const old = new Blob([JSON.stringify(await db.exportBackup(NOW), null, 2)]);
    const target = memoryDb();
    await restore(await openMobileDb(target), old);
    expect(await dump(target)).toEqual(await dump(sql));
  });

  it('rechaza un archivo cortado o alterado sin tocar la base', async () => {
    // Una base con datos propios (restauración que se había cortado): tampoco se toca.
    const target = memoryDb();
    const fresh = await openMobileDb(target);
    await target.execute("INSERT INTO meta (key, value) VALUES ('restore_in_progress', 'x')");
    await target.execute("INSERT INTO sales (id, data) VALUES (999999, '{}')");
    const before = await dump(target);

    const { file } = backup;
    const text = await gunzip(file);
    const lines = text.split('\n');
    const bytes = new Uint8Array(await file.arrayBuffer());
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    const damaged = [
      ...[2, 20, Math.floor(file.size / 2), file.size - 9, file.size - 1].map(size => file.slice(0, size)),
      new Blob([bytes]),
      // Gzip completo, pero el texto se cortó en un salto de línea o perdió una fila.
      await gzip(`${lines.slice(0, 50).join('\n')}\n`),
      await gzip(lines.filter((_, i) => i !== 40).join('\n')),
      await gzip(text.slice(0, text.length - 200)),
    ];
    for (const broken of damaged) {
      await expect(restore(fresh, broken)).rejects.toThrow(/incompleto o dañado|no es un respaldo|El respaldo está dañado/);
    }
    expect(await dump(target)).toEqual(before);
  });

  it('rechaza el respaldo de otro vendedor y los archivos que no son respaldos', async () => {
    const fresh = await openMobileDb(memoryDb());
    await expect(restore(fresh, backup.file, 'w-otro')).rejects.toThrow(`ID "${worker.id}"`);
    await expect(restore(fresh, new Blob([]))).rejects.toThrow('0 bytes');
    await expect(restore(fresh, new Blob(['hola']))).rejects.toThrow('no es un respaldo');
    await expect(restore(fresh, await gzip('{"type":"otra"}\n'))).rejects.toThrow('no es un respaldo');
    await expect(restore(fresh, await gzip('{"type":"mobile_backup","format":3}\n'))).rejects.toThrow('más nueva');
    expect(await fresh.listSales()).toHaveLength(0);
  });
});

describe('resumen de jornadas enviadas', { timeout: 120_000 }, () => {
  it('se llena con el historial que ya había al actualizar la app', async () => {
    const source = memoryDb();
    const db = await openMobileDb(source);
    await fill(source, db);

    const old = memoryDb();
    await migrate(old, MIGRATIONS.slice(0, 2));
    for (const table of DATA_TABLES) {
      // El esquema viejo aún no tiene las columnas de migraciones posteriores (p. ej. las de contacto de la tienda en V13).
      const known = new Set((await old.select<{ name: string }[]>(`PRAGMA table_info(${table})`)).map(column => column.name));
      for (const row of await source.select<Record<string, unknown>[]>(`SELECT * FROM ${table}`)) {
        const columns = Object.keys(row).filter(column => known.has(column));
        await old.execute(
          `INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map((_, i) => `$${i + 1}`).join()})`,
          columns.map(column => row[column]),
        );
      }
    }
    const upgraded = await openMobileDb(old);
    expect(await dump(old)).toEqual(await dump(source));
    const { total } = await upgraded.listExports({ page: 1, pageSize: 5 });
    expect(total).toBe((await db.listExports({ page: 1, pageSize: 5 })).total);
    expect(total).toBeGreaterThan(0);
  });

  it('con «since» trae lo reciente, lo sin enviar y los diez últimos', async () => {
    const db = await openMobileDb(memoryDb());
    const [store] = MOCK_STORES;
    await db.saveStore(store, worker.id);
    const report = (day: number) => ({
      worker_id: worker.id, store_id: store.id, report_date: `2026-11-${String(day).padStart(2, '0')}`,
      outcome: 'closed' as const, no_sale_reason: null, sales_total: null, notes: '',
      submitted_at: `2026-11-${String(day).padStart(2, '0')}T15:00:00.000Z`,
    });
    await db.saveReports(Array.from({ length: 25 }, (_, i) => report(i + 1)));
    await db.closeWorkday(worker, await db.listReports(worker.id), [store], NOW);
    await db.saveReports([{ ...report(3), outcome: 'not_found', submitted_at: '2026-11-26T10:00:00.000Z' }]);

    const recent = await db.listReports(worker.id, '2026-11-20');
    expect(recent.map(row => Number(row.report_date.slice(8))))
      .toEqual([3, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
    expect(await db.countReports(worker.id)).toBe(25);
    expect((await db.pendingWork(recent)).reports).toHaveLength(1);
  });
});
