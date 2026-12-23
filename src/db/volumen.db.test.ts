// Escala del celular (3 años, ≈52.000 ventas) contra un SQLite real (el de Node; NO es el de Android).
//
//  - `describe('equivalencia…')` corre SIEMPRE (pocas ventas): comprueba que la migración 12 (solo índices) no cambia
//    ningún resultado ni pierde ningún dato.
//  - `describe('volumen…')` SOLO corre con `CASHFLOW_VOLUMEN=1` (tarda minutos). Mide ms y plan de cada consulta y escribe
//    un JSON en `CASHFLOW_VOLUMEN_SALIDA` (si se indica). Ejemplo:
//      CASHFLOW_VOLUMEN=1 CASHFLOW_VOLUMEN_SALIDA=…/volumen-antes.json npx vitest run src/db/volumen.db.test.ts
//    `CASHFLOW_VOLUMEN_VENTAS` cambia el número de ventas (52000 por defecto).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { tmpdir } from 'node:os';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { debtByStore } from '../utils/storeDebt';
import { buildCreditRows } from '../utils/credits';
import { bogotaDate } from '../utils/mobileWorkday';
import type { SaleDetail } from '../types';
import { findLastSaleIdOfStore } from '../utils/repeatOrder';
import { buildMyDay } from '../utils/myDay';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { ADVANCE_SALES, MIGRATIONS, OLD_APPLIED_SHIFTS, openMobileDb, type SqlDb } from './mobileDb';
import type { WorkerStoreReport } from '../utils/workerStoreReports';

declare const process: { env: Record<string, string | undefined> };

const RUN_VOLUME = process.env.CASHFLOW_VOLUMEN === '1';
const OUT = process.env.CASHFLOW_VOLUMEN_SALIDA;
const BASE_DB = process.env.CASHFLOW_VOLUMEN_BD;
const TARGET_SALES = Number(process.env.CASHFLOW_VOLUMEN_VENTAS ?? 52_000);

const worker = { id: 'w1', name: 'Vendedor Uno', role: 'Vendedor de ruta' };
const TODAY = '2026-12-23';

// ---------- Base con trazas ----------

interface Trace { sql: string; params: unknown[]; ms: number; rows: number }
interface Handle { sql: SqlDb; raw: { exec(sql: string): void; prepare(sql: string): { all(...a: unknown[]): unknown[] } }; traces: Trace[]; tracing: boolean }

function openHandle(file: string): Handle {
  const raw = new DatabaseSync(file);
  const handle = { raw, traces: [] as Trace[], tracing: false } as Handle;
  const run = (query: string, values: unknown[] = []) => {
    const statement = raw.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    const start = performance.now();
    const rows = values.length > 0 ? statement.all(params) : statement.all();
    if (handle.tracing) handle.traces.push({ sql: query, params: values, ms: performance.now() - start, rows: rows.length });
    return rows;
  };
  handle.sql = { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
  return handle;
}

/** Cierra la base y borra SOLO la carpeta temporal que esta prueba creó. */
function cleanup(handle: Handle, dir: string) {
  try {
    (handle.raw as unknown as { close(): void }).close();
    rmSync(dir, { recursive: true, force: true });
  } catch { /* Carpeta temporal propia: si no se puede borrar ahora, el sistema la limpia. */ }
}

// ---------- Datos de prueba (deterministas) ----------

function rng(seed: number) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
}
const pad = (n: number) => String(n).padStart(2, '0');
function dayMinus(days: number): string {
  const date = new Date(Date.parse(`${TODAY}T12:00:00Z`) - days * 86_400_000);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}
const LINES = [2, 3, 3, 4, 4, 4, 5, 5, 3, 3]; // media 3,6 líneas por venta
const PRODUCT_COUNT = 600;
const STORE_COUNT = 150;
const DORMANT = 3; // tiendas que dejaron de comprar al inicio (peor caso de «Repetir último pedido»)

interface Seeded {
  handle: Handle;
  db: Awaited<ReturnType<typeof openMobileDb>>;
  stores: string[];
  dormantStore: string;
  recentStore: string;
  summary: Record<string, number>;
}

