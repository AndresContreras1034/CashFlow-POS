// Esquema 8: abonos a fiados (`credit_payments`). Contra un SQLite real (el de Node).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { encodeBackup, openBackupFile, writeParts } from '../utils/backupFile';
import { ALL_CAPABILITIES, NO_CAPABILITIES } from '../utils/pcCapabilities';
import { findLastSaleIdOfStore } from '../utils/repeatOrder';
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
type Db = Awaited<ReturnType<typeof openMobileDb>>;

const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const store = MOCK_STORES[0].id;
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [],
  products: [{ barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 1000, price: 300000 }],
};
const TOTAL = 15_000_000; // 50 × 300000
const version = async (sql: SqlDb) => (await sql.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version;

async function setup(capabilities = ALL_CAPABILITIES) {
  const sql = memoryDb();
  const db = await openMobileDb(sql);
  await db.saveCapabilities(capabilities, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventory);
  const [product] = await db.listProducts();
  const sellCredit = (key: string, credit = TOTAL, paid = TOTAL - credit) => db.createSale({
    idempotency_key: key, items: [{ variant_id: product.id, quantity: 50 }], created_by: worker.name,
    payments: paid > 0 ? [{ method: 'cash', amount: paid, declared: false }] : [], paid_amount: paid,
    credit: { amount: credit, due_date: null },
  }, store);
  return { sql, db, sellCredit };
}
const creditOf = async (db: Db, creditId: string) => (await db.listCredits()).find(row => row.creditId === creditId)!;

describe('migración 8 desde la versión 7 con datos', () => {
  it('agrega credit_payments sin tocar una fila existente y se puede repetir', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 7));
    expect(await version(sql)).toBe(7);
    await sql.execute("INSERT INTO products (id, barcode, name, price) VALUES (1, '7700000000043', 'Gomitas', 300000)");
    const data = JSON.stringify({
      id: 1, store_id: store, customer_id: null, subtotal: TOTAL, tax: 0, discount: 0, total: TOTAL, status: 'completed',
      notes: null, courtesy_reason: null, cash_received: null, change_given: null, created_by: 'x',
      created_at: new Date().toISOString(), voided_at: null, void_reason: null, voided_by: null,
      items: [{ id: 1, sale_id: 1, variant_id: 1, quantity: 50, unit_price: 300000, unit_cost: null, discount: 0, tax: 0, subtotal: TOTAL }],
      payments: [], item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
      credit: { id: 'cred-viejo', amount: TOTAL, due_date: null, note: null },
    });
    await sql.execute("INSERT INTO sales (id, idempotency_key, data) VALUES (1, 'k1', $1)", [data]);
    const before = await sql.select('SELECT * FROM sales');

    expect(await migrate(sql)).toBe(MIGRATIONS.length);
    expect(MIGRATIONS.length).toBe(15);
    expect(await version(sql)).toBe(15);
    expect(await sql.select('SELECT * FROM sales')).toEqual(before);
    expect(await sql.select('SELECT * FROM credit_payments')).toEqual([]);
    expect(await migrate(sql)).toBe(MIGRATIONS.length);

    // El fiado que ya existía en la venta aparece con su saldo completo.
    const db = await openMobileDb(sql);
    expect(await db.listCredits()).toEqual([expect.objectContaining({ creditId: 'cred-viejo', amount: TOTAL, balance: TOTAL, paid: 0, status: 'al_dia' })]);
  });
});

