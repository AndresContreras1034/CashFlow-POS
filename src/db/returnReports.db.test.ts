// Corre contra un SQLite real: el que trae Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import type { WorkdayExport } from '../types/workforce';
import { validateWorkday } from '../utils/workday';
import { buildMobileWorkdays } from '../utils/mobileWorkday';
import type { ReturnReportRecord } from '../utils/returnReports';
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

const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-09', applied_shift_ids: [],
  products: [{ barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 10, price: 420000 }],
};
const record = (id: string, patch: Partial<ReturnReportRecord> = {}): ReturnReportRecord => ({
  id, workerId: 'w1', createdAt: '2026-12-21T15:30:00.000Z', reportDate: '2026-12-21', storeId: MOCK_STORES[0].id,
  storeName: MOCK_STORES[0].name, reason: 'damaged', note: 'Caja mojada',
  items: [{ productId: '7700000000043', name: 'Gomitas Trululu 80 g', quantity: 3 }], sentExportId: null, ...patch,
});
const UUID_A = '3f0d6a1e-5b7c-4c1e-9a52-0d9b1c2e7a10';
const UUID_B = '8a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

describe('migración 4: informes de devolución', () => {
  it('desde la versión actual (3) con datos: agrega la tabla y no toca nada', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 3));
    await sql.execute("INSERT INTO products (barcode, name, price) VALUES ('1', 'Dulce', 100)");
    await sql.execute("INSERT INTO meta (key, value) VALUES ('worker_id', 'w1')");
    const before = {
      products: await sql.select('SELECT * FROM products'), meta: await sql.select('SELECT * FROM meta'),
    };
    expect(MIGRATIONS.length).toBeGreaterThanOrEqual(4);
    expect(await migrate(sql)).toBe(MIGRATIONS.length);
    const [{ user_version: version }] = await sql.select<{ user_version: number }[]>('PRAGMA user_version');
    expect(version).toBe(MIGRATIONS.length);
    expect(await sql.select('SELECT * FROM products')).toEqual(before.products);
    expect(await sql.select('SELECT * FROM meta')).toEqual(before.meta);
    expect(await sql.select('SELECT * FROM return_reports')).toEqual([]);
    // Repetirla no hace nada.
    expect(await migrate(sql)).toBe(MIGRATIONS.length);
  });
});

