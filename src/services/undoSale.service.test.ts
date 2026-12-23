// Corre contra un SQLite real (el de Node) a través del servicio del celular.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { validateWorkday } from '../utils/workday';
import { UNDO_REASON, UNDO_WINDOW_MS } from '../utils/undoSale';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { openMobileDb, type SqlDb } from '../db/mobileDb';

const shared = vi.hoisted(() => ({ sql: null as unknown }));
vi.mock('@tauri-apps/plugin-sql', () => ({ default: { load: async () => shared.sql } }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));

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
type Db = Awaited<ReturnType<typeof openMobileDb>>;
type Service = typeof import('./mobileApp.service');
let db: Db;
let service: Service;
let variant: number;

beforeEach(async () => {
  vi.resetModules();
  const sql = memoryDb();
  shared.sql = sql;
  db = await openMobileDb(sql);
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [],
    products: [{ barcode: BARCODE, name: 'Gomitas Trululu 80 g', stock: 10, price: PRICE }],
  });
  variant = (await db.listProducts())[0].id;
  service = await import('./mobileApp.service');
});

const stock = async () => (await db.listProducts())[0].stock;
const sell = (quantity: number, key = `k${Math.random()}`) => db.createSale({
  idempotency_key: key, items: [{ variant_id: variant, quantity }],
  payments: [{ method: 'cash', amount: PRICE * quantity }], created_by: worker.name,
}, STORE);

describe('Deshacer venta (servicio del celular, SQLite real)', () => {
  it('deshace una venta reciente: stock inmediato, anulada con el motivo y el dinero queda en cero', async () => {
    const sale = await sell(3);
    expect(await stock()).toBe(7);
    expect((await service.undoSaleVerdict(sale.id)).kind).toBe('can');
    const undone = await service.undoSale(sale.id);
    expect(undone).toMatchObject({ status: 'cancelled', void_reason: UNDO_REASON, voided_by: expect.any(String) });
    expect(await stock()).toBe(10);
    // Historial: lo vendido (completadas) vuelve a 0.
    expect(await service.listSales({})).toMatchObject({ total: 1, total_amount: 0 });
    // La venta anulada viaja como cancelada y la jornada valida con total 0.
    const [workday] = await db.closeWorkday(worker, [], MOCK_STORES);
    expect(workday.sales[0].status).toBe('cancelled');
    expect(workday.summary?.sales_total).toBe(0);
    expect(workday.summary?.sales_count).toBe(0);
    const validation = validateWorkday(JSON.parse(JSON.stringify(workday)));
    expect(validation.errors).toEqual([]);
    expect(validation.workday).not.toBeNull();
  });

  it('idempotente: dos toques a la vez o uno después NO deshacen dos veces ni tocan otra venta', async () => {
    const other = await sell(2);
    const sale = await sell(3);
    expect(await stock()).toBe(5);
    const results = await Promise.allSettled([service.undoSale(sale.id), service.undoSale(sale.id)]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await stock()).toBe(8); // 10 − 2 de la otra; el 3 volvió UNA sola vez
    const again = await service.undoSale(sale.id);
    expect(again.status).toBe('cancelled');
    expect(await stock()).toBe(8);
    expect((await service.undoSaleVerdict(sale.id)).kind).toBe('done');
    expect((await db.getSale(other.id)).status).toBe('completed');
  });

  it('pasados 5 minutos: se rechaza con texto claro y no cambia nada', async () => {
    const sale = await sell(3);
    const later = Date.now() + UNDO_WINDOW_MS + 60_000;
    expect((await service.undoSaleVerdict(sale.id, later)).kind).toBe('late');
    await expect(service.undoSale(sale.id, later)).rejects.toThrow('Pasaron más de 5 minutos');
    expect(await stock()).toBe(7);
    expect((await db.getSale(sale.id)).status).toBe('completed');
  });

  it('venta que ya viajó al PC: no se deshace (va por edición/arrepentimiento)', async () => {
    const sale = await sell(3);
    await db.closeWorkday(worker, [], MOCK_STORES);
    expect((await service.undoSaleVerdict(sale.id)).kind).toBe('sent');
    await expect(service.undoSale(sale.id)).rejects.toThrow('ya viajó al administrador');
    expect(await stock()).toBe(7);
    expect((await db.getSale(sale.id)).status).toBe('completed');
  });

  it('con un arrepentimiento declarado no se deshace; si el PC lo rechazó, sí', async () => {
    const sale = await sell(3);
    await db.saveReturnReport({
      id: 'r1', workerId: 'w1', createdAt: new Date().toISOString(), reportDate: '2026-12-23', storeId: STORE, storeName: 'T',
      reason: 'regret', items: [{ productId: BARCODE, name: 'Gomitas', quantity: 1 }], saleLocalId: sale.id, sentExportId: null,
    });
    expect((await service.undoSaleVerdict(sale.id)).kind).toBe('followups');
    await expect(service.undoSale(sale.id)).rejects.toThrow('devolución o un abono');
    await db.applyReturnValidations([{ reportId: 'r1', status: 'rejected', acceptedQty: 0, at: '2026-12-23T00:00:00Z' }]);
    expect((await service.undoSaleVerdict(sale.id)).kind).toBe('can');
  });

  it('venta fiada con un abono registrado no se deshace', async () => {
    const credit = await db.createSale({
      idempotency_key: 'kf', items: [{ variant_id: variant, quantity: 2 }], created_by: worker.name,
      payments: [], paid_amount: 0, credit: { amount: PRICE * 2, due_date: null },
    }, STORE);
    expect((await service.undoSaleVerdict(credit.id)).kind).toBe('can');
    await db.registerCreditPayment({ creditId: credit.credit!.id, amount: 1000 }, worker.id);
    expect((await service.undoSaleVerdict(credit.id)).kind).toBe('followups');
    await expect(service.undoSale(credit.id)).rejects.toThrow('abono');
    expect(await stock()).toBe(8);
  });

  it('venta fiada sin abonos: se deshace y el fiado desaparece de la lista', async () => {
    const credit = await db.createSale({
      idempotency_key: 'kf', items: [{ variant_id: variant, quantity: 2 }], created_by: worker.name,
      payments: [], paid_amount: 0, credit: { amount: PRICE * 2, due_date: null },
    }, STORE);
    expect(await db.listCredits()).toHaveLength(1);
    await service.undoSale(credit.id);
    expect(await db.listCredits()).toHaveLength(0);
    expect(await stock()).toBe(10);
  });

  it('una venta editada sin enviar también se deshace y el stock queda en el original', async () => {
    const sale = await sell(2);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 4 }], reason: 'error' }, worker.id);
    expect(await stock()).toBe(6);
    await service.undoSale(sale.id);
    expect(await stock()).toBe(10);
  });
});