describe('registrar abonos', () => {
  it('saldo con 0, 1 y varios abonos; guarda monto, fecha y nota', async () => {
    const { db, sellCredit } = await setup();
    const sale = await sellCredit('k1');
    const id = sale.credit!.id;
    expect(await creditOf(db, id)).toMatchObject({ balance: TOTAL, paid: 0, payments: [] });
    const first = await db.registerCreditPayment({ creditId: id, amount: 5_000_000, note: 'Abono en tienda' }, worker.id);
    expect(first).toMatchObject({ amount: 5_000_000, note: 'Abono en tienda', method: 'cash', sentExportId: null, saleId: sale.id });
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await creditOf(db, id)).toMatchObject({ balance: 10_000_000, paid: 5_000_000 });
    await db.registerCreditPayment({ creditId: id, amount: 2_500_000 }, worker.id);
    await db.registerCreditPayment({ creditId: id, amount: 7_500_000 }, worker.id);
    expect(await creditOf(db, id)).toMatchObject({ balance: 0, paid: TOTAL, status: 'pagado' });
    expect((await creditOf(db, id)).payments).toHaveLength(3);
  });

  it('un abono mayor al saldo se bloquea y no se guarda; tampoco en un fiado ya pagado', async () => {
    const { db, sql, sellCredit } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    await expect(db.registerCreditPayment({ creditId: id, amount: TOTAL + 1 }, worker.id)).rejects.toThrow('mayor que el saldo');
    await db.registerCreditPayment({ creditId: id, amount: TOTAL - 100 }, worker.id);
    await expect(db.registerCreditPayment({ creditId: id, amount: 101 }, worker.id)).rejects.toThrow('mayor que el saldo');
    await db.registerCreditPayment({ creditId: id, amount: 100 }, worker.id);
    await expect(db.registerCreditPayment({ creditId: id, amount: 1 }, worker.id)).rejects.toThrow('ya está pagado');
    expect(await sql.select('SELECT id FROM credit_payments')).toHaveLength(2);
  });

  it('dos toques seguidos no pueden pasarse del saldo', async () => {
    const { db, sellCredit } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    const results = await Promise.allSettled([
      db.registerCreditPayment({ creditId: id, amount: 9_000_000 }, worker.id),
      db.registerCreditPayment({ creditId: id, amount: 9_000_000 }, worker.id),
    ]);
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await creditOf(db, id)).balance).toBe(6_000_000);
  });

  it('PC sin la capacidad fiados: bloquea con el aviso y no guarda nada', async () => {
    const { db, sql, sellCredit } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    await db.saveCapabilities(NO_CAPABILITIES, '2026-12-02T00:00:00Z');
    await expect(db.registerCreditPayment({ creditId: id, amount: 100 }, worker.id)).rejects.toThrow('El PC aún no admite fiado');
    expect(await sql.select('SELECT id FROM credit_payments')).toEqual([]);
  });

  it('fiado desconocido, fecha futura o anterior al fiado, y venta anulada: bloquea', async () => {
    const { db, sellCredit } = await setup();
    const sale = await sellCredit('k1');
    const id = sale.credit!.id;
    await expect(db.registerCreditPayment({ creditId: 'no-existe', amount: 1 }, worker.id)).rejects.toThrow('No se encontró');
    await expect(db.registerCreditPayment({ creditId: id, amount: 1, date: '2099-01-01' }, worker.id)).rejects.toThrow('futura');
    await expect(db.registerCreditPayment({ creditId: id, amount: 1, date: '2000-01-01' }, worker.id)).rejects.toThrow('anterior');
    await db.voidSale(sale.id, { reason: 'error' } as never);
    await expect(db.registerCreditPayment({ creditId: id, amount: 1 }, worker.id)).rejects.toThrow('No se encontró');
  });
});

