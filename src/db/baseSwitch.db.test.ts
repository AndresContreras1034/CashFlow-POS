// Cambio de base del PC, importación atómica, orden de inventarios y códigos repetidos, contra un SQLite real (el de Node).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { validateWorkday } from '../utils/workday';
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

const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const STORE = MOCK_STORES[0].id;
const PRICE = 100_000;
const A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const inventory = (extra: Record<string, unknown> = {}, stock = 10) => ({
  type: 'inventory_snapshot', schema_version: 1, snapshot_id: 's', generated_on: '2026-12-22', applied_shift_ids: [] as string[],
  products: [{ barcode: '770', name: 'Gomitas', stock, price: PRICE }], ...extra,
});

type Db = Awaited<ReturnType<typeof openMobileDb>>;
let sql: SqlDb;
let db: Db;
let variant: number;
let tick = 0;
const NOW = new Date();
const close = () => db.closeWorkday(worker, [], MOCK_STORES, new Date(NOW.getTime() + (tick += 1) * 60_000));
const stockOf = async () => (await db.listProducts()).find(product => product.id === variant)!.stock;
const sell = (quantity: number, extra: Record<string, unknown> = {}) => db.createSale({
  idempotency_key: `k${Math.random()}`, items: [{ variant_id: variant, quantity }],
  payments: [{ method: 'cash', amount: PRICE * quantity }], created_by: worker.name, ...extra,
} as never, STORE);
const count = async (table: string) => (await sql.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM ${table}`))[0].n;
const state = async () => Object.fromEntries((await sql.select<{ key: string; value: string }[]>('SELECT * FROM base_state')).map(r => [r.key, String(r.value)]));

beforeEach(async () => {
  tick = 0;
  sql = memoryDb();
  db = await openMobileDb(sql, () => []);
  await db.applyInventory(inventory());
  variant = (await db.listProducts())[0].id;
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
});

describe('base_id', () => {
  it('sin base recordada se adopta: no aparta nada y la jornada la lleva firmable y válida', async () => {
    await sell(2);
    const result = await db.applyInventory(inventory({ base_id: A }));
    expect(result.baseSwitch).toBeUndefined();
    expect(await count('set_aside')).toBe(0);
    expect(await stockOf()).toBe(8);
    const [workday] = await close();
    expect(workday.base_id).toBe(A);
    expect(validateWorkday(JSON.parse(JSON.stringify(workday))).errors).toEqual([]);
  });

  it('sin base_id conocido la jornada no lo lleva; un inventario sin base_id no cambia nada', async () => {
    await sell(1);
    expect((await close())[0]).not.toHaveProperty('base_id');
    await db.applyInventory(inventory({ base_id: A }));
    await db.applyInventory(inventory());
    expect((await state()).base_id).toBe(A);
    expect(await count('set_aside')).toBe(0);
  });

  it('otra base: lo anterior no resta stock ni se envía, y nada se borra', async () => {
    await db.applyInventory(inventory({ base_id: A }));
    const credit = await sell(1, { credit: { amount: PRICE }, payments: [], payment_mode: 'credit' });
    await close(); // enviada sin confirmar
    const sent = (await db.unconfirmedExports())[0].export_id;
    const unsent = await sell(3);
    await db.registerCreditPayment({ creditId: credit.credit!.id, amount: 1000 }, worker.id);
    await db.saveReturnReport({
      id: 'r1', workerId: worker.id, createdAt: NOW.toISOString(), reportDate: '2026-12-22', storeName: 'T', reason: 'damaged',
      items: [{ name: 'Gomitas', quantity: 1 }],
    } as never);
    await db.saveDeliveryResult({ id: 'd1', workerId: worker.id, saleId: 'x', entryDay: '2026-12-22', status: 'delivered', at: NOW.toISOString() } as never);
    const report = { worker_id: worker.id, store_id: STORE, report_date: '2026-12-22', outcome: 'closed', no_sale_reason: null, sales_total: null, notes: '', submitted_at: NOW.toISOString() } as never;
    await db.saveStore(MOCK_STORES[0], worker.id);
    await db.saveReports([report]);
    expect(await stockOf()).toBe(6);

    const result = await db.applyInventory(inventory({ base_id: B }, 50));
    expect(result.baseSwitch).toEqual({ unsentSales: 1, exportIds: [sent] });
    expect(await stockOf()).toBe(50);
    expect(await db.unconfirmedExports()).toEqual([]);
    const pending = await db.pendingWork([report]);
    expect(pending).toEqual({ sales: [], reports: [] });
    expect(await db.pendingReturnReports()).toEqual([]);
    expect(await db.pendingDeliveryResults()).toEqual([]);
    expect(await db.advanceSales()).toEqual([]);
    await expect(close()).rejects.toThrow('No hay ventas');
    // El historial sigue completo y visible.
    expect(await db.listSales()).toHaveLength(2);
    expect(await count('credit_payments')).toBe(1);
    expect(await count('return_reports')).toBe(1);
    expect(await count('exports')).toBe(1);
    expect((await db.getExport(sent)).export_id).toBe(sent);
    await expect(db.editSale(unsent.id, { items: [], reason: 'wrong_quantity' } as never, worker.id)).rejects.toThrow();
    await expect(db.registerCreditPayment({ creditId: credit.credit!.id, amount: 1 }, worker.id)).rejects.toThrow('base anterior');
    // Lo nuevo viaja con la base nueva y sin lo anterior.
    await sell(1);
    expect(await stockOf()).toBe(49);
    const [workday] = await close();
    expect(workday.base_id).toBe(B);
    expect(workday.sales).toHaveLength(1);
    expect(workday.returnReports).toBeUndefined();
    expect(workday.creditPayments).toBeUndefined();
  });

  it('un archivo viejo de la base retirada no la revive; uno posterior sí se puede', async () => {
    await db.applyInventory(inventory({ base_id: A, snapshot_seq: 9, generated_at: '2026-12-20T10:00:00Z' }));
    await db.applyInventory(inventory({ base_id: B, snapshot_seq: 2, generated_at: '2026-12-21T10:00:00Z' }));
    await expect(db.applyInventory(inventory({ base_id: A, snapshot_seq: 9, generated_at: '2026-12-20T10:00:00Z' })))
      .rejects.toThrow('más viejo');
    expect((await state()).base_id).toBe(B);
    await db.applyInventory(inventory({ base_id: A, snapshot_seq: 10, generated_at: '2026-12-22T10:00:00Z' }));
    expect((await state()).base_id).toBe(A);
  });
});

describe('orden y atomicidad', () => {
  it('uno más viejo no pisa al nuevo; otra base pasa por encima del número', async () => {
    await db.applyInventory(inventory({ base_id: A, snapshot_seq: 20 }, 7));
    await expect(db.applyInventory(inventory({ base_id: A, snapshot_seq: 19 }, 99))).rejects.toThrow('más viejo');
    await expect(db.applyInventory(inventory({ snapshot_seq: 19 }, 99))).rejects.toThrow('más viejo');
    expect(await stockOf()).toBe(7);
    await db.applyInventory(inventory({ base_id: B, snapshot_seq: 1 }, 3));
    expect(await stockOf()).toBe(3);
    expect((await state()).snapshot_seq).toBe('1');
  });

  it('si falla a mitad no queda nada: ni productos sin stock, ni base cambiada, ni ventas apartadas', async () => {
    await db.applyInventory(inventory({ base_id: A }));
    await sell(1);
    await sql.execute("CREATE TRIGGER boom BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const next = inventory({ base_id: B, products: [{ barcode: '999', name: 'Nuevo', stock: 5, price: 1 }] });
    await expect(db.applyInventory(next)).rejects.toThrow('boom');
    expect(await count('products')).toBe(1);
    expect(await count('set_aside')).toBe(0);
    expect(await count('inventory_inbox')).toBe(0);
    expect((await state()).base_id).toBe(A);
    expect(await stockOf()).toBe(9);
    await sql.execute('DROP TRIGGER boom');
    await db.applyInventory(next);
    expect((await db.listProducts()).map(p => [p.name, p.stock])).toEqual([['Nuevo', 5]]);
  });

  it('las tiendas de la ruta entran en la misma sentencia', async () => {
    await db.applyInventory(inventory({
      route_stores: [{ customer_id: 5, worker_id: worker.id, name: 'Don Pepe', address: 'Calle 1, La Mesa', latitude: 4, longitude: -74 }],
    }), worker.id);
    expect(await db.listStores()).toEqual([expect.objectContaining({ id: '5', name: 'Don Pepe', address: 'Calle 1', municipality: 'La Mesa' })]);
  });
});

describe('códigos repetidos', () => {
  it('se informan y vale la primera aparición (nombre, precio y stock)', async () => {
    const result = await db.applyInventory(inventory({
      products: [{ barcode: '770', name: 'Gomitas', stock: 4, price: 10 }, { barcode: '770', name: 'Chocolatina', stock: 90, price: 99 }],
    }));
    expect(result.duplicated).toEqual(['770: Gomitas / Chocolatina']);
    expect(result.updated).toBe(1);
    expect((await db.listProducts()).map(p => [p.name, p.price, p.stock])).toEqual([['Gomitas', 10, 4]]);
  });
});

describe('migración y respaldo', () => {
  it('un celular en el esquema 14 sube al 15 sin tocar datos', async () => {
    const old = memoryDb();
    await migrate(old, MIGRATIONS.slice(0, 14));
    await old.execute("INSERT INTO products (barcode, name, price) VALUES ('1', 'x', 1)");
    expect(await migrate(old)).toBe(15);
    expect(await old.select('SELECT barcode FROM products')).toEqual([{ barcode: '1' }]);
  });

  it('el respaldo lleva la base y lo apartado, y al restaurar sigue sin enviarse', async () => {
    await db.applyInventory(inventory({ base_id: A }));
    await sell(2);
    await db.applyInventory(inventory({ base_id: B }, 30));
    const backup = JSON.parse(JSON.stringify(await db.exportBackup(NOW, worker.id)));
    const target = await openMobileDb(memoryDb(), () => []);
    await target.restoreBackup(backup, worker.id);
    expect((await target.pendingWork([])).sales).toEqual([]);
    expect((await target.listProducts())[0].stock).toBe(30);
    expect(await target.listSales()).toHaveLength(1);
  });
});

describe('tienda creada aquí y renombrada en el PC', () => {
  it('sigue siendo una sola: la local toma el nombre del PC', async () => {
    const local = { ...MOCK_STORES[0], id: 'store-abc', name: 'La Esquina', municipality: 'Soacha' };
    await db.saveStore(local, worker.id);
    await db.applyInventory(inventory({
      route_stores: [{ customer_id: 12, worker_id: worker.id, name: 'La Esquina Centro', address: 'Calle 1, Soacha', latitude: 4, longitude: -74 }],
      store_links: [{ local_id: 'store-abc', customer_id: 12 }],
    }), worker.id);
    const names = (await db.listStores()).filter(store => ['store-abc', '12'].includes(store.id)).map(store => store.name);
    expect(names).toEqual(['La Esquina Centro', 'La Esquina Centro']);
  });
});

describe('teléfono corregido en el celular', () => {
  it('se conserva mientras el PC mande el de siempre; si el PC lo cambia, gana el PC', async () => {
    const route = (phone: string) => inventory({
      route_stores: [{ customer_id: 12, worker_id: worker.id, name: 'Don Pepe', address: 'Calle 1, Soacha', phone, latitude: 4, longitude: -74 }],
    });
    const phoneOf = async () => (await db.listStores()).find(store => store.id === '12')!.phone;
    await db.applyInventory(route('6011111111'), worker.id);
    await sql.execute("UPDATE customers SET phone = '3002222222' WHERE id = '12'");
    await db.applyInventory(route('6011111111'), worker.id);
    expect(await phoneOf()).toBe('3002222222');
    await db.applyInventory(route('3009999999'), worker.id);
    expect(await phoneOf()).toBe('3009999999');
  });
});
