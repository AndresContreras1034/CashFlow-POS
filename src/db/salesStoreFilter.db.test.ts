// Corre contra un SQLite real: el filtro por tiendas del historial (QOE-13).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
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

type Db = Awaited<ReturnType<typeof openMobileDb>>;
let db: Db;
let variant: number;

beforeEach(async () => {
  db = await openMobileDb(memoryDb());
  await db.applyInventory({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [],
    products: [{ barcode: '7700000000043', name: 'Gomitas', stock: 100, price: 1000 }],
  });
  variant = (await db.listProducts())[0].id;
  const sell = (key: string, store: string | null) => db.createSale({
    idempotency_key: key, items: [{ variant_id: variant, quantity: 1 }], payments: [{ method: 'cash', amount: 1000 }], created_by: 'x',
  }, store);
  await sell('a', 'T1'); await sell('b', 'T2'); await sell('c', 'T1'); await sell('d', null);
});

const page = (storeIds?: readonly string[]) => db.listSalesPage({ page: 1, pageSize: 20, storeIds });

describe('listSalesPage por tiendas', () => {
  it('sin filtro trae todo; con tiendas, solo esas (total y suma también)', async () => {
    expect((await page()).total).toBe(4);
    const t1 = await page(['T1']);
    expect(t1.sales.map(sale => sale.store_id)).toEqual(['T1', 'T1']);
    expect(t1).toMatchObject({ total: 2, totalAmount: 2000 });
    expect((await page(['T1', 'T2'])).total).toBe(3);
  });
  it('lista vacía = ninguna venta; tienda inexistente = ninguna', async () => {
    expect(await page([])).toMatchObject({ total: 0, sales: [], totalAmount: 0 });
    expect((await page(['NO'])).total).toBe(0);
  });
  it('un id con comillas o SQL no rompe nada (va como parámetro)', async () => {
    expect((await page(["T1' OR '1'='1"])).total).toBe(0);
  });
});