/** Siembra `sales` ventas repartidas en `days` días, con jornadas cerradas día a día (como en el uso real). */
async function seed(handle: Handle, sales: number, days: number, unsentDays: number): Promise<Seeded> {
  const db = await openMobileDb(handle.sql);
  const rand = rng(12345);
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  const products = Array.from({ length: PRODUCT_COUNT }, (_, i) => ({
    barcode: `77000${String(i).padStart(8, '0')}`, name: `Producto ${i} presentación`, stock: 100_000, price: 1000 + (i % 40) * 500,
  }));
  await db.applyInventory({ type: 'inventory_snapshot', schema_version: 1, generated_on: dayMinus(days), applied_shift_ids: [], products });
  const catalog = await db.listProducts();
  const stores = Array.from({ length: STORE_COUNT }, (_, i) => `store-${i}`);
  for (const [i, id] of stores.entries()) {
    await db.saveStore({
      id, name: `Tienda ${i} La Esquina`, address: `Calle ${i} # 1-${i}`, municipality: ['Soacha', 'Bogotá', 'Mosquera'][i % 3],
      coordinates: [4.6 + i / 1000, -74.1],
    }, worker.id);
  }
  const dormant = stores.slice(0, DORMANT);
  const active = stores.slice(DORMANT);
  const perDay = sales / days;
  const insert = handle.raw.prepare('INSERT INTO sales (idempotency_key, data) VALUES (?, ?)');
  const creditSales: { id: number; credit: string; sale: Record<string, unknown>; total: number; day: string }[] = [];
  const allSaleIds: { id: number; day: string; storeId: string; total: number }[] = [];
  let keySeq = 0;
  let produced = 0;
  const carry: WorkerStoreReport[] = [];
  for (let d = days - 1; d >= 0; d -= 1) {
    const day = dayMinus(d);
    const target = Math.round(perDay * (days - d)) - produced;
    const reports: WorkerStoreReport[] = [];
    handle.raw.exec('BEGIN');
    for (let n = 0; n < target; n += 1) {
      const pool = d > days - 120 && rand() < 0.5 ? stores : active; // las «dormidas» solo compran en los primeros ~100 días
      const storeId = (d > days - 100 ? stores : pool)[Math.floor(rand() * (d > days - 100 ? stores.length : pool.length))];
      const count = LINES[Math.floor(rand() * LINES.length)];
      const lineSet = new Set<number>();
      while (lineSet.size < count) lineSet.add(Math.floor(rand() * catalog.length));
      let subtotal = 0;
      const items = [...lineSet].map((index, k) => {
        const quantity = 1 + Math.floor(rand() * 12);
        const product = catalog[index];
        const line = product.price * quantity;
        subtotal += line;
        return { id: k + 1, sale_id: 0, variant_id: product.id, quantity, unit_price: product.price, unit_cost: 0, discount: 0, tax: 0, subtotal: line };
      });
      const minutes = 14 * 60 + Math.floor((n / Math.max(1, target)) * 240); // 09:00–13:00 hora de Colombia en UTC
      const createdAt = `${day}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00.000Z`;
      const isVoid = rand() < 0.015;
      const creditPart = !isVoid && rand() < 0.10 ? Math.round((subtotal * (0.4 + rand() * 0.6)) / 100) * 100 : 0;
      const paid = subtotal - creditPart;
      const method = rand() < 0.8 ? 'cash' : 'transfer';
      const sale: Record<string, unknown> = {
        store_id: storeId, customer_id: null, subtotal, tax: 0, discount: 0, total: subtotal,
        status: isVoid ? 'voided' : 'completed', notes: null, courtesy_reason: null, cash_received: null, change_given: null,
        created_by: worker.name, created_at: createdAt, voided_at: isVoid ? createdAt : null, void_reason: isVoid ? 'error' : null,
        voided_by: isVoid ? worker.name : null,
        items,
        payments: paid > 0 ? [{ id: 1, sale_id: 0, method, amount: paid }] : [],
        item_names: items.map(item => ({ item_id: item.id, product_name: catalog.find(p => p.id === item.variant_id)!.name, sku: null, attributes: {} })),
        ...(creditPart > 0 ? { payment_mode: paid > 0 ? 'mixed' : 'credit', paid_amount: paid } : {}),
      };
      let creditId = '';
      if (creditPart > 0) {
        creditId = `cred-${keySeq}`;
        sale.credit = { id: creditId, amount: creditPart, due_date: dayMinus(d - 15), note: null };
      }
      const row = insert.all(`k-${keySeq += 1}`, JSON.stringify(sale)) as unknown[];
      void row;
      const [{ id }] = handle.raw.prepare('SELECT last_insert_rowid() AS id').all() as { id: number }[];
      allSaleIds.push({ id, day, storeId, total: subtotal });
      if (creditPart > 0) creditSales.push({ id, credit: creditId, sale, total: creditPart, day });
      if (n < 25) {
        reports.push({
          worker_id: worker.id, store_id: storeId, report_date: day, outcome: 'invoiced', no_sale_reason: null,
          sales_total: subtotal, notes: '', submitted_at: createdAt,
        });
      }
    }
    produced += target;
    handle.raw.exec('COMMIT');
    // Visitas sin venta de ese día (≈ 10 por día) para que haya ~35 visitas diarias.
    for (let v = 0; v < 10; v += 1) {
      reports.push({
        worker_id: worker.id, store_id: stores[Math.floor(rand() * stores.length)], report_date: day, outcome: 'no_sale',
        no_sale_reason: 'closed', sales_total: null, notes: '', submitted_at: `${day}T${pad(15 + (v % 3))}:${pad(v)}:30.000Z`,
      });
    }
    const unique = new Map(reports.map(report => [`${report.store_id}`, report]));
    const dayReports = [...unique.values()];
    await db.saveReports(dayReports);
    carry.push(...dayReports);
    // Los últimos 120 días se cierran cada día; antes, cada 4 días (la siembra con cierre diario tardaría más de una hora).
    if (d >= unsentDays && (d < 120 || d % 4 === 0)) {
      await db.closeWorkday(worker, carry, await db.listStores(), new Date(`${day}T23:30:00Z`));
      carry.length = 0;
    }
  }
  // Abonos a fiados: ≈ 65 % de los fiados cobra 1–3 abonos; los de las últimas 3 semanas, sin enviar.
  handle.raw.exec('BEGIN');
  const addPayment = handle.raw.prepare(
    `INSERT INTO credit_payments (id, credit_id, sale_id, worker_id, amount, method, paid_at, note, created_at, sent_export_id)
     VALUES (?, ?, ?, ?, ?, 'cash', ?, NULL, ?, ?)`);
  let paymentSeq = 0;
  let payments = 0;
  for (const credit of creditSales) {
    if (rand() > 0.65) continue;
    const parts = 1 + Math.floor(rand() * 3);
    let remaining = credit.total;
    for (let p = 0; p < parts && remaining > 0; p += 1) {
      const amount = p === parts - 1 && rand() < 0.7 ? remaining : Math.max(100, Math.floor(remaining / 2 / 100) * 100);
      const take = Math.min(amount, remaining);
      remaining -= take;
      const paidAt = `${credit.day}T20:00:00.000Z`;
      addPayment.all(`pay-${paymentSeq += 1}`, (credit.sale.credit as { id: string }).id, credit.id, worker.id, take, paidAt, paidAt,
        credit.day >= dayMinus(unsentDays) ? null : `export-${credit.day}`);
      payments += 1;
    }
  }
  handle.raw.exec('COMMIT');
  // Ediciones de ventas YA enviadas (3 %) y devoluciones / arrepentimientos (1,5 %).
  const sentExport = (handle.raw.prepare('SELECT export_id AS id FROM shifts ORDER BY export_row LIMIT 1').all() as { id: string }[])[0]?.id ?? 'export-x';
  handle.raw.exec('BEGIN');
  const addEdit = handle.raw.prepare(
    `INSERT INTO sale_edits (id, sale_id, worker_id, revision, edited_at, reason, note, previous, current, stock_delta, sent_export_id, decision)
     VALUES (?, ?, ?, 1, ?, 'error', NULL, ?, ?, ?, ?, ?)`);
  const addReturn = handle.raw.prepare(
    `INSERT INTO return_reports (id, worker_id, created_at, report_date, store_id, store_name, reason, note, items, sent_export_id, sale_local_id)
     VALUES (?, ?, ?, ?, ?, 'Tienda', 'damaged', NULL, '[{"productId":"1","name":"x","quantity":1}]', ?, ?)`);
  let edits = 0;
  let returns = 0;
  for (const sale of allSaleIds) {
    const pending = sale.day >= dayMinus(unsentDays);
    if (rand() < 0.03) {
      const snapshot = JSON.stringify({ total: sale.total, items: [] });
      addEdit.all(`edit-${edits += 1}`, sale.id, worker.id, `${sale.day}T23:00:00.000Z`, snapshot, snapshot, '{"1":-1}',
        pending ? null : sentExport, pending ? null : 'applied');
    }
    if (rand() < 0.015) {
      addReturn.all(`ret-${returns += 1}`, worker.id, `${sale.day}T22:00:00.000Z`, sale.day, sale.storeId, pending ? null : sentExport, sale.id);
    }
  }
  handle.raw.exec('COMMIT');
  // El PC confirma las jornadas con su inventario (ventana de 120 días + applied_before).
  const shiftIds = (handle.raw.prepare('SELECT shift_id AS id, opened_on AS day FROM shifts ORDER BY export_row').all() as { id: string; day: string }[]);
  const cutoff = dayMinus(120);
  // Casi todo aplicado; una jornada «parcial» con una venta sin aplicar y dos jornadas sin aplicar (para cubrir todas las ramas).
  const window = shiftIds.filter(shift => shift.day >= cutoff).map(shift => shift.id);
  const partial = window[window.length - 3];
  const partialSale = (handle.raw.prepare('SELECT sale_id AS id FROM sent_sales WHERE shift_id = ? LIMIT 1').all(partial) as { id: number }[])[0];
  await db.applyInventory({
    type: 'inventory_snapshot', schema_version: 1, generated_on: TODAY, applied_before: cutoff,
    applied_shift_ids: window.slice(0, -4), partial_shift_ids: [partial],
    unapplied_sale_ids: partialSale ? [`sale-${partial}-${partialSale.id}`] : [], products,
  });
  const count = (table: string) => (handle.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).all() as { n: number }[])[0].n;
  return {
    handle, db, stores, dormantStore: dormant[0], recentStore: active[0],
    summary: {
      ventas: count('sales'), lineas: allSaleIds.length, fiados: creditSales.length, abonos: payments, ediciones: edits,
      devoluciones: returns, visitas: count('visits'), jornadas: count('shifts'), exportaciones: count('exports'), tiendas: count('customers'),
      productos: count('products'), ventas_sin_enviar: count('sales') - count('sent_sales'),
    },
  };
}

