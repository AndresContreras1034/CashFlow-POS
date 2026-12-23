// Corre contra un SQLite real: el que trae Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import type { WorkdayExport } from '../types/workforce';
import { validateWorkday } from '../utils/workday';
import { buildMobileWorkdays } from '../utils/mobileWorkday';
import type { Agenda } from '../utils/agenda';
import { toExportDelivery, type DeliveryResultRecord } from '../utils/deliveryResults';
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

const worker = { id: 'w1', name: 'Luis Pérez', role: 'Entregador' };
const inventory = {
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-09', applied_shift_ids: [],
  products: [{ barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 10, price: 420000 }],
};
const UUID_A = '3f0d6a1e-5b7c-4c1e-9a52-0d9b1c2e7a10';
const UUID_B = '8a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const agenda = (updatedAt: string, extra: Partial<Agenda> = {}): Agenda => ({
  version: 1, workerId: 'w1', role: 'deliverer', updatedAt,
  weeks: { '1': [{ id: 'e1', kind: 'delivery', saleId: 'sale-1', storeName: 'La Esquina', amountDue: 500000, position: 1 }], '2': [], '3': [], '4': [], '5': [], '6': [], '7': [] },
  ...extra,
});
const result = (id: string, patch: Partial<DeliveryResultRecord> = {}): DeliveryResultRecord => ({
  id, workerId: 'w1', saleId: 'sale-1', entryDay: '2026-12-21', status: 'delivered', at: '2026-12-21T15:30:00.000Z',
  collected: 500000, sentExportId: null, ...patch,
});

describe('migración 5: agenda y entregas', () => {
  it('desde la versión anterior (4) con datos: agrega las tablas y no toca nada', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 4));
    await sql.execute("INSERT INTO products (barcode, name, price) VALUES ('1', 'Dulce', 100)");
    await sql.execute("INSERT INTO meta (key, value) VALUES ('worker_id', 'w1')");
    await sql.execute(
      "INSERT INTO return_reports (id, worker_id, created_at, report_date, store_name, reason, items) VALUES ('r1', 'w1', '2026-12-21T10:00:00Z', '2026-12-21', 'Tienda', 'damaged', '[]')",
    );
    const before = {
      products: await sql.select('SELECT * FROM products'), meta: await sql.select('SELECT * FROM meta'),
      returns: await sql.select('SELECT * FROM return_reports'),
    };
    expect(MIGRATIONS.length).toBeGreaterThanOrEqual(5);
    expect(await migrate(sql, MIGRATIONS.slice(0, 5))).toBe(5);
    const [{ user_version: version }] = await sql.select<{ user_version: number }[]>('PRAGMA user_version');
    expect(version).toBe(5);
    expect(await sql.select('SELECT * FROM products')).toEqual(before.products);
    expect(await sql.select('SELECT * FROM meta')).toEqual(before.meta);
    expect(await sql.select('SELECT * FROM return_reports')).toEqual(before.returns);
    for (const table of ['agenda', 'agenda_task_done', 'delivery_results']) expect(await sql.select(`SELECT * FROM ${table}`)).toEqual([]);
    expect(await migrate(sql, MIGRATIONS.slice(0, 5))).toBe(5);
  });
});

describe('agenda en la base', () => {
  let db: Awaited<ReturnType<typeof openMobileDb>>;
  beforeEach(async () => { db = await openMobileDb(memoryDb()); await db.applyInventory(inventory); });

  it('sin agenda publicada no hay nada (un PC viejo no rompe al celular)', async () => {
    expect(await db.getAgenda('w1')).toBeNull();
  });

  it('guarda la agenda, conserva el primer día y no la pisa una más vieja', async () => {
    expect(await db.saveAgenda(agenda('2026-12-21T10:00:00-05:00'), '2026-12-21')).toBe(true);
    // misma versión: sin cambio
    expect(await db.saveAgenda(agenda('2026-12-21T10:00:00-05:00'), '2026-12-22')).toBe(false);
    // Drive muestra tarde una versión vieja: se ignora
    expect(await db.saveAgenda(agenda('2026-12-20T10:00:00-05:00', { role: 'seller' }), '2026-12-22')).toBe(false);
    expect((await db.getAgenda('w1'))?.agenda.role).toBe('deliverer');
    // una más nueva sí, y firstDay se queda
    expect(await db.saveAgenda(agenda('2026-12-23T10:00:00-05:00', { role: 'seller' }), '2026-12-23')).toBe(true);
    const stored = await db.getAgenda('w1');
    expect(stored?.agenda.role).toBe('seller');
    expect(stored?.firstDay).toBe('2026-12-21');
  });

  it('marca pendientes de texto como hechos por día, solo local', async () => {
    await db.setTaskDone('t1', '2026-12-21', true);
    await db.setTaskDone('t1', '2026-12-21', true);
    expect(await db.listTaskDone('2026-12-21', '2026-12-27')).toEqual([{ entry_id: 't1', day: '2026-12-21' }]);
    expect(await db.listTaskDone('2026-12-22', '2026-12-27')).toEqual([]);
    await db.setTaskDone('t1', '2026-12-21', false);
    expect(await db.listTaskDone('2026-12-21', '2026-12-27')).toEqual([]);
  });
});

