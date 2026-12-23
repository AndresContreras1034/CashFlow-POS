// Compatibilidad celular nuevo ↔ PC viejo, contra un SQLite real (el de Node).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import type { SaleDetail } from '../types';
import { ALL_CAPABILITIES, NO_CAPABILITIES } from '../utils/pcCapabilities';
import { reportBadge } from '../utils/returnReports';
import { validateWorkday } from '../utils/workday';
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
const STORE = MOCK_STORES[0].id;
const BARCODE = '7700000000043';
const PRICE = 420000;
const inventory = (stock: number, applied: string[] = []) => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: applied,
  products: [{ barcode: BARCODE, name: 'Gomitas Trululu 80 g', stock, price: PRICE }],
});

type Db = Awaited<ReturnType<typeof openMobileDb>>;
let sql: SqlDb;
let db: Db;
let variant: number;
const NOW = new Date();
let tick = 0;
const close = (timings: Parameters<Db['closeWorkday']>[4] = []) =>
  db.closeWorkday(worker, [], MOCK_STORES, new Date(NOW.getTime() + (tick += 1) * 60_000), timings);
const stockOf = async () => (await db.listProducts()).find(product => product.id === variant)!.stock;
const sell = (quantity: number, extra: Record<string, unknown> = {}): Promise<SaleDetail> => db.createSale({
  idempotency_key: `k${Math.random()}`, items: [{ variant_id: variant, quantity }],
  payments: [{ method: 'cash', amount: PRICE * quantity }], created_by: worker.name, ...extra,
} as never, STORE);
const AT = '2026-12-01T00:00:00Z';
const bogota = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);

beforeEach(async () => {
  tick = 0;
  sql = memoryDb();
  db = await openMobileDb(sql);
  await db.applyInventory(inventory(10));
  variant = (await db.listProducts())[0].id;
});