describe('informes de devolución en la base', () => {
  let sql: SqlDb;
  let db: Awaited<ReturnType<typeof openMobileDb>>;
  beforeEach(async () => {
    sql = memoryDb();
    db = await openMobileDb(sql);
    await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
    await db.applyInventory(inventory);
  });

  it('guarda, edita y elimina mientras no se haya enviado', async () => {
    await db.saveReturnReport(record(UUID_A));
    await db.saveReturnReport(record(UUID_A, { reason: 'expired', note: undefined, items: [{ name: 'Otro', quantity: 5 }] }));
    const [saved] = await db.listReturnReports('w1');
    expect(saved).toMatchObject({ id: UUID_A, reason: 'expired', items: [{ name: 'Otro', quantity: 5 }], sentExportId: null });
    expect(saved.note).toBeUndefined();
    await db.deleteReturnReport(UUID_A);
    expect(await db.listReturnReports('w1')).toEqual([]);
  });

  it('no descuenta ni repone inventario', async () => {
    const before = (await db.listProducts())[0].stock;
    await db.saveReturnReport(record(UUID_A));
    await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    expect((await db.listProducts())[0].stock).toBe(before);
  });

  it('un informe enviado ya no se edita ni se elimina', async () => {
    await db.saveReturnReport(record(UUID_A));
    await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    expect((await db.listReturnReports('w1'))[0].sentExportId).toMatch(/^exp-shift-w1-20261221-/);
    await expect(db.saveReturnReport(record(UUID_A, { reason: 'other' }))).rejects.toThrow(/ya se envió/);
    await expect(db.deleteReturnReport(UUID_A)).rejects.toThrow(/ya se envió/);
    expect((await db.listReturnReports('w1'))[0].reason).toBe('damaged');
  });

  it('viaja dentro de la jornada, una sola vez, aunque no haya ventas ese día', async () => {
    await db.saveReturnReport(record(UUID_A));
    await db.saveReturnReport(record(UUID_B, { reportDate: '2026-12-20', createdAt: '2026-12-21T16:00:00.000Z' }));
    const days = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    expect(days.map(day => day.shift.id.slice(0, 20))).toHaveLength(2);
    const sent = days.flatMap(day => day.returnReports ?? []).map(report => report.id).sort();
    expect(sent).toEqual([UUID_A, UUID_B].sort());
    // Una segunda vez no repite nada: no queda pendiente.
    await expect(db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:05:00Z'))).rejects.toThrow(/No hay ventas/);
    expect(await db.pendingReturnReports()).toEqual([]);
  });

  it('la jornada exportada la acepta el validador del PC y guarda el campo tal cual', async () => {
    await db.saveReturnReport(record(UUID_A));
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    const result = validateWorkday(JSON.parse(JSON.stringify(day)));
    expect(result.errors).toEqual([]);
    expect(result.workday?.returnReports).toEqual(day.returnReports);
    expect(day.returnReports).toEqual([{
      id: UUID_A, createdAt: '2026-12-21T15:30:00.000Z', reportDate: '2026-12-21', storeId: `TDA:${MOCK_STORES[0].id}`,
      storeName: MOCK_STORES[0].name, reason: 'damaged', note: 'Caja mojada',
      items: [{ productId: '7700000000043', name: 'Gomitas Trululu 80 g', quantity: 3 }],
    }]);
    expect(day.schema_version).toBe(1);
  });

  it('el reenvío de una jornada ya cerrada conserva los mismos informes (idempotencia por id)', async () => {
    await db.saveReturnReport(record(UUID_A));
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    const again = await db.getExport(day.export_id);
    expect(again.returnReports).toEqual(day.returnReports);
    expect(again.export_id).toBe(day.export_id);
  });
});

describe('jornada con y sin informes', () => {
  const now = new Date('2026-12-21T20:00:00Z');
  const base = { worker, sales: [], reports: [], stores: MOCK_STORES, now };
  const withReport = record(UUID_A);

  it('sin informes la jornada no cambia: ni siquiera existe la clave', () => {
    const [day] = buildMobileWorkdays({ ...base, reports: [{
      worker_id: 'w1', store_id: MOCK_STORES[0].id, report_date: '2026-12-21', outcome: 'closed', no_sale_reason: null,
      sales_total: null, notes: '', submitted_at: '2026-12-21T15:00:00.000Z',
    }] });
    expect('returnReports' in day).toBe(false);
    expect(JSON.stringify(day)).not.toContain('returnReports');
  });

  it('con informes los lleva la jornada de su fecha, sin visitas ni ventas inventadas', () => {
    const [day] = buildMobileWorkdays({ ...base, returnReports: [withReport] });
    expect(day.returnReports).toHaveLength(1);
    expect(day.visits).toEqual([]);
    expect(day.sales).toEqual([]);
    expect(day.summary).toEqual({ visits_count: 0, sales_count: 0, sales_total: 0 });
    expect(Date.parse(day.shift.closed_at)).toBeGreaterThan(Date.parse(day.shift.opened_at));
  });

  it('una fecha al cruzar de año queda en su día de Bogotá', () => {
    const late = record(UUID_B, { reportDate: '2026-12-31', createdAt: '2027-01-01T04:30:00.000Z' }); // 23:30 del 31 en Bogotá
    const [day] = buildMobileWorkdays({ ...base, returnReports: [late] });
    expect(day.shift.opened_at.slice(0, 10)).toBe('2026-12-31');
    expect(day.shift.id).toContain('20261231');
  });

  it('la firma Ed25519 cubre el campo nuevo: cambiarlo la invalida', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const [day] = buildMobileWorkdays({ ...base, returnReports: [withReport] });
    // Igual que el celular: se firma el texto exacto de JSON.stringify(jornada).
    const payload = JSON.stringify(day);
    const signature = sign(null, new TextEncoder().encode(payload), privateKey);
    expect(verify(null, new TextEncoder().encode(payload), publicKey, signature)).toBe(true);
    const tampered = JSON.stringify({ ...day, returnReports: [{ ...day.returnReports![0], items: [{ name: 'X', quantity: 99 }] }] });
    expect(verify(null, new TextEncoder().encode(tampered), publicKey, signature)).toBe(false);
    const stripped = JSON.stringify({ ...day, returnReports: undefined });
    expect(verify(null, new TextEncoder().encode(stripped), publicKey, signature)).toBe(false);
    expect((JSON.parse(payload) as WorkdayExport).returnReports?.[0].id).toBe(UUID_A);
  });
});