describe('abonos en la jornada', () => {
  it('fiado y abono salen juntos, validan, quedan ligados y no se repiten', async () => {
    const { db, sellCredit, sql } = await setup();
    const id = (await sellCredit('k1', 5_000_000, 10_000_000)).credit!.id;
    const payment = await db.registerCreditPayment({ creditId: id, amount: 2_000_000, note: 'hoy' }, worker.id);

    const days = await db.closeWorkday(worker, [], MOCK_STORES);
    expect(days).toHaveLength(1);
    const [day] = days;
    expect(day.creditSales).toEqual([expect.objectContaining({ id, amount: 5_000_000 })]);
    expect(day.creditPayments).toEqual([expect.objectContaining({ id: payment.id, creditId: id, amount: 2_000_000, method: 'cash', note: 'hoy' })]);
    expect(validateWorkday(day).errors).toEqual([]);
    expect(validateWorkday(JSON.parse(JSON.stringify(day))).errors).toEqual([]);

    const [saved] = await sql.select<{ sent_export_id: string | null }[]>('SELECT sent_export_id FROM credit_payments');
    expect(saved.sent_export_id).toBe(day.export_id);
    expect((await creditOf(db, id)).payments[0].sentExportId).toBe(day.export_id);
    // Reenviar la jornada guardada lleva exactamente el mismo id: el PC lo deduplica por (device_id, id).
    const resent = await db.getExport(day.export_id);
    expect(resent.creditPayments).toEqual(day.creditPayments);
    expect(resent.creditPayments![0].id).toBe(payment.id);
  });

  it('abono a un fiado ya enviado viaja solo, en una jornada nueva, y una sola vez', async () => {
    const { db, sellCredit } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    await db.closeWorkday(worker, [], MOCK_STORES);
    const payment = await db.registerCreditPayment({ creditId: id, amount: 3_000_000 }, worker.id);
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES, new Date(Date.now() + 60_000));
    expect(day.sales).toEqual([]);
    expect(day.creditSales).toBeUndefined();
    expect(day.creditPayments!.map(p => p.id)).toEqual([payment.id]);
    expect(validateWorkday(day).errors).toEqual([]);
    await expect(db.closeWorkday(worker, [], MOCK_STORES)).rejects.toThrow('No hay ventas ni visitas nuevas');
  });

  it('sin la capacidad el abono queda pendiente (no se pierde) y sale al encenderla', async () => {
    const { db, sellCredit, sql } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    await db.closeWorkday(worker, [], MOCK_STORES);
    const payment = await db.registerCreditPayment({ creditId: id, amount: 1_000_000 }, worker.id);
    await db.saveCapabilities(NO_CAPABILITIES, '2026-12-02T00:00:00Z');
    await expect(db.closeWorkday(worker, [], MOCK_STORES)).rejects.toThrow('No hay ventas ni visitas nuevas');
    expect((await sql.select<{ sent_export_id: string | null }[]>('SELECT sent_export_id FROM credit_payments'))[0].sent_export_id).toBeNull();
    expect((await creditOf(db, id)).balance).toBe(TOTAL - 1_000_000); // el saldo local ya lo descuenta
    await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-03T00:00:00Z');
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES);
    expect(day.creditPayments![0].id).toBe(payment.id);
  });

  it('un abono cuyo fiado el PC aún no conoce (venta sin enviar y sin fiados) espera', async () => {
    const { db, sellCredit } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    await db.registerCreditPayment({ creditId: id, amount: 1_000_000 }, worker.id);
    // Con fiados encendido sale con su fiado (misma jornada); se comprueba arriba. Aquí: otra venta pagada
    // permite cerrar con la capacidad apagada y el abono (del fiado sin enviar) no viaja.
    await db.saveCapabilities(NO_CAPABILITIES, '2026-12-02T00:00:00Z');
    const [product] = await db.listProducts();
    await db.createSale({
      idempotency_key: 'paid', items: [{ variant_id: product.id, quantity: 1 }], created_by: worker.name,
      payments: [{ method: 'cash', amount: product.price, declared: false }],
    }, store);
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES);
    expect(day.creditPayments).toBeUndefined();
    expect(day.creditSales).toBeUndefined();
  });
});