describe('capacidades guardadas', () => {
  it('sin noticias del PC: todo apagado', async () => {
    expect((await db.getCapabilities()).capabilities).toEqual(NO_CAPABILITIES);
  });
  it('se guardan, siguen a la agenda más reciente y una más vieja no las pisa', async () => {
    expect(await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-10T00:00:00Z')).toBe(true);
    expect(await db.saveCapabilities(NO_CAPABILITIES, '2026-12-09T00:00:00Z')).toBe(false); // más vieja
    expect((await db.getCapabilities()).capabilities).toEqual(ALL_CAPABILITIES);
    expect(await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-10T00:00:00Z')).toBe(false); // idéntica
    expect(await db.saveCapabilities(NO_CAPABILITIES, '2026-12-11T00:00:00Z')).toBe(true); // PC retrocede: se apaga
    expect((await db.getCapabilities()).capabilities).toEqual(NO_CAPABILITIES);
    expect(await db.saveCapabilities(ALL_CAPABILITIES, 'no es fecha')).toBe(false);
  });
  it('un valor guardado dañado equivale a todo apagado', async () => {
    await sql.execute("INSERT INTO meta (key, value) VALUES ('pc_capabilities', '{roto')");
    expect((await db.getCapabilities()).capabilities).toEqual(NO_CAPABILITIES);
  });
});

describe('fiado sin capacidad', () => {
  const credit = { credit: { amount: PRICE }, payments: [], payment_mode: 'credit' };

  it('bloqueado: no se registra una venta fiada', async () => {
    await expect(sell(1, credit)).rejects.toThrow('aún no admite fiado');
    expect(await db.listSales()).toHaveLength(0);
  });
  it('permitido con la capacidad, y SOLO viaja con ella (la venta queda pendiente sin perderse)', async () => {
    await db.saveCapabilities(ALL_CAPABILITIES, AT);
    const fiada = await sell(2, { credit: { amount: PRICE }, payments: [{ method: 'cash', amount: PRICE }], payment_mode: 'mixed' });
    const normal = await sell(1);
    // El PC se desactualiza: la venta fiada se retiene, la normal viaja.
    await db.saveCapabilities(NO_CAPABILITIES, '2026-12-02T00:00:00Z');
    const days = await close();
    expect(days.flatMap(day => day.sales.map(item => item.local_id))).toEqual([normal.id]);
    expect(days.some(day => day.creditSales)).toBe(false);
    expect((await db.pendingWork([])).sales.map(item => item.id)).toEqual([fiada.id]);
    // Su stock sigue descontado mientras espera.
    expect(await stockOf()).toBe(10 - 3);
    await expect(close()).rejects.toThrow('No hay ventas'); // nada nuevo que enviar
    // El PC se actualiza: ahora sí sale, completa y válida.
    await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-03T00:00:00Z');
    const [later] = await close();
    expect(later.creditSales).toHaveLength(1);
    expect(validateWorkday(JSON.parse(JSON.stringify(later))).errors).toEqual([]);
  });
});

describe('edición de ventas ya enviadas sin capacidad', () => {
  it('bloqueada para ventas ya enviadas, con aviso; permitida con capacidad', async () => {
    const sale = await sell(2);
    await close();
    await expect(db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error' }, worker.id, NOW))
      .rejects.toThrow('aún no admite ediciones');
    expect(await db.wasSaleSent(sale.id)).toBe(true);
    expect(await db.listSaleEdits([sale.id])).toEqual([]);
    await db.saveCapabilities({ ...NO_CAPABILITIES, saleEdits: true }, AT);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error' }, worker.id, NOW);
    expect(await db.listSaleEdits([sale.id])).toHaveLength(1);
  });
  it('una venta NO enviada se edita en el sitio sin capacidad y el bloque edit no rompe la validación del PC', async () => {
    const sale = await sell(2);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error' }, worker.id, NOW);
    const [day] = await close();
    expect(day.sales[0].edit).toBeTruthy();
    expect('saleEdits' in day).toBe(false);
    expect(validateWorkday(JSON.parse(JSON.stringify(day))).errors).toEqual([]);
  });
  it('una edición enviada antes de que el PC apagara la capacidad queda retenida, no se pierde', async () => {
    await db.saveCapabilities(ALL_CAPABILITIES, AT);
    const sale = await sell(2);
    const [first] = await close();
    await db.applyInventory(inventory(8, [first.shift.id]));
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error' }, worker.id, NOW);
    await db.saveCapabilities(NO_CAPABILITIES, '2026-12-02T00:00:00Z');
    await expect(close()).rejects.toThrow('No hay ventas');
    expect((await db.pendingSaleEdits()).length).toBe(1);
    expect(await stockOf()).toBe(7); // el Δ sigue restando
  });
});

describe('H-02: edición enviada sin decisión del PC = pendiente', () => {
  it('decision NULL con la jornada «aplicada» sigue restando el Δ; solo `applied` explícito lo deja de restar', async () => {
    await db.saveCapabilities(ALL_CAPABILITIES, AT);
    const sale = await sell(2);
    const [first] = await close();
    await db.applyInventory(inventory(8, [first.shift.id]));
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 4 }], reason: 'error' }, worker.id, NOW); // Δ +2
    const [second] = (await close()).filter(day => day.saleEdits);
    // PC viejo: confirma la jornada pero ignora la edición y nunca responde.
    await db.applyInventory(inventory(8, [first.shift.id, second.shift.id]));
    expect(await stockOf()).toBe(6);
    const [edit] = await db.listSaleEdits([sale.id]);
    expect(edit.decision).toBeUndefined();
    // Cuando el PC sí la aplica y la declara, deja de restar.
    await db.applySaleEditDecisions([{ editId: edit.id, saleLocalId: sale.id, revision: 1, status: 'applied', at: '2026-12-25T12:00:00Z' }]);
    await db.applyInventory(inventory(6, [first.shift.id, second.shift.id]));
    expect(await stockOf()).toBe(6);
  });
});

