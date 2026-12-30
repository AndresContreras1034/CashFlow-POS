// Corre contra un SQLite real: el que trae Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MOCK_CATALOG, MOCK_STORES } from '../test/fixtures';
import { previewImport } from '../utils/workday';
import { MIGRATIONS, insertBatches, migrate, openMobileDb, parseMobileBackup, type SqlDb } from './mobileDb';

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

const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const inventory = (stock: number, appliedShifts: string[] = []) => ({
  type: 'inventory_snapshot',
  schema_version: 1,
  generated_on: '2026-12-09',
  applied_shift_ids: appliedShifts,
  products: [{ barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock, price: 420000 }],
});

describe('base de datos del celular', () => {
  let sql: SqlDb;
  let db: Awaited<ReturnType<typeof openMobileDb>>;

  beforeEach(async () => {
    sql = memoryDb();
    db = await openMobileDb(sql);
    await db.applyInventory(inventory(10));
  });

  const sell = async (quantity: number, key?: string) => {
    const [product] = await db.listProducts();
    return db.createSale({
      idempotency_key: key,
      items: [{ variant_id: product.id, quantity }],
      payments: [{ method: 'cash', amount: product.price * quantity }],
      created_by: worker.name,
    }, MOCK_STORES[0].id);
  };
  const stock = async () => (await db.listProducts())[0].stock;

  it('guarda la venta, descuenta stock y no la duplica al reintentar', async () => {
    const sale = await sell(3, 'intento-1');
    expect((await sell(3, 'intento-1')).id).toBe(sale.id);
    expect(await db.listSales()).toHaveLength(1);
    expect(await stock()).toBe(7);
  });

  it('al cerrar varios días atrasados marca cada venta con su jornada', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-07T15:00:00Z'));
      const first = await sell(1);
      vi.setSystemTime(new Date('2026-12-08T15:00:00Z'));
      const second = await sell(2);
      const workdays = await db.closeWorkday(worker, [], MOCK_STORES);
      expect(workdays).toHaveLength(2);
      const [row] = await sql.select<{ sent_sales: string }[]>('SELECT sent_sales FROM exports');
      expect(JSON.parse(row.sent_sales)).toEqual({
        [first.id]: workdays[0].shift.id,
        [second.id]: workdays[1].shift.id,
      });
      expect((await db.pendingWork([])).sales).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('actualiza las tiendas de la ruta que manda el PC', async () => {
    const store = (customer_id: number, worker_id: string) => ({
      customer_id, worker_id, name: `Tienda ${customer_id}`,
      address: 'Calle 1, Tena', latitude: 4.65, longitude: -74.39,
    });
    await db.applyInventory({ ...inventory(10), route_stores: [store(1, 'w1'), store(2, 'w1'), store(3, 'w2')] }, 'w1');
    expect((await db.listStores()).map(item => item.id).sort()).toEqual(['1', '2']);
    expect((await db.listStores())[0].municipality).toBe('Tena');

    await db.applyInventory({ ...inventory(10), route_stores: [store(2, 'w1')] }, 'w1');
    expect((await db.listStores()).map(item => item.id)).toEqual(['2']);
    // Un inventario de un PC anterior no toca las tiendas.
    await db.applyInventory(inventory(10), 'w1');
    expect(await db.listStores()).toHaveLength(1);
  });

  it('no acumula inventarios viejos y conserva las ventas', async () => {
    await sell(2);
    for (let index = 0; index < 8; index += 1) await db.applyInventory(inventory(10));
    const [row] = await sql.select<{ total: number }[]>('SELECT COUNT(*) AS total FROM snapshots');
    expect(row.total).toBe(3);
    expect(await db.listSales()).toHaveLength(1);
  });

  it('devuelve en la jornada el id del último inventario cargado', async () => {
    await db.applyInventory({ ...inventory(10), snapshot_id: 'viejo' });
    await db.applyInventory({ ...inventory(10), snapshot_id: 'nuevo' });
    await sell(1);
    const [workday] = await db.closeWorkday(worker, [], MOCK_STORES);
    expect(workday.catalog_snapshot_id).toBe('nuevo');
  });

  it('sin id en el inventario no agrega el campo a la jornada', async () => {
    await sell(1);
    const [workday] = await db.closeWorkday(worker, [], MOCK_STORES);
    expect(workday).not.toHaveProperty('catalog_snapshot_id');
  });

  it('permite volver a sacar las jornadas que el PC no ha confirmado', async () => {
    await sell(1);
    const [first] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-09T20:00:00Z'));
    await sell(1);
    const [second] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-09T21:00:00Z'));

    expect(await db.lastExport()).toEqual([second]);
    expect(await db.unconfirmedExports()).toEqual([first, second]);

    await db.applyInventory(inventory(8, [first.shift.id]));
    expect(await db.unconfirmedExports()).toEqual([second]);
  });

  it('lista las jornadas cerradas por páginas, con su estado, sin borrar ninguna', async () => {
    await sell(1);
    const [first] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-09T20:00:00Z'));
    await sell(2);
    const [second] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-10T20:00:00Z'));
    await db.applyInventory(inventory(8, [first.shift.id]));

    const page = await db.listExports({ page: 1, pageSize: 1 });
    expect(page.total).toBe(2);
    expect(page.items).toEqual([expect.objectContaining({
      exportId: second.export_id, sales: 1, amount: second.summary?.sales_total, confirmed: false,
    })]);

    const older = await db.listExports({ page: 2, pageSize: 1 });
    expect(older.items[0]).toMatchObject({ exportId: first.export_id, confirmed: true });

    const day = second.shift.opened_at.slice(0, 10);
    expect((await db.listExports({ from: day, page: 1, pageSize: 20 })).total).toBe(2);
    expect((await db.listExports({ from: '9999-01-01', page: 1, pageSize: 20 }))).toEqual({ total: 0, items: [] });
    expect(await db.getExport(first.export_id)).toEqual(first);
    await expect(db.getExport('no-existe')).rejects.toThrow('No se encontró');
  });

  it('no deja cambiar el ID del vendedor con ventas sin confirmar', async () => {
    expect(await db.workerIdConflict('w2')).toBeNull();
    await db.rememberWorkerId('w1');
    await sell(1);
    expect(await db.workerIdConflict('w2')).toBe('w1');
    expect(await db.workerIdConflict('w1')).toBeNull();

    const [workday] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-09T20:00:00Z'));
    expect(await db.workerIdConflict('w2')).toBe('w1');
    await db.applyInventory(inventory(9, [workday.shift.id]));
    expect(await db.workerIdConflict('w2')).toBeNull();
  });

  it('conserva los datos al volver a abrir la app', async () => {
    await sell(2);
    const reopened = await openMobileDb(sql);
    expect(await reopened.listSales()).toHaveLength(1);
    expect((await reopened.listProducts())[0].stock).toBe(8);
  });

  it('vende sin existencias solo con confirmación y deja el stock en negativo', async () => {
    const [product] = await db.listProducts();
    await db.createSale({
      items: [{ variant_id: product.id, quantity: 13 }],
      payments: [{ method: 'cash', amount: product.price * 13 }],
      allow_oversell: true,
    }, null);

    expect((await db.listProducts())[0].stock).toBe(product.stock - 13);
    const [workday] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-09T20:00:00Z'));
    expect(workday.sales[0].items[0].quantity).toBe(13);
  });

  it('rechaza vender más de lo disponible o con pagos incompletos', async () => {
    await expect(sell(11)).rejects.toThrow('Stock insuficiente');
    const [product] = await db.listProducts();
    await expect(db.createSale({ items: [{ variant_id: product.id, quantity: 1 }], payments: [] }, null))
      .rejects.toThrow('Los pagos no suman');
    expect(await db.listSales()).toHaveLength(0);
  });

  it('devuelve el stock al anular', async () => {
    const sale = await sell(4);
    await db.voidSale(sale.id, { target_status: 'cancelled', reason: 'Error' });
    expect(await stock()).toBe(10);
  });

  it('cierra una jornada que el administrador acepta y no la envía dos veces', async () => {
    const sale = await sell(2);
    const workdays = await db.closeWorkday(worker, [], MOCK_STORES);
    const preview = previewImport(
      workdays.map(raw => ({ fileName: 'jornada.json', raw })), [], MOCK_CATALOG,
      { knownWorkerIds: [worker.id] },
    );
    expect(preview.items.flatMap(item => item.errors)).toEqual([]);
    expect(preview.accepted).toHaveLength(1);
    await expect(db.closeWorkday(worker, [], MOCK_STORES)).rejects.toThrow('No hay ventas');
    await expect(db.voidSale(sale.id, { target_status: 'cancelled', reason: 'Tarde' }))
      .rejects.toThrow('ya se envió');
  });

  it('exporta con el contrato del administrador: subtotal bruto y descuento total', async () => {
    const [product] = await db.listProducts();
    const gross = product.price * 2;
    await db.createSale({
      items: [{ variant_id: product.id, quantity: 2, discount: 1000 }],
      discount: 500,
      payments: [{ method: 'cash', amount: gross - 1500 }],
      created_by: worker.name,
    }, null);
    const [workday] = await db.closeWorkday(worker, [], MOCK_STORES);
    const [sale] = workday.sales;
    expect(sale).toMatchObject({ subtotal: gross, discount: 1500, total: gross - 1500, tax: 0 });
    expect(sale.items[0]).toMatchObject({ discount: 1000, subtotal: gross - 1000 });
    const preview = previewImport([{ fileName: 'jornada.json', raw: workday }], [], MOCK_CATALOG, { knownWorkerIds: [worker.id] });
    expect(preview.items.flatMap(item => item.errors)).toEqual([]);
  });

  it('al recibir inventario solo descuenta lo que el administrador no ha incluido', async () => {
    await sell(2);
    const [sent] = await db.closeWorkday(worker, [], MOCK_STORES);
    await sell(3);
    await db.applyInventory(inventory(50, [sent.shift.id]));
    expect(await stock()).toBe(47);
  });

  it('guarda tiendas y visitas, y reemplaza el informe del mismo día', async () => {
    const store = { id: 'store-1', name: 'La Esquina', address: 'Calle 4', municipality: 'La Mesa', coordinates: [4.63, -74.45] as [number, number] };
    await db.saveStore(store, worker.id);
    const report = {
      worker_id: worker.id, store_id: store.id, report_date: '2026-12-09', outcome: 'closed' as const,
      no_sale_reason: null, sales_total: null, notes: '', submitted_at: '2026-12-09T15:00:00.000Z',
    };
    await db.saveReports([report]);
    await db.saveReports([{ ...report, outcome: 'not_found', submitted_at: '2026-12-09T16:00:00.000Z' }]);

    const reopened = await openMobileDb(sql);
    expect(await reopened.listStores()).toEqual([store]);
    expect(await reopened.listReports(worker.id)).toMatchObject([{ store_id: store.id, outcome: 'not_found' }]);
    const [workday] = await reopened.closeWorkday(worker, await reopened.listReports(worker.id), [store]);
    expect(workday.customers_registered).toMatchObject([{ key: 'local:store-1', name: 'La Esquina', city: 'La Mesa' }]);
  });

  it('avisa de productos nuevos que llegan sin precio', async () => {
    const file = inventory(5);
    const result = await db.applyInventory({
      ...file,
      products: [...file.products, { barcode: '999', name: 'Nuevo sin precio', stock: 1 }],
    });
    expect(result.withoutPrice).toEqual(['Nuevo sin precio']);
    expect(await db.listProducts()).toHaveLength(1);
  });

  it('dos ventas al mismo tiempo no venden dos veces el mismo stock', async () => {
    const results = await Promise.allSettled([sell(6), sell(6)]);
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await stock()).toBe(4);
    expect(await db.listSales()).toHaveLength(1);
  });

  it('cada venta simultánea recibe su propio id', async () => {
    const [a, b, c] = await Promise.all([sell(1, 'a'), sell(2, 'b'), sell(3, 'c')]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    expect([a, b, c].map(sale => sale.items[0].quantity)).toEqual([1, 2, 3]);
  });

  describe('migraciones', () => {
    const version = async (target: SqlDb) =>
      (await target.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version;

    it('deja la base en la última versión y no repite migraciones', async () => {
      expect(await version(sql)).toBe(MIGRATIONS.length);
      await openMobileDb(sql);
      expect(await version(sql)).toBe(MIGRATIONS.length);
    });

    it('aplica solo las migraciones nuevas sobre datos existentes', async () => {
      await sell(1);
      const next = [...MIGRATIONS, ['CREATE TABLE extra (id INTEGER PRIMARY KEY)']];
      expect(await migrate(sql, next)).toBe(MIGRATIONS.length + 1);
      expect(await version(sql)).toBe(MIGRATIONS.length + 1);
      expect(await db.listSales()).toHaveLength(1);
    });

    it('no abre datos de una versión más nueva de la app', async () => {
      await sql.execute(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
      await expect(openMobileDb(sql)).rejects.toThrow('versión más nueva');
    });
  });

  describe('respaldo', () => {
    it('restaura las ventas pendientes con sus ids en un celular nuevo', async () => {
      const first = await sell(2, 'k1');
      await db.closeWorkday(worker, [], MOCK_STORES);
      const pending = await sell(3, 'k2');
      const backup = JSON.parse(JSON.stringify(await db.exportBackup()));

      const fresh = await openMobileDb(memoryDb());
      expect(await fresh.restoreBackup(backup)).toMatchObject({ sales: 2 });
      expect((await fresh.listSales()).map(sale => sale.id)).toEqual([pending.id, first.id]);
      expect((await fresh.listProducts())[0].stock).toBe(5);
      expect((await fresh.pendingWork([])).sales.map(sale => sale.id)).toEqual([pending.id]);
      // La venta ya enviada no se vuelve a enviar ni a anular.
      await expect(fresh.voidSale(first.id, { target_status: 'cancelled', reason: 'x' })).rejects.toThrow('ya se envió');
      // Reintentar la misma venta no la duplica.
      expect((await fresh.createSale({
        idempotency_key: 'k2', items: [{ variant_id: 1, quantity: 3 }], payments: [],
      }, null)).id).toBe(pending.id);
    });

    it('restaura muchas filas por grupos, sin perder ninguna', async () => {
      for (let i = 0; i < 450; i += 1) {
        await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES ($1, $2, $3)', [
          i + 1, i % 2 ? `k${i}` : null, JSON.stringify({ n: i, status: 'completed', items: [], payments: [] }),
        ]);
      }
      const backup = JSON.parse(JSON.stringify(await db.exportBackup()));
      const fresh = await openMobileDb(memoryDb());
      await fresh.restoreBackup(backup);
      expect((await fresh.exportBackup()).sales).toEqual(backup.sales);
    });

    it('agrupa por columnas iguales, filas y tamaño', () => {
      const small = Array.from({ length: 401 }, (_, id) => ({ id }));
      expect(insertBatches(small).map(batch => batch.length)).toEqual([200, 200, 1]);
      expect(insertBatches([{ a: 1 }, { b: 2 }, { b: 3 }]).map(batch => batch.length)).toEqual([1, 2]);
      const big = [1, 2, 3].map(id => ({ id, data: 'x'.repeat(250_000) }));
      expect(insertBatches(big).map(batch => batch.length)).toEqual([1, 1, 1]);
      expect(insertBatches([])).toEqual([]);
    });

    it('no mezcla el respaldo de otro vendedor', async () => {
      await sell(1);
      const fresh = await openMobileDb(memoryDb());
      // Solo ventas sin enviar: el dueño viene escrito en el respaldo.
      const unsent = JSON.parse(JSON.stringify(await db.exportBackup(new Date(), worker.id)));
      await expect(fresh.restoreBackup(unsent, 'w-otro')).rejects.toThrow(`ID "${worker.id}"`);
      // Respaldo antiguo, sin ese dato: se reconoce por la jornada cerrada.
      await db.closeWorkday(worker, [], MOCK_STORES);
      const old = JSON.parse(JSON.stringify(await db.exportBackup()));
      await expect(fresh.restoreBackup(old, 'w-otro')).rejects.toThrow(`ID "${worker.id}"`);
      expect(await fresh.listSales()).toHaveLength(0);
      expect(await fresh.restoreBackup(old, worker.id)).toMatchObject({ sales: 1 });
    });

    it('el respaldo lleva devoluciones y entregas sin enviar', async () => {
      await sql.execute(
        "INSERT INTO return_reports (id, worker_id, created_at, report_date, store_name, reason, items) VALUES ('r1','w1','2026-12-30T10:00:00Z','2026-12-30','Tienda','damaged','[]')",
      );
      await sql.execute(
        "INSERT INTO delivery_results (id, worker_id, sale_id, entry_day, status, at) VALUES ('d1','w1','s1','2026-12-30','delivered','2026-12-30T10:00:00Z')",
      );
      const backup = JSON.parse(JSON.stringify(await db.exportBackup()));
      const target = memoryDb();
      await (await openMobileDb(target)).restoreBackup(backup);
      expect(await target.select('SELECT id FROM return_reports')).toEqual([{ id: 'r1' }]);
      expect(await target.select('SELECT id FROM delivery_results')).toEqual([{ id: 'd1' }]);
    });

    it('restaura aunque al vincular ya hayan llegado las tiendas del PC', async () => {
      await sell(1);
      const backup = JSON.parse(JSON.stringify(await db.exportBackup()));
      const fresh = await openMobileDb(memoryDb());
      await fresh.applyInventory({ ...inventory(10), route_stores: [{ customer_id: 1, worker_id: 'w1', name: 'Tienda 1', address: 'Calle 1, Tena', latitude: 4.65, longitude: -74.39 }] }, 'w1');
      await expect(fresh.restoreBackup(backup)).resolves.toMatchObject({ sales: 1 });
    });

    it('no restaura sobre un celular con ventas', async () => {
      await sell(1);
      const backup = await db.exportBackup();
      await expect(db.restoreBackup(backup)).rejects.toThrow('ya tiene ventas');
      expect(await db.listSales()).toHaveLength(1);
    });

    it('no borra visitas ni tiendas sin enviar aunque no haya ventas', async () => {
      const backup = await db.exportBackup();
      const store = { id: 'store-9', name: 'Nueva', address: '', municipality: '', coordinates: [4.6, -74.4] as [number, number] };
      await db.saveStore(store, worker.id);
      await expect(db.restoreBackup(backup)).rejects.toThrow('tiendas');
      expect(await db.listStores()).toEqual([store]);
    });

    it('valida todo el archivo antes de borrar', async () => {
      const backup = await db.exportBackup();
      const damaged = { ...backup, visits: [{ 'Bad-Column': 1 }] };
      await expect(db.restoreBackup(damaged)).rejects.toThrow('dañado');
      expect(await db.listProducts()).toHaveLength(1);
      expect(await db.isRestoreIncomplete()).toBe(false);
    });

    it('rechaza columnas que no existen y visitas sin su tienda, sin borrar nada', async () => {
      const backup = await db.exportBackup();
      const wrongColumn = { ...backup, sales: [{ id: 1, data: '{}', foo_bar: 1 }] };
      await expect(db.restoreBackup(wrongColumn)).rejects.toThrow('columna foo_bar');
      const missingRequired = { ...backup, sales: [{ id: 1 }] };
      await expect(db.restoreBackup(missingRequired)).rejects.toThrow('falta data');
      const orphanVisit = {
        ...backup,
        visits: [{
          worker_id: 'w1', customer_id: 'store-404', report_date: '2026-12-09',
          outcome: 'no_sale', submitted_at: '2026-12-09T15:00:00.000Z',
        }],
      };
      await expect(db.restoreBackup(orphanVisit)).rejects.toThrow('store-404');
      expect(await db.listProducts()).toHaveLength(1);
      expect(await db.isRestoreIncomplete()).toBe(false);
    });

    it('con una restauración a medias no deja vender ni guardar nada', async () => {
      await sql.execute("INSERT INTO meta (key, value) VALUES ('restore_in_progress', 'x')");
      const [product] = await db.listProducts();
      await expect(db.createSale({
        items: [{ variant_id: product.id, quantity: 1 }],
        payments: [{ method: 'cash', amount: product.price }],
      }, null)).rejects.toThrow('a medias');
      const store = { id: 'store-9', name: 'Nueva', address: '', municipality: '', coordinates: [4.6, -74.4] as [number, number] };
      await expect(db.saveStore(store, worker.id)).rejects.toThrow('a medias');
      await expect(db.applyInventory(inventory(3))).rejects.toThrow('a medias');
      expect(await db.listSales()).toHaveLength(0);
    });

    it('si una restauración se cortó, deja repetirla', async () => {
      const source = await openMobileDb(memoryDb());
      await source.applyInventory(inventory(10));
      const [product] = await source.listProducts();
      const sale = await source.createSale({
        items: [{ variant_id: product.id, quantity: 1 }],
        payments: [{ method: 'cash', amount: product.price }],
      }, null);
      const backup = await source.exportBackup();
      // Simula un corte: quedó la marca y una venta a medias.
      await sql.execute("INSERT INTO meta (key, value) VALUES ('restore_in_progress', 'x')");
      await sql.execute("INSERT INTO sales (id, idempotency_key, data) VALUES (99, NULL, '{}')");
      expect(await db.isRestoreIncomplete()).toBe(true);

      await db.restoreBackup(backup);
      expect((await db.listSales()).map(row => row.id)).toEqual([sale.id]);
      expect(await db.isRestoreIncomplete()).toBe(false);
    });

    it('rechaza archivos que no son respaldos o son de una versión más nueva', () => {
      expect(() => parseMobileBackup({ type: 'inventory_snapshot' })).toThrow('no es un respaldo');
      expect(() => parseMobileBackup({ type: 'mobile_backup', schema_version: 99 })).toThrow('más nueva');
      expect(() => parseMobileBackup({ type: 'mobile_backup', schema_version: 1, sales: [] })).toThrow('incompleto');
    });
  });

  describe('listSalesPage', () => {
    const insert = (id: number, createdAt: string, status: string, total: number, by: string, method: string) =>
      sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES ($1, $2, $3)', [
        id, `k${id}`,
        JSON.stringify({
          status, total, created_by: by, created_at: createdAt, items: [],
          payments: [{ method, amount: total }],
        }),
      ]);

    beforeEach(async () => {
      // 03:00 UTC del 12 es el 11 a las 22:00 en Colombia.
      await insert(1, '2026-12-12T03:00:00.000Z', 'completed', 1000, 'Andrés', 'cash');
      await insert(2, '2026-12-12T05:00:00.000Z', 'completed', 2000, 'Andrés', 'card');
      await insert(3, '2026-12-12T15:00:00.000Z', 'cancelled', 4000, 'Andrés', 'cash');
      await insert(4, '2026-12-12T16:00:00.000Z', 'completed', 8000, 'Laura', 'cash');
    });

    it('usa el día de Colombia para filtrar por fecha', async () => {
      const day11 = await db.listSalesPage({ dateFrom: '2026-12-11', dateTo: '2026-12-11', page: 1, pageSize: 20 });
      expect(day11.sales.map(sale => sale.id)).toEqual([1]);
      const day12 = await db.listSalesPage({ dateFrom: '2026-12-12', dateTo: '2026-12-12', page: 1, pageSize: 20 });
      expect(day12.sales.map(sale => sale.id)).toEqual([4, 3, 2]);
    });

    it('suma solo las completadas y respeta los filtros', async () => {
      const mine = await db.listSalesPage({ createdBy: 'Andrés', page: 1, pageSize: 20 });
      expect(mine.total).toBe(3);
      expect(mine.totalAmount).toBe(3000);
      const cash = await db.listSalesPage({ paymentMethod: 'cash', status: 'completed', page: 1, pageSize: 20 });
      expect(cash.sales.map(sale => sale.id)).toEqual([4, 1]);
      expect(cash.totalAmount).toBe(9000);
      expect((await db.listSalesPage({ saleId: 2, page: 1, pageSize: 20 })).sales).toHaveLength(1);
    });

    it('pagina sin traer todo el historial', async () => {
      const first = await db.listSalesPage({ page: 1, pageSize: 3 });
      const second = await db.listSalesPage({ page: 2, pageSize: 3 });
      expect(first.sales.map(sale => sale.id)).toEqual([4, 3, 2]);
      expect(second.sales.map(sale => sale.id)).toEqual([1]);
      expect(first.total).toBe(4);
    });
  });

  describe('rendimiento con datos reales', () => {
    // La consulta anterior tardaba minutos con este volumen. El límite es holgado a propósito:
    // protege contra volver a una consulta cuadrática, no mide milisegundos.
    it('calcula el stock de 2000 productos con 1500 ventas en pocos segundos', async () => {
      const products = Array.from({ length: 2000 }, (_, index) => ({
        barcode: `77${index + 1}`, name: `Producto ${index + 1}`, stock: 50, price: 1000 + index,
      }));
      await db.applyInventory({ ...inventory(10), products });
      const list = await db.listProducts();
      expect(list).toHaveLength(2000); // el que el PC ya no envía no se ofrece
      for (let sale = 1; sale <= 1500; sale += 1) {
        await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES ($1, $2, $3)', [
          1000 + sale, `bench${sale}`,
          JSON.stringify({
            status: 'completed', total: 3000, created_by: 'x', created_at: '2026-12-12T15:00:00.000Z',
            items: [{ variant_id: list[sale % 2000].id, quantity: 2 }, { variant_id: list[(sale * 7) % 2000].id, quantity: 1 }],
            payments: [{ method: 'cash', amount: 3000 }],
          }),
        ]);
      }
      const started = performance.now();
      const withStock = await db.listProducts();
      const elapsed = performance.now() - started;
      expect(withStock).toHaveLength(2000);
      expect(withStock.reduce((sum, product) => sum + product.stock, 0)).toBe(2000 * 50 - 1500 * 3);
      expect(elapsed).toBeLessThan(3000);
    }, 60_000);
  });
});