async function describeExisting(handle: Handle): Promise<Seeded> {
  const t0 = performance.now();
  const db = await openMobileDb(handle.sql);
  const migrateMs = Math.round(performance.now() - t0);
  const stores = Array.from({ length: STORE_COUNT }, (_, i) => `store-${i}`);
  const count = (table: string) => (handle.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).all() as { n: number }[])[0].n;
  return {
    handle, db, stores, dormantStore: stores[0], recentStore: stores[DORMANT],
    summary: { ventas: count('sales'), abonos: count('credit_payments'), ediciones: count('sale_edits'), devoluciones: count('return_reports'),
      visitas: count('visits'), jornadas: count('shifts'), exportaciones: count('exports'), tiendas: count('customers'), migrar_abrir_ms: migrateMs },
  };
}

// ---------- Resultados de todas las consultas (para comparar antes/después) ----------

/** Huella de lo que devuelven las consultas de las pantallas. El orden dentro de listas sin ORDER BY se normaliza. */
async function snapshotResults(s: Seeded) {
  const { db } = s;
  const sortKey = (value: unknown) => JSON.stringify(value);
  const sorted = <T,>(rows: T[]) => [...rows].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
  const strip = (page: Awaited<ReturnType<typeof db.listSalesPage>>) => ({ ids: page.sales.map(sale => sale.id), total: page.total, amount: page.totalAmount });
  const ids20 = (await db.listSalesPage({ page: 1, pageSize: 20 })).sales.map(sale => sale.id);
  const report = (await db.listReports(worker.id)).slice(-20);
  const credits = await db.listCredits(new Date(`${TODAY}T15:00:00Z`));
  return {
    pageAll: strip(await db.listSalesPage({ page: 1, pageSize: 20 })),
    pageDeep: strip(await db.listSalesPage({ page: 30, pageSize: 20 })),
    pageCompleted: strip(await db.listSalesPage({ status: 'completed', page: 1, pageSize: 100 })),
    pageVoided: strip(await db.listSalesPage({ status: 'voided', page: 1, pageSize: 20 })),
    pageCreator: strip(await db.listSalesPage({ createdBy: worker.name, page: 2, pageSize: 20 })),
    pageDay: strip(await db.listSalesPage({ dateFrom: dayMinus(0), dateTo: dayMinus(0), page: 1, pageSize: 500 })),
    pageMonth: strip(await db.listSalesPage({ status: 'completed', dateFrom: dayMinus(30), dateTo: dayMinus(0), page: 1, pageSize: 100_000 })),
    pageMethod: strip(await db.listSalesPage({ paymentMethod: 'transfer', page: 1, pageSize: 20 })),
    pageStores: strip(await db.listSalesPage({ storeIds: [s.stores[10], s.stores[11]], page: 1, pageSize: 20 })),
    pageStoreAll: strip(await db.listSalesPage({ storeIds: s.stores, page: 1, pageSize: 20 })),
    pageStoreNone: strip(await db.listSalesPage({ storeIds: [], page: 1, pageSize: 20 })),
    pageStoreCombo: strip(await db.listSalesPage({ storeIds: [s.stores[5]], status: 'completed', createdBy: worker.name, dateFrom: dayMinus(200), page: 1, pageSize: 20 })),
    pageReturn: strip(await db.listSalesPage({ withReturn: true, page: 1, pageSize: 20 })),
    credits,
    // La lista de fiados como se armaba antes (la venta entera): debe dar exactamente las mismas filas.
    creditsOld: buildCreditRows(
      (await s.handle.sql.select<{ id: number; data: string }[]>(
        `SELECT id, data FROM sales WHERE json_extract(data, '$.status') = 'completed' AND json_extract(data, '$.credit.amount') > 0 ORDER BY id DESC`,
      )).map(row => ({ ...(JSON.parse(row.data) as SaleDetail), id: row.id })),
      await db.listCreditPayments(), bogotaDate(new Date(`${TODAY}T15:00:00Z`)),
      new Set((await s.handle.sql.select<{ sale_id: number }[]>('SELECT sale_id FROM sent_sales')).map(row => row.sale_id))),
    debts: [...debtByStore(credits).values()].map(debt => ({ id: debt.storeId, balance: debt.balance, open: debt.openCount })).sort((a, b) => (a.id < b.id ? -1 : 1)),
    returnsFor: (await db.listReturnsForSales(ids20)).map(item => item.id),
    editsFor: (await db.listSaleEdits(ids20)).map(item => item.id),
    forReturn: (await db.listSalesForReturn(s.stores[10], new Date(`${TODAY}T15:00:00Z`), 60)).map(item => item.saleLocalId),
    byDayStore: sorted(await db.salesByDayStore(dayMinus(14), dayMinus(0))),
    pending: (await db.pendingWork([])).sales.map(sale => sale.id),
    pendingEdits: (await db.pendingSaleEdits()).map(edit => edit.id),
    unconfirmed: (await db.unconfirmedExports()).map(workday => workday.shift.id),
    exportsPage: (await db.listExports({ page: 1, pageSize: 20 })).items.map(item => `${item.exportId}:${item.confirmed}`),
    products: (await db.listProducts()).map(product => `${product.id}:${product.stock_milli}`),
    advance: (await db.advanceSales(new Date(`${TODAY}T15:00:00Z`))).map(sale => sale.key),
    advanceRows: (await s.handle.sql.select<{ id: number; shift_id: string | null }[]>(ADVANCE_SALES, [new Date(`${TODAY}T15:00:00Z`).toISOString()]))
      .map(row => `${row.id}:${row.shift_id}`),
    advanceOld: (await s.handle.sql.select<{ id: number; shift_id: string | null }[]>(ADVANCE_SALES_ANTES, [new Date(`${TODAY}T15:00:00Z`).toISOString()]))
      .map(row => `${row.id}:${row.shift_id}`),
    visits: report.map(item => `${item.store_id}:${item.report_date}`),
    visitsRecent: (await db.listReports(worker.id, dayMinus(10))).map(item => `${item.store_id}:${item.report_date}`),
    lastOfStore: await findLastSaleIdOfStore(
      async (page, pageSize) => {
        const result = await db.listSalesPage({ status: 'completed', page, pageSize });
        return { data: result.sales.map(sale => ({ id: sale.id, store_id: sale.store_id })), total_pages: Math.ceil(result.total / pageSize) };
      }, s.stores[40]),
  };
}