describe('H-06: visit_id estable entre jornadas del mismo día', () => {
  const arrived = new Date(NOW.getTime() - 3_600_000).toISOString();
  const timing = { storeId: STORE, arrivedAt: arrived, departedAt: null, outcome: 'invoiced' as const, noSaleReason: null, sent: false };

  it('dos cierres del mismo día con la misma visita → mismo visit_id', async () => {
    await sell(1);
    const [a] = await close([timing]);
    await sell(1);
    const [b] = await close([{ ...timing, sent: false }]);
    expect(a.shift.id).not.toBe(b.shift.id);
    expect(a.visits[0].id).toBe(b.visits[0].id);
  });

  it('migración: un envío viejo conserva su id y la base reabierta (migrate idempotente) no lo toca', async () => {
    await sell(1);
    const [old] = await close([timing]);
    // Simula un envío anterior a este cambio: su JSON guardado lleva el id viejo, con la jornada incluida.
    const legacy = `visit-${old.shift.id}-1`;
    const stored = JSON.parse(JSON.stringify([old]));
    stored[0].visits[0].id = legacy;
    stored[0].sales[0].visit_id = legacy;
    await sql.execute('UPDATE exports SET workdays = $1', [JSON.stringify(stored)]);
    const reopened = await openMobileDb(sql);
    const [kept] = await reopened.lastExport();
    expect(kept.visits[0].id).toBe(legacy);
    expect(kept.sales[0].visit_id).toBe(legacy);
    // Lo nuevo sale con el formato estable.
    await reopened.applyInventory(inventory(10));
    await reopened.createSale({
      idempotency_key: 'otra', items: [{ variant_id: variant, quantity: 1 }], payments: [{ method: 'cash', amount: PRICE }], created_by: worker.name,
    } as never, STORE);
    const [fresh] = await reopened.closeWorkday(worker, [], MOCK_STORES, new Date(NOW.getTime() + 10 * 60_000), [timing]);
    expect(fresh.visits[0].id).toMatch(/^visit-[0-9a-f]{16}$/);
  });
});

describe('H-10: informe rechazado por el PC no queda «enviado» para siempre', () => {
  const UUID = '6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11';
  it('al llegar la validación `rejected` pasa de «sent» a «rejected» con el motivo', async () => {
    await db.saveReturnReport({
      id: UUID, workerId: worker.id, createdAt: new Date().toISOString(), reportDate: '2026-12-22', storeId: STORE, storeName: 'T',
      reason: 'damaged', items: [{ name: 'A', quantity: 1 }], sentExportId: null,
    });
    await db.saveCapabilities({ ...NO_CAPABILITIES, regret: true }, AT);
    await sell(1);
    await close();
    let [report] = await db.listReturnReports(worker.id);
    expect(reportBadge(report)).toBe('sent');
    await db.applyReturnValidations([{ reportId: UUID, status: 'rejected', acceptedQty: 0, note: 'El motivo «regret» no es válido', at: '2026-12-23T10:00:00Z' }]);
    [report] = await db.listReturnReports(worker.id);
    expect(reportBadge(report)).toBe('rejected');
    expect(report.validationNote).toContain('no es válido');
  });
  it('un informe regret sin la capacidad no se emite ni queda como enviado', async () => {
    await db.saveReturnReport({
      id: UUID, workerId: worker.id, createdAt: new Date().toISOString(), reportDate: bogota(), storeId: STORE, storeName: 'T',
      reason: 'regret', kind: 'regret', items: [{ name: 'A', quantity: 1 }], sentExportId: null,
    });
    await expect(close()).rejects.toThrow('No hay ventas');
    const [report] = await db.listReturnReports(worker.id);
    expect(report.sentExportId).toBeNull();
    expect(reportBadge(report)).toBe('local');
  });
});
