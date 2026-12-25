// M2: cobro Pagado / Fiado / mixto guardado por createSale y enviado en la jornada.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { buildMobileWorkdays } from '../utils/mobileWorkday';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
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
const store = MOCK_STORES[0].id;
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [],
  products: [{ barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 100, price: 300000 }],
};
const TOTAL = 15_000_000; // 50 × 300000

async function setup() {
  const db = await openMobileDb(memoryDb());
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventory);
  const [product] = await db.listProducts();
  const sell = (extra: object, key: string, storeId: string | null = store) => db.createSale({
    idempotency_key: key, items: [{ variant_id: product.id, quantity: 50 }], created_by: worker.name,
    payments: [], ...extra,
  }, storeId);
  return { db, sell };
}

describe('createSale con cobro simplificado', () => {
  it('todo pagado', async () => {
    const { sell } = await setup();
    const sale = await sell({
      payment_mode: 'paid', paid_amount: TOTAL, payments: [{ method: 'cash', amount: TOTAL, declared: false }],
    }, 'k1');
    expect(sale).toMatchObject({ total: TOTAL, payment_mode: 'paid', paid_amount: TOTAL, cash_received: null, change_given: null });
    expect(sale.payments).toEqual([expect.objectContaining({ method: 'cash', amount: TOTAL, declared: false })]);
    expect(sale.credit).toBeUndefined();
  });

  it('todo fiado', async () => {
    const { sell } = await setup();
    // Relativa: la venta se crea con el reloj real y un fiado no puede vencer antes.
    const dueDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const sale = await sell({ payment_mode: 'credit', paid_amount: 0, credit: { amount: TOTAL, due_date: dueDate } }, 'k2');
    expect(sale.payments).toEqual([]);
    expect(sale.credit).toMatchObject({ amount: TOTAL, due_date: dueDate });
    expect(sale.credit!.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('mixto: viaja en creditSales con pagado + fiado = total', async () => {
    const { sell } = await setup();
    const sale = await sell({
      payment_mode: 'mixed', paid_amount: 10_000_000, payments: [{ method: 'cash', amount: 10_000_000, declared: false }],
      credit: { amount: 5_000_000 },
    }, 'k3');
    expect(sale.payments).toHaveLength(1);
    const [day] = buildMobileWorkdays({
      worker, reports: [], stores: MOCK_STORES, now: new Date('2026-12-22T20:00:00Z'),
      sales: [{ sale: sale as never, barcodes: { [sale.items[0].variant_id]: '7700000000043' } }],
      capabilities: ALL_CAPABILITIES,
    });
    expect(day.sales[0].payments).toEqual([{ method: 'cash', amount: 10_000_000, declared: false }]);
    expect(day.creditSales).toEqual([expect.objectContaining({ id: sale.credit!.id, amount: 5_000_000, saleId: day.sales[0].id })]);
  });

  it('pagos + fiado que no suman el total se rechazan', async () => {
    const { sell } = await setup();
    await expect(sell({ payments: [{ method: 'cash', amount: 10_000_000, declared: false }], credit: { amount: 1 } }, 'k4'))
      .rejects.toThrow('no suman');
    await expect(sell({ payments: [{ method: 'cash', amount: TOTAL + 1, declared: false }] }, 'k5')).rejects.toThrow('no suman');
  });

  it('fiado sin cliente se rechaza', async () => {
    const { sell } = await setup();
    await expect(sell({ credit: { amount: TOTAL } }, 'k6', null)).rejects.toThrow('cliente');
  });

  it('reintento con la misma clave (sin conexión) no duplica la venta ni el fiado', async () => {
    const { db, sell } = await setup();
    const a = await sell({ payment_mode: 'credit', paid_amount: 0, credit: { amount: TOTAL } }, 'same');
    const b = await sell({ payment_mode: 'credit', paid_amount: 0, credit: { amount: TOTAL } }, 'same');
    expect(b.id).toBe(a.id);
    expect(b.credit!.id).toBe(a.credit!.id);
    expect((await db.listSales()).length).toBe(1);
  });

  it('venta vieja con método (tarjeta) convive con la nueva sin método', async () => {
    const { db, sell } = await setup();
    await sell({ payments: [{ method: 'card', amount: TOTAL }] }, 'old');
    await sell({ payments: [{ method: 'cash', amount: TOTAL, declared: false }], payment_mode: 'paid', paid_amount: TOTAL }, 'new');
    expect((await db.listSales()).length).toBe(2);
  });
});