/** La consulta de `advanceSales` ANTES de esta mejora (lee todas las ventas): el resultado debe ser idéntico al actual. */
const ADVANCE_SALES_ANTES = `
  WITH latest AS MATERIALIZED (SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1)
  SELECT s.id, m.shift_id, s.data
  FROM sales s LEFT JOIN sent_sales m ON m.sale_id = s.id
  WHERE json_extract(s.data, '$.status') = 'completed' AND (
    m.shift_id IS NULL
    OR julianday(json_extract(s.data, '$.created_at')) >= julianday($1)
    OR m.shift_id NOT IN (
      SELECT a.value FROM latest, json_each(latest.payload, '$.applied_shift_ids') a
      UNION ALL ${OLD_APPLIED_SHIFTS}
      UNION ALL SELECT q.value FROM latest, json_each(latest.payload, '$.partial_shift_ids') q)
    OR 'sale-' || m.shift_id || '-' || s.id IN (
      SELECT u.value FROM latest, json_each(latest.payload, '$.unapplied_sale_ids') u))
  ORDER BY s.id`;

const NEW_INDEXES = ['sales_store', 'sales_credit'];
const hasIndex = (handle: Handle, name: string) =>
  (handle.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?").all(name) as unknown[]).length > 0;

describe('equivalencia de la migración 12 (solo índices)', () => {
  it('con datos: mismos resultados con y sin los índices nuevos, y ningún dato se pierde', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cashflow-eq-'));
    const handle = openHandle(join(dir, 'eq.db'));
    try {
      const s = await seed(handle, 1500, 40, 3);
      const withIndexes = await snapshotResults(s);
      // advanceSales: la consulta nueva devuelve exactamente lo mismo que la anterior (y no está vacía ni es «todo»).
      expect(withIndexes.advanceRows).toEqual(withIndexes.advanceOld);
      expect(withIndexes.credits).toEqual(withIndexes.creditsOld);
      expect(withIndexes.credits.length).toBeGreaterThan(10);
      expect(withIndexes.advanceRows.length).toBeGreaterThan(40);
      expect(withIndexes.advanceRows.length).toBeLessThan(1500);
      const counts = JSON.stringify(s.summary);
      // Sin los índices nuevos (como un celular en la versión 11).
      for (const name of NEW_INDEXES) handle.raw.exec(`DROP INDEX IF EXISTS ${name}`);
      handle.raw.exec('PRAGMA user_version = 11');
      const without = await snapshotResults(s);
      expect(without).toEqual(withIndexes);
      // Se reabre: la migración vuelve a crearlos y todo sigue igual (idempotente, dos veces).
      const reopened = await openMobileDb(handle.sql);
      for (const name of NEW_INDEXES) expect(hasIndex(handle, name)).toBe(true);
      expect(await handle.sql.select<{ user_version: number }[]>('PRAGMA user_version')).toEqual([{ user_version: MIGRATIONS.length }]);
      expect(await snapshotResults({ ...s, db: reopened })).toEqual(withIndexes);
      await openMobileDb(handle.sql);
      const after = await seedCounts(handle);
      expect(JSON.stringify({ ...s.summary, ...after })).toBe(counts);
    } finally {
      cleanup(handle, dir);
    }
  }, 120_000);
});