describe('respaldos con abonos', () => {
  const compress = async (db: Db, transform?: (row: [string, Record<string, unknown>]) => boolean, schema?: number) => {
    const parts: Uint8Array[] = [];
    await db.streamBackup((header, rows) => {
      async function* filtered() { for await (const row of rows) if (!transform || transform(row)) yield row; }
      return writeParts(encodeBackup(schema ? { ...header, schema_version: schema } : header, filtered()), async bytes => { parts.push(bytes); });
    }, new Date('2026-12-22T20:00:00Z'), worker.id);
    return new Blob(parts as BlobPart[]);
  };
  const restore = async (db: Db, file: Blob) => {
    const source = await openBackupFile(file);
    return 'legacy' in source ? db.restoreBackup(source.legacy, worker.id) : db.restoreFrom(source, worker.id);
  };
  const rows = (sql: SqlDb) => sql.select<unknown[]>('SELECT * FROM credit_payments ORDER BY local_id');

  it('ida y vuelta (comprimido y JSON): los abonos vuelven idénticos, con sus ids y local_id', async () => {
    const { db, sql, sellCredit } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    await db.registerCreditPayment({ creditId: id, amount: 1_000_000, note: 'a' }, worker.id);
    await db.registerCreditPayment({ creditId: id, amount: 2_000_000 }, worker.id);

    const packed = memoryDb();
    const target = await openMobileDb(packed);
    await restore(target, await compress(db));
    expect(await rows(packed)).toEqual(await rows(sql));
    expect(await rows(packed)).toHaveLength(2);
    expect((await creditOf(target, id)).balance).toBe(TOTAL - 3_000_000);

    const json = memoryDb();
    await restore(await openMobileDb(json), new Blob([JSON.stringify(await db.exportBackup(new Date(), worker.id))]));
    expect(await rows(json)).toEqual(await rows(sql));
  });

  it('un respaldo de V7 (sin credit_payments) se restaura en V8 con la tabla vacía', async () => {
    const { db, sellCredit } = await setup();
    await sellCredit('k1');
    const file = await compress(db, ([table]) => table !== 'credit_payments', 7);
    const packed = memoryDb();
    const target = await openMobileDb(packed);
    expect(await restore(target, file)).toMatchObject({ sales: 1 });
    expect(await rows(packed)).toEqual([]);
    expect(await version(packed)).toBe(15);
    expect(await target.listCredits()).toHaveLength(1);

    const legacy = JSON.parse(JSON.stringify(await db.exportBackup(new Date(), worker.id)));
    delete legacy.credit_payments;
    legacy.schema_version = 7;
    const json = memoryDb();
    expect(await restore(await openMobileDb(json), new Blob([JSON.stringify(legacy)]))).toMatchObject({ sales: 1 });
    expect(await rows(json)).toEqual([]);
  });

  it('un respaldo con un abono dañado se rechaza sin tocar la base', async () => {
    const { db, sellCredit } = await setup();
    const id = (await sellCredit('k1')).credit!.id;
    await db.registerCreditPayment({ creditId: id, amount: 1 }, worker.id);
    const bad = JSON.parse(JSON.stringify(await db.exportBackup(new Date(), worker.id)));
    delete bad.credit_payments[0].id;
    const fresh = await openMobileDb(memoryDb());
    await expect(restore(fresh, new Blob([JSON.stringify(bad)]))).rejects.toThrow('dañado');
    expect(await fresh.listSales()).toHaveLength(0);
  });
});

describe('tienda creada en el celular que vuelve del PC con su número', () => {
  it('su fiado anterior aparece bajo el número del PC', async () => {
    const { db, sellCredit } = await setup();
    await sellCredit('k1');
    const original = { ...MOCK_STORES[0], id: 'store-abc', name: 'La Ñapa', municipality: 'Cali' };
    await db.saveStore(original, worker.id);
    const [product] = await db.listProducts();
    await db.createSale({
      idempotency_key: 'k2', items: [{ variant_id: product.id, quantity: 1 }], created_by: worker.name,
      payments: [], paid_amount: 0, credit: { amount: 300_000, due_date: null },
    }, original.id);
    await db.saveStore({ ...original, id: '123' }, worker.id);
    const row = (await db.listCredits()).find(credit => credit.amount === 300_000)!;
    expect(row.storeId).toBe('123');
    expect((await db.listSalesForReturn('123')).length).toBe(1);
  });
});

describe('editar una venta fiada con abonos', () => {
  it('no deja el fiado por debajo de lo ya abonado', async () => {
    const { db, sellCredit } = await setup();
    const sale = await sellCredit('k1');
    await db.registerCreditPayment({ creditId: sale.credit!.id, amount: 5_000_000 }, worker.id);
    const [product] = await db.listProducts();
    await expect(db.editSale(sale.id, { items: [{ variant_id: product.id, quantity: 1 }], reason: 'error' }, worker.id))
      .rejects.toThrow(/abonos/);
  });
});