describe('resultados de entrega en la base', () => {
  let db: Awaited<ReturnType<typeof openMobileDb>>;
  beforeEach(async () => { db = await openMobileDb(memoryDb()); await db.applyInventory(inventory); });

  it('guarda y edita mientras no se haya enviado', async () => {
    await db.saveDeliveryResult(result(UUID_A));
    await db.saveDeliveryResult(result(UUID_A, { status: 'not_delivered', reason: 'closed', collected: undefined, note: 'Persiana abajo' }));
    const [saved] = await db.listDeliveryResults('w1');
    expect(saved).toMatchObject({ id: UUID_A, status: 'not_delivered', reason: 'closed', note: 'Persiana abajo', sentExportId: null });
    expect(saved.collected).toBeUndefined();
  });

  it('no mueve inventario ni crea ventas', async () => {
    const before = (await db.listProducts())[0].stock;
    await db.saveDeliveryResult(result(UUID_A));
    await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    expect((await db.listProducts())[0].stock).toBe(before);
    expect(await db.listSales()).toHaveLength(0);
  });

  it('viaja una sola vez en la jornada, y desde entonces no se edita (idempotente por id)', async () => {
    await db.saveDeliveryResult(result(UUID_A));
    await db.saveDeliveryResult(result(UUID_B, { saleId: 'sale-2', at: '2026-12-20T16:00:00.000Z', entryDay: '2026-12-20' }));
    const days = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    expect(days).toHaveLength(2);
    expect(days.flatMap(day => day.deliveryResults ?? []).map(item => item.id).sort()).toEqual([UUID_A, UUID_B].sort());
    expect((await db.listDeliveryResults('w1'))[0].sentExportId).toMatch(/^exp-shift-w1-/);
    await expect(db.saveDeliveryResult(result(UUID_A, { status: 'not_delivered', reason: 'absent' }))).rejects.toThrow(/ya se envió/);
    expect(await db.pendingDeliveryResults()).toEqual([]);
    await expect(db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:05:00Z'))).rejects.toThrow(/No hay ventas/);
    // el reenvío de la misma jornada conserva los mismos resultados
    const again = await db.getExport(days[0].export_id);
    expect(again.deliveryResults).toEqual(days[0].deliveryResults);
  });

  it('la jornada con resultados pasa el validador del PC y guarda el campo tal cual', async () => {
    await db.saveDeliveryResult(result(UUID_A));
    const [day] = await db.closeWorkday(worker, [], MOCK_STORES, new Date('2026-12-21T20:00:00Z'));
    const validated = validateWorkday(JSON.parse(JSON.stringify(day)));
    expect(validated.errors).toEqual([]);
    expect(validated.workday?.deliveryResults).toEqual(day.deliveryResults);
    expect(day.deliveryResults).toEqual([{ id: UUID_A, saleId: 'sale-1', status: 'delivered', at: '2026-12-21T15:30:00.000Z', collected: 500000 }]);
    expect(day.sales).toEqual([]);
    expect(day.visits).toEqual([]);
    expect(day.schema_version).toBe(1);
  });
});

describe('jornada con y sin resultados de entrega', () => {
  const now = new Date('2026-12-21T20:00:00Z');
  const base = { worker, sales: [], reports: [], stores: MOCK_STORES, now };

  it('sin resultados la jornada no cambia: la clave ni existe', () => {
    const [day] = buildMobileWorkdays({
      ...base, reports: [{
        worker_id: 'w1', store_id: MOCK_STORES[0].id, report_date: '2026-12-21', outcome: 'closed', no_sale_reason: null,
        sales_total: null, notes: '', submitted_at: '2026-12-21T15:00:00.000Z',
      }],
    });
    expect('deliveryResults' in day).toBe(false);
    expect(JSON.stringify(day)).not.toContain('deliveryResults');
  });

  it('el formato exportado omite claves vacías y campos internos', () => {
    expect(toExportDelivery(result(UUID_A, { status: 'not_delivered', reason: 'absent', collected: 100, note: '  ' }))).toEqual({
      id: UUID_A, saleId: 'sale-1', status: 'not_delivered', reason: 'absent', at: '2026-12-21T15:30:00.000Z',
    });
    expect(toExportDelivery(result(UUID_A, { collected: 0 }))).not.toHaveProperty('collected');
  });

  it('un resultado a las 23:30 del domingo (Bogotá) va a la jornada de ese domingo', () => {
    const late = result(UUID_B, { at: '2026-12-28T04:30:00.000Z' }); // dom 27 23:30 Bogotá
    const [day] = buildMobileWorkdays({ ...base, deliveryResults: [late] });
    expect(day.shift.id).toContain('20261227');
    const early = result(UUID_B, { at: '2026-12-28T05:30:00.000Z' }); // lun 28 00:30
    expect(buildMobileWorkdays({ ...base, deliveryResults: [early] })[0].shift.id).toContain('20261228');
  });

  it('la firma Ed25519 cubre el campo: cambiarlo o quitarlo la invalida', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const [day] = buildMobileWorkdays({ ...base, deliveryResults: [result(UUID_A)] });
    const payload = JSON.stringify(day);
    const signature = sign(null, new TextEncoder().encode(payload), privateKey);
    expect(verify(null, new TextEncoder().encode(payload), publicKey, signature)).toBe(true);
    const tampered = JSON.stringify({ ...day, deliveryResults: [{ ...day.deliveryResults![0], collected: 1 }] });
    expect(verify(null, new TextEncoder().encode(tampered), publicKey, signature)).toBe(false);
    const stripped = JSON.stringify({ ...day, deliveryResults: undefined });
    expect(verify(null, new TextEncoder().encode(stripped), publicKey, signature)).toBe(false);
    expect((JSON.parse(payload) as WorkdayExport).deliveryResults?.[0].id).toBe(UUID_A);
  });
});