describe('huso horario', () => {
  it('las ventas de las 23:30 del domingo (Bogotá) cuentan en ese domingo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const db = await openMobileDb(memoryDb());
      await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
      await db.applyInventory(inventory);
      vi.setSystemTime(new Date('2026-12-28T04:30:00Z')); // domingo 27, 23:30 en Bogotá
      const [product] = await db.listProducts();
      await db.createSale({ items: [{ variant_id: product.id, quantity: 1 }], payments: [{ method: 'cash', amount: product.price }], created_by: 'x' }, MOCK_STORES[0].id);
      const rows = await db.salesByDayStore('2026-12-21', '2026-12-27');
      expect(rows).toEqual([{ day: '2026-12-27', storeId: MOCK_STORES[0].id, sales: 1, total: product.price, unsent: 1 }]);
      expect(await db.salesByDayStore('2026-12-28', '2027-01-03')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('M3: devolución atribuida (SQLite real)', () => {
  async function setup() {
    const db = await openMobileDb(memoryDb());
    await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
    await db.applyInventory(inventory);
    const [product] = await db.listProducts();
    const sale = await db.createSale({
      idempotency_key: 'k1', items: [{ variant_id: product.id, quantity: 5 }], created_by: worker.name, payments: [],
      payment_mode: 'credit', paid_amount: 0, credit: { amount: 2_100_000 },
    }, MOCK_STORES[0].id);
    return { db, sale };
  }

  it('lista las ventas de la tienda con sus líneas (por código de barras)', async () => {
    const { db, sale } = await setup();
    const options = await db.listSalesForReturn(MOCK_STORES[0].id);
    expect(options).toEqual([expect.objectContaining({
      saleLocalId: sale.id, total: sale.total,
      lines: [{ productId: '7700000000043', name: 'Gomitas Trululu 80 g', quantity: 5, unitPrice: 420000, netValue: sale.total }],
    })]);
    expect(await db.listSalesForReturn('otra-tienda')).toEqual([]);
  });

  it('guarda la venta de origen y el tipo, y los muestra por venta', async () => {
    const { db, sale } = await setup();
    await db.saveReturnReport(record('r1', { reason: 'regret', kind: 'regret', saleLocalId: sale.id, saleTotal: sale.total }));
    await db.saveReturnReport(record('r2')); // sin venta
    const [found] = await db.listReturnsForSales([sale.id, 9999]);
    expect(found).toMatchObject({ id: 'r1', kind: 'regret', saleLocalId: sale.id });
    expect(await db.listReturnsForSales([])).toEqual([]);
    const page = await db.listSalesPage({ withReturn: true, page: 1, pageSize: 20 });
    expect(page.sales.map(item => item.id)).toEqual([sale.id]);
    expect((await db.listSalesPage({ page: 1, pageSize: 20 })).total).toBe(1);
  });

  it('aplica cada estado de validación, es idempotente y no pisa una decisión más nueva', async () => {
    const { db } = await setup();
    for (const id of ['a', 'b', 'c', 'd']) await db.saveReturnReport(record(id));
    const at = '2026-12-22T21:30:00Z';
    expect(await db.applyReturnValidations([
      { reportId: 'a', status: 'accepted', acceptedQty: 3, at, link: 'linked' },
      { reportId: 'b', status: 'rejected', acceptedQty: 0, note: 'No procede', at },
      { reportId: 'c', status: 'adjusted', acceptedQty: 1, at },
      { reportId: 'zzz', status: 'accepted', acceptedQty: 1, at }, // informe que este celular no tiene
    ])).toBe(3);
    const byId = Object.fromEntries((await db.listReturnReports('w1')).map(item => [item.id, item]));
    expect(byId.a).toMatchObject({ validationStatus: 'accepted', acceptedQty: 3, link: 'linked', validatedAt: at });
    expect(byId.b).toMatchObject({ validationStatus: 'rejected', validationNote: 'No procede' });
    expect(byId.c.validationStatus).toBe('adjusted');
    expect(byId.d.validationStatus).toBeUndefined();
    // La misma decisión otra vez no cambia nada; una más vieja tampoco.
    expect(await db.applyReturnValidations([{ reportId: 'a', status: 'accepted', acceptedQty: 3, at, link: 'linked' }])).toBe(0);
    expect(await db.applyReturnValidations([{ reportId: 'a', status: 'rejected', acceptedQty: 0, at: '2026-12-20T00:00:00Z' }])).toBe(0);
    expect((await db.listReturnReports('w1')).find(item => item.id === 'a')!.validationStatus).toBe('accepted');
  });

  it('un informe viejo sin los campos nuevos se lee y se exporta como antes', async () => {
    const { db } = await setup();
    await db.saveReturnReport(record('old'));
    const [old] = await db.listReturnReports('w1');
    expect(old.saleLocalId).toBeUndefined();
    expect(old.validationStatus).toBeUndefined();
    expect(old.kind).toBeUndefined();
  });
});