describe('tienda creada en el celular que vuelve del PC', () => {
  it('«repetir último pedido» encuentra lo vendido con el id viejo', async () => {
    const { db } = await setup();
    const store = { name: 'La Ñapa', municipality: 'Soacha', address: 'Cra 1', coordinates: [4.5, -74.2] as [number, number] };
    await db.saveStore({ ...store, id: 'store-abc' }, worker.id);
    await db.saveStore({ ...store, id: '12' }, worker.id);
    const [product] = await db.listProducts();
    const sale = await db.createSale({
      idempotency_key: 'antes', items: [{ variant_id: product.id, quantity: 1 }], created_by: worker.name,
      payments: [{ method: 'cash', amount: 300000 }],
    }, 'store-abc');
    const ids = await db.storeIdsOf('12');
    expect(ids).toEqual(['12', 'store-abc']);
    const pager = async () => ({ data: await db.listSales(), total_pages: 1 });
    expect(await findLastSaleIdOfStore(pager, ids)).toBe(sale.id);
    expect(await findLastSaleIdOfStore(pager, '12')).toBeNull();
  });
});

describe('cobrar al entregar', () => {
  it('viaja marcado, lo cobrado entra como un solo abono y corregirlo no lo suma dos veces', async () => {
    const { db } = await setup();
    const [product] = await db.listProducts();
    const sale = await db.createSale({
      idempotency_key: 'entrega', items: [{ variant_id: product.id, quantity: 10 }], created_by: worker.name, payments: [],
      payment_mode: 'credit', paid_amount: 0, credit: { amount: 3_000_000, due_date: null, on_delivery: true },
    }, store);
    const creditId = sale.credit!.id;
    const result = {
      id: '6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11', workerId: worker.id, saleId: '7', creditId, entryDay: '2027-01-04',
      status: 'delivered' as const, at: new Date().toISOString(), collected: 1_000_000, sentExportId: null,
      partial: true as const, items: [{ lineId: '1', delivered: 5 }],
    };
    await db.saveDeliveryResult(result);
    await db.saveDeliveryResult({ ...result, collected: 2_000_000 });
    expect(await creditOf(db, creditId)).toMatchObject({ paid: 2_000_000, balance: 1_000_000 });
    await expect(db.saveDeliveryResult({ ...result, collected: 4_000_000 })).rejects.toThrow('falta por pagar');
    // La cifra mal escrita no borra lo que ya estaba abonado.
    expect(await creditOf(db, creditId)).toMatchObject({ paid: 2_000_000, balance: 1_000_000 });
    await db.saveDeliveryResult({ ...result, status: 'not_delivered', collected: undefined });
    expect(await creditOf(db, creditId)).toMatchObject({ paid: 0, balance: 3_000_000 });
    await db.saveDeliveryResult(result);

    const days = await db.closeWorkday(worker, [], MOCK_STORES);
    // Ya enviado: marcar de nuevo con lo mismo no abona otra vez.
    await db.saveDeliveryResult({ ...result, id: '6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a22' });
    expect(await creditOf(db, creditId)).toMatchObject({ paid: 1_000_000 });
    const day = days.find(item => item.sales.length > 0)!;
    // La factura que el PC manda en la entrega lleva a la venta de este celular («Agregar a esta factura»).
    expect(await db.saleByInvoice(day.sales[0].invoice)).toEqual({ id: sale.id, total: 3_000_000 });
    expect(await db.saleByInvoice(`V999-20270101-${sale.id}`)).toBeNull();
    expect(day.creditSales).toEqual([expect.objectContaining({ id: creditId, onDelivery: true })]);
    expect(day.creditPayments).toEqual([expect.objectContaining({ creditId, amount: 1_000_000 })]);
    expect(validateWorkday(JSON.parse(JSON.stringify(day)))).toBeTruthy();

    // El resto de la parcial se entrega otro día: lo cobrado en esa visita se abona completo.
    const rest = { ...result, partial: undefined, items: undefined, id: '6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a33', entryDay: '2027-01-11' };
    await db.saveDeliveryResult(rest);
    expect(await creditOf(db, creditId)).toMatchObject({ paid: 2_000_000, balance: 1_000_000 });
    // Una entrega completa vuelta a marcar otro día (la oficina la rechazó) no abona dos veces.
    await db.saveDeliveryResult({ ...rest, id: '6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a44', entryDay: '2027-01-12' });
    expect(await creditOf(db, creditId)).toMatchObject({ paid: 2_000_000, balance: 1_000_000 });
  });
});