async function seedCounts(handle: Handle) {
  const count = (table: string) => (handle.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).all() as { n: number }[])[0].n;
  return { ventas: count('sales'), visitas: count('visits'), jornadas: count('shifts'), exportaciones: count('exports'), tiendas: count('customers'), productos: count('products') };
}

// ---------- Medición ----------

interface Measure { name: string; ms: number; sqlMs: number; statements: number; plans: { sql: string; ms: number; plan: string[] }[] }

describe.skipIf(!RUN_VOLUME)('volumen: 3 años de un vendedor', () => {
  it('mide ms y plan de las consultas de cada pantalla', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cashflow-volumen-'));
    const reuse = Boolean(BASE_DB && existsSync(BASE_DB));
    if (reuse) copyFileSync(BASE_DB!, join(dir, 'volumen.db'));
    const handle = openHandle(join(dir, 'volumen.db'));
    const results: Measure[] = [];
    try {
      const days = 1095;
      const t0 = performance.now();
      let s: Seeded;
      if (reuse) {
        // Base ya sembrada (la misma de la corrida «antes»): se parte de una copia, así cada corrida mide lo mismo.
        s = await describeExisting(handle);
      } else {
        s = await seed(handle, TARGET_SALES, days, 14);
        if (BASE_DB) {
          handle.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
          copyFileSync(join(dir, 'volumen.db'), BASE_DB);
        }
      }
      const seedMs = Math.round(performance.now() - t0);
      const { db } = s;
      handle.raw.exec('ANALYZE');
      const bytes = (handle.raw.prepare('PRAGMA page_count').all() as { page_count: number }[])[0].page_count
        * (handle.raw.prepare('PRAGMA page_size').all() as { page_size: number }[])[0].page_size;

      async function measure<T>(name: string, fn: () => Promise<T>, runs = 5) {
        const times: number[] = [];
        let best: Trace[] = [];
        for (let i = 0; i < runs; i += 1) {
          handle.traces.length = 0;
          handle.tracing = true;
          const start = performance.now();
          await fn();
          times.push(performance.now() - start);
          handle.tracing = false;
          if (i === 0 || times[i] <= Math.min(...times)) best = [...handle.traces];
        }
        times.sort((a, b) => a - b);
        const bySql = new Map<string, Trace & { n: number; sum: number }>();
        for (const trace of best) {
          const known = bySql.get(trace.sql);
          if (known) { known.n += 1; known.sum += trace.ms; known.ms = Math.max(known.ms, trace.ms); } else bySql.set(trace.sql, { ...trace, n: 1, sum: trace.ms });
        }
        const plans = [...bySql.values()].filter(trace => trace.sum >= 5 || bySql.size <= 3).sort((a, b) => b.sum - a.sum).slice(0, 4).map(trace => {
          let plan: string[] = [];
          try {
            // Solo los parámetros que la sentencia usa (la lista de la consulta de la página trae también LIMIT/OFFSET).
            const params = Object.fromEntries(trace.params.map((value, index) => [`$${index + 1}`, value])
              .filter(([key]) => new RegExp(`\\${String(key)}(?!\\d)`).test(trace.sql)));
            const statement = handle.raw.prepare(`EXPLAIN QUERY PLAN ${trace.sql}`);
            plan = (trace.params.length > 0 ? statement.all(params) : statement.all()).map(row => (row as { detail: string }).detail);
          } catch (error) { plan = [`(sin plan: ${String(error).slice(0, 80)})`]; }
          return { sql: trace.sql.replace(/\s+/g, ' ').slice(0, 230) + (trace.n > 1 ? `  [×${trace.n}]` : ''), ms: Math.round(trace.sum), plan };
        });
        results.push({
          name, ms: Math.round(times[0]), sqlMs: Math.round(best.reduce((sum, trace) => sum + trace.ms, 0)),
          statements: best.length, plans,
        });
      }

      const reportsToday = (await db.listReports(worker.id, dayMinus(0)));
      const lastSaleDay = dayMinus(13);

      // Arranque / hidratación
      await measure('Arranque: abrir base (migrate) + listProducts (warmUp)', async () => { const d = await openMobileDb(handle.sql); await d.listProducts(); });
      await measure('Arranque: listStores', () => db.listStores());
      await measure('Arranque: listReports(todo) (portal)', () => db.listReports(worker.id));
      await measure('Arranque: listReports(desde hoy)', () => db.listReports(worker.id, dayMinus(0)));
      await measure('Arranque: countReports', () => db.countReports(worker.id));
      await measure('Arranque: getCapabilities + pcDecimals + latestSnapshotId', async () => { await db.getCapabilities(); await db.pcDecimals(); await db.latestSnapshotId(); });
      await measure('Sync: advanceSales', () => db.advanceSales(new Date(`${TODAY}T15:00:00Z`)));
      await measure('Sync: unconfirmedExports', () => db.unconfirmedExports());
      await measure('Sync: workerIdConflict', () => db.workerIdConflict(worker.id));
      // Historial
      await measure('Historial: página 1 sin filtro (20)', () => db.listSalesPage({ page: 1, pageSize: 20 }));
      await measure('Historial: estado=completed', () => db.listSalesPage({ status: 'completed', page: 1, pageSize: 20 }));
      await measure('Historial: por vendedor (created_by)', () => db.listSalesPage({ createdBy: worker.name, page: 1, pageSize: 20 }));
      await measure('Historial: un día (hoy)', () => db.listSalesPage({ dateFrom: TODAY, dateTo: TODAY, page: 1, pageSize: 20 }));
      await measure('Historial: un mes', () => db.listSalesPage({ dateFrom: dayMinus(30), dateTo: dayMinus(0), page: 1, pageSize: 20 }));
      await measure('Historial: medio de pago (transfer)', () => db.listSalesPage({ paymentMethod: 'transfer', page: 1, pageSize: 20 }));
      await measure('Historial: storeIds = 1 tienda', () => db.listSalesPage({ storeIds: [s.stores[40]], page: 1, pageSize: 20 }));
      await measure('Historial: storeIds = 5 tiendas', () => db.listSalesPage({ storeIds: s.stores.slice(40, 45), page: 1, pageSize: 20 }));
      await measure('Historial: storeIds = 1 tienda + completed + fechas', () => db.listSalesPage({ storeIds: [s.stores[40]], status: 'completed', dateFrom: dayMinus(365), page: 1, pageSize: 20 }));
      await measure('Historial: solo con devolución', () => db.listSalesPage({ withReturn: true, page: 1, pageSize: 20 }));
      await measure('Historial: por número de venta', () => db.listSalesPage({ saleId: 30_000, page: 1, pageSize: 20 }));
      await measure('Historial: página profunda (n.º 1.500)', () => db.listSalesPage({ page: 1500, pageSize: 20 }));
      const ids = (await db.listSalesPage({ page: 1, pageSize: 20 })).sales.map(sale => sale.id);
      await measure('Historial: marcas de la página (20 wasSaleSent + devoluciones + ediciones)', async () => {
        for (const id of ids) await db.wasSaleSent(id);
        await db.listReturnsForSales(ids); await db.listSaleEdits(ids);
      });
      // Fiados
      await measure('Fiados / useStoreDebts: listCredits + debtByStore', async () => { debtByStore(await db.listCredits()); });
      await measure('Fiados: listCreditPayments (todos)', () => db.listCreditPayments());
      // Repetir último pedido
      const pager = async (page: number, pageSize: number) => {
        const result = await db.listSalesPage({ status: 'completed', page, pageSize });
        return { data: result.sales.map(sale => ({ id: sale.id, store_id: sale.store_id })), total_pages: Math.ceil(result.total / pageSize) };
      };
      await measure('Repetir último pedido: tienda activa', async () => { const id = await findLastSaleIdOfStore(pager, s.stores[40]); if (id) await db.getSale(id); });
      await measure('Repetir último pedido: tienda dormida (peor caso, 10 páginas)', async () => { await findLastSaleIdOfStore(pager, s.dormantStore); });
      // Mi día / Informes
      await measure('Mi día: ventas de hoy + listCredits + getPendingSummary + buildMyDay', async () => {
        const sales = (await db.listSalesPage({ status: 'completed', dateFrom: TODAY, dateTo: TODAY, page: 1, pageSize: 100_000 })).sales;
        const credits = await db.listCredits();
        await db.pendingWork(reportsToday); await db.pendingReturnReports(); await db.pendingDeliveryResults(); await db.lastExport(); await db.unconfirmedExports();
        buildMyDay(sales, credits.flatMap(row => row.payments), TODAY, { sales: 0, reports: 0, returnReports: 0, deliveryResults: 0, unconfirmedWorkdays: 0 });
      });
      await measure('Resumen de Informes: ventas de 30 días (con renglones)', () => db.listSalesPage({ status: 'completed', dateFrom: dayMinus(30), dateTo: dayMinus(0), page: 1, pageSize: 100_000 }));
      await measure('Resumen de Informes: ventas de 365 días (con renglones)', () => db.listSalesPage({ status: 'completed', dateFrom: dayMinus(365), dateTo: dayMinus(0), page: 1, pageSize: 100_000 }), 1);
      await measure('Semana/Agenda: salesByDayStore (14 días)', () => db.salesByDayStore(dayMinus(14), dayMinus(0)));
      await measure('Informes: listReturnReports(vendedor)', () => db.listReturnReports(worker.id));
      await measure('Devolución: listSalesForReturn (una tienda, 60 días)', () => db.listSalesForReturn(s.stores[40], new Date(`${TODAY}T15:00:00Z`)));
      await measure('Portal: listSalesPage de hoy (500)', () => db.listSalesPage({ status: 'completed', dateFrom: TODAY, dateTo: TODAY, page: 1, pageSize: 500 }));
      // Jornada
      await measure('Cierre: getPendingSummary (14 días sin enviar)', async () => {
        await db.pendingWork(reportsToday); await db.pendingReturnReports(); await db.pendingDeliveryResults(); await db.lastExport(); await db.unconfirmedExports();
      });
      await measure('Cierre: pendingSaleEdits', () => db.pendingSaleEdits());
      await measure('Jornadas: listExports (página 1)', () => db.listExports({ page: 1, pageSize: 20 }));
      await measure('Jornadas: getExport (la más vieja)', async () => {
        const [old] = handle.raw.prepare('SELECT export_id AS id FROM shifts ORDER BY export_row LIMIT 1').all() as { id: string }[];
        await db.getExport(old.id);
      });
      await measure('Cierre: closeWorkday (JSON de 14 días pendientes)', async () => {
        const reports = await db.listReports(worker.id, lastSaleDay);
        await db.closeWorkday(worker, reports, await db.listStores(), new Date(`${TODAY}T23:30:00Z`));
      }, 1);
      // Tiendas
      const stores = await db.listStores();
      await measure('Buscador de tiendas: listStores + filtro en memoria', async () => {
        const list = await db.listStores();
        list.filter(store => `${store.name} ${store.address}`.toLowerCase().includes('esquina'));
      });
      expect(stores.length).toBe(STORE_COUNT);
      const payload = { fecha: TODAY, bytes_base: bytes, ms_siembra: seedMs, resumen: s.summary, consultas: results };
      if (OUT) writeFileSync(OUT, JSON.stringify(payload, null, 2));
      console.log(`VOLUMEN ${JSON.stringify(s.summary)} base=${(bytes / 1048576).toFixed(0)} MB siembra=${seedMs} ms`);
      for (const item of results) console.log(`VOLUMEN | ${String(item.ms).padStart(6)} ms | sql ${String(item.sqlMs).padStart(6)} ms | ${item.statements} sent | ${item.name}`);
    } finally {
      cleanup(handle, dir);
    }
  }, 3_600_000);
});
