/**
 * M5: escenario de contrato cruzado celular ↔ PC.
 *
 * Arma, con el código REAL del celular (base SQLite real de Node, `openMobileDb`, `closeWorkday`,
 * `buildMobileWorkdays`), una secuencia de jornadas que cubre los casos del contrato
 * (pagado sin método, mixta, toda fiada, abono, devolución atribuida, regret, ediciones, visita estable…).
 * Los ids y las horas son deterministas: el mismo escenario se puede reconstruir para leer lo que
 * publica el PC (`agenda.json`, inventario) y comprobar el estado local.
 *
 * Solo para pruebas: usa claves de prueba (semilla [7; 32], igual que el vector de `workday_signing.rs`).
 */
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { Buffer } from 'node:buffer';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { vi } from 'vitest';
import { openMobileDb, type SqlDb } from '../db/mobileDb';
import type { SaleDetail } from '../types';
import type { WorkdayExport } from '../types/workforce';
import type { ReturnReportRecord } from '../utils/returnReports';
import type { RouteStore } from '../utils/routeStores';
import type { VisitTiming } from '../utils/visitLog';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import type { SignedWorkdayFile } from '../utils/signedWorkday';

export function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}

/** Firma Ed25519 con la semilla de prueba [7; 32]: igual que `sign_workday` del celular (texto exacto del payload). */
const TEST_SEED = Buffer.alloc(32, 7);
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const testKey = () => createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, TEST_SEED]), format: 'der', type: 'pkcs8' });
export const TEST_PUBLIC_KEY_HEX: string = (createPublicKey(testKey()).export({ format: 'der', type: 'spki' }) as Buffer)
  .subarray(-32).toString('hex');

export function signTest(workday: WorkdayExport): SignedWorkdayFile {
  const payload = JSON.stringify(workday);
  return {
    format: 'cashflow-signed-workday', format_version: 1, algorithm: 'ed25519',
    public_key: TEST_PUBLIC_KEY_HEX,
    signature: (sign(null, Buffer.from(payload, 'utf8'), testKey()) as Buffer).toString('hex'),
    payload,
  };
}

export const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
export const GOM = '7700000000043';
export const CHO = '7700000000050';
export const GOM_PRICE = 300_000; // centésimas: $3.000
export const CHO_PRICE = 100_000;
export const STORE_A = '12';
export const STORE_B = '13';
export const STORES: RouteStore[] = [
  { id: STORE_A, name: 'La Esquina', address: 'Calle 4 # 2-10', municipality: 'La Mesa', coordinates: [4.63, -74.45] },
  { id: STORE_B, name: 'Mini Mercado Sol', address: 'Carrera 7 # 5-20', municipality: 'La Mesa', coordinates: [4.64, -74.46] },
];

/** Reloj fijo (solo `Date`): hora de Bogotá = UTC − 5. */
export const at = (iso: string) => vi.setSystemTime(new Date(iso));

/** UUID deterministas (los ids de fiados, ediciones e informes). */
export function useDeterministicIds() {
  let counter = 0;
  vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(
    () => `00000000-0000-4000-8000-${String((counter += 1)).padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`,
  );
}

export const inventoryFile = (gomStock: number, choStock: number, applied: string[] = []) => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-21', applied_shift_ids: applied,
  products: [
    { barcode: GOM, name: 'Gomitas 80 g', stock: gomStock, price: GOM_PRICE },
    { barcode: CHO, name: 'Chocolatina', stock: choStock, price: CHO_PRICE },
  ],
});

export type Db = Awaited<ReturnType<typeof openMobileDb>>;
export interface Step { file: string; workdays: WorkdayExport[] }
export interface Scenario {
  db: Db;
  steps: Step[];
  /** Ventas locales por nombre del caso. */
  sales: Record<string, SaleDetail>;
  /** Ids de los informes de devolución por nombre. */
  reports: Record<string, string>;
  /** Ids de las ediciones por nombre. */
  edits: Record<string, string>;
  variant: { gom: number; cho: number };
}

/**
 * Corre el escenario completo. Archivos que genera (cada uno es un cierre de jornada):
 *  01-ventas            S1 pagada sin método · S2 mixta · S3 toda fiada · S4 con método · S5, S6, S7, S9 (para editar/devolver)
 *  02-venta-huerfana    S8 (el PC no la recibe a tiempo: sus ediciones quedan huérfanas)
 *  03-devoluciones      regret atribuido (S6) · devolución sin venta · devolución atribuida a S8 (aún no está en el PC)
 *  04-edicion-aplicable S5: 10 → 4 unidades
 *  05-edicion-rev1      S4: revisión 1 (5 → 4)
 *  06-edicion-rev2      S4: revisión 2 (4 → 3)
 *  07-ediciones-revision S7 (10 → 3), S9 (a fiado) y S8 (huérfana)
 *  08-abono             abono al fiado de S2
 *  12-devolucion-venta-editada  devolución sobre S7 después de editarla (el PC aún no aplica la edición): `saleTotal` ≠ total del PC
 *  09-visita-a / 10-visita-b  la misma llegada (hora marcada) enviada en dos jornadas del mismo día: mismo `visit_id` (H-06)
 *  11-notas-con-menor-que  venta mixta con «<» en las notas (observaciones y nota del fiado): se exportan con «‹» (D-01)
 */
export async function runScenario(): Promise<Scenario> {
  const db = await openMobileDb(memoryDb());
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventoryFile(200, 200));
  const products = await db.listProducts();
  const variant = {
    gom: products.find(product => product.barcode === GOM)!.id,
    cho: products.find(product => product.barcode === CHO)!.id,
  };
  const steps: Step[] = [];
  const sales: Record<string, SaleDetail> = {};
  const reports: Record<string, string> = {};
  const edits: Record<string, string> = {};
  const close = async (file: string, now: string, timings: VisitTiming[] = []) => {
    at(now);
    steps.push({ file, workdays: await db.closeWorkday(worker, [], STORES, new Date(now), timings) });
  };
  const sell = (name: string, storeId: string, line: { variant: number; quantity: number }, extra: object) =>
    db.createSale({
      idempotency_key: `cross-${name}`, items: [{ variant_id: line.variant, quantity: line.quantity }],
      payments: [], created_by: worker.name, ...extra,
    }, storeId).then(sale => { sales[name] = sale; return sale; });

  // ---- 21-dic: ventas ----
  at('2026-12-21T15:00:00Z'); // 10:00 Bogotá
  await sell('S1', STORE_A, { variant: variant.gom, quantity: 10 }, {
    payment_mode: 'paid', paid_amount: 3_000_000, payments: [{ method: 'cash', amount: 3_000_000, declared: false }],
  });
  at('2026-12-21T15:10:00Z');
  await sell('S2', STORE_A, { variant: variant.gom, quantity: 20 }, {
    payment_mode: 'mixed', paid_amount: 4_000_000, payments: [{ method: 'cash', amount: 4_000_000, declared: false }],
    credit: { amount: 2_000_000, due_date: '2026-12-31', note: 'Paga el viernes' },
  });
  at('2026-12-21T15:20:00Z');
  await sell('S3', STORE_B, { variant: variant.cho, quantity: 10 }, {
    payment_mode: 'credit', paid_amount: 0, credit: { amount: 1_000_000, due_date: '2026-12-28' },
  });
  at('2026-12-21T15:30:00Z');
  // Venta «de siempre»: el vendedor eligió el método (tarjeta), sin `declared`.
  await sell('S4', STORE_B, { variant: variant.gom, quantity: 5 }, { payments: [{ method: 'card', amount: 1_500_000 }] });
  at('2026-12-21T15:40:00Z');
  await sell('S5', STORE_A, { variant: variant.gom, quantity: 10 }, {
    payment_mode: 'paid', paid_amount: 3_000_000, payments: [{ method: 'cash', amount: 3_000_000, declared: false }],
  });
  at('2026-12-21T15:50:00Z');
  await sell('S6', STORE_A, { variant: variant.gom, quantity: 4 }, {
    payment_mode: 'paid', paid_amount: 1_200_000, payments: [{ method: 'cash', amount: 1_200_000, declared: false }],
  });
  at('2026-12-21T16:00:00Z');
  await sell('S7', STORE_B, { variant: variant.gom, quantity: 10 }, {
    payment_mode: 'paid', paid_amount: 3_000_000, payments: [{ method: 'cash', amount: 3_000_000, declared: false }],
  });
  at('2026-12-21T16:10:00Z');
  await sell('S9', STORE_A, { variant: variant.gom, quantity: 10 }, {
    payment_mode: 'paid', paid_amount: 3_000_000, payments: [{ method: 'cash', amount: 3_000_000, declared: false }],
  });
  await close('01-ventas', '2026-12-21T22:00:00Z');

  at('2026-12-21T22:10:00Z');
  await sell('S8', STORE_B, { variant: variant.cho, quantity: 6 }, {
    payment_mode: 'paid', paid_amount: 600_000, payments: [{ method: 'cash', amount: 600_000, declared: false }],
  });
  await close('02-venta-huerfana', '2026-12-21T22:20:00Z');

  // ---- 21-dic: devoluciones ----
  const report = (id: string, patch: Partial<ReturnReportRecord>): ReturnReportRecord => ({
    id, workerId: worker.id, createdAt: '2026-12-21T23:00:00.000Z', reportDate: '2026-12-21', storeId: STORE_A,
    storeName: 'La Esquina', reason: 'damaged', items: [{ productId: GOM, name: 'Gomitas 80 g', quantity: 1 }],
    sentExportId: null, ...patch,
  });
  const idOf = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
  at('2026-12-21T23:00:00Z');
  const toSave: [string, ReturnReportRecord][] = [
    ['regretS6', report(idOf(1), {
      reason: 'regret', kind: 'regret', note: 'Se arrepintió de 2', items: [{ productId: GOM, name: 'Gomitas 80 g', quantity: 2 }],
      saleLocalId: sales.S6.id, saleInvoice: `${worker.id}-${sales.S6.id}`, saleCreatedAt: sales.S6.created_at, saleTotal: sales.S6.total,
    })],
    ['damagedNoSale', report(idOf(2), { note: 'Caja mojada', items: [{ productId: CHO, name: 'Chocolatina', quantity: 3 }] })],
    ['damagedS8', report(idOf(3), {
      storeId: STORE_B, storeName: 'Mini Mercado Sol', note: 'Vencido', reason: 'expired',
      items: [{ productId: CHO, name: 'Chocolatina', quantity: 2 }],
      saleLocalId: sales.S8.id, saleInvoice: `${worker.id}-${sales.S8.id}`, saleCreatedAt: sales.S8.created_at, saleTotal: sales.S8.total,
    })],
    ['damagedS2', report(idOf(4), {
      note: 'Aplastadas', items: [{ productId: GOM, name: 'Gomitas 80 g', quantity: 4 }],
      saleLocalId: sales.S2.id, saleInvoice: `${worker.id}-${sales.S2.id}`, saleCreatedAt: sales.S2.created_at, saleTotal: sales.S2.total,
    })],
    // Nota con «<»: el celular la acepta al escribir; el PC la rechazaría entera (D-01). Al exportar se sustituye por «‹».
    ['angleNote', report(idOf(5), { note: 'Faltaban < 5 cajas', items: [{ productId: CHO, name: 'Chocolatina', quantity: 1 }] })],
  ];
  for (const [name, record] of toSave) {
    await db.saveReturnReport(record);
    reports[name] = record.id;
  }
  await close('03-devoluciones', '2026-12-21T23:30:00Z');

  // ---- 22-dic: ediciones de ventas ya enviadas ----
  const edit = async (name: string, sale: string, input: Parameters<Db['editSale']>[1], now: string) => {
    at(now);
    await db.editSale(sales[sale].id, input, worker.id, new Date(now));
    const [latest] = await db.listSaleEdits([sales[sale].id]);
    edits[name] = latest.id;
  };
  await edit('S5-r1', 'S5', { items: [{ variant_id: variant.gom, quantity: 4 }], reason: 'error', note: 'Eran 4, no 10' }, '2026-12-22T13:00:00Z');
  await close('04-edicion-aplicable', '2026-12-22T13:05:00Z');

  await edit('S4-r1', 'S4', { items: [{ variant_id: variant.gom, quantity: 4 }], reason: 'error', note: 'Eran 4' }, '2026-12-22T13:10:00Z');
  await close('05-edicion-rev1', '2026-12-22T13:15:00Z');
  await edit('S4-r2', 'S4', { items: [{ variant_id: variant.gom, quantity: 3 }], reason: 'error', note: 'Eran 3' }, '2026-12-22T13:20:00Z');
  await close('06-edicion-rev2', '2026-12-22T13:25:00Z');

  await edit('S7-r1', 'S7', { items: [{ variant_id: variant.gom, quantity: 3 }], reason: 'error', note: 'Solo llevó 3' }, '2026-12-22T14:00:00Z');
  await edit('S9-r1', 'S9', {
    items: [{ variant_id: variant.gom, quantity: 10 }], paid_amount: 1_000_000, credit: { amount: 2_000_000, due_date: '2026-12-30' },
    reason: 'payment', note: 'Pagó 1/3, el resto fiado',
  }, '2026-12-22T14:05:00Z');
  await edit('S8-r1', 'S8', { items: [{ variant_id: variant.cho, quantity: 5 }], reason: 'error', note: 'Eran 5' }, '2026-12-22T14:10:00Z');
  await close('07-ediciones-revision', '2026-12-22T14:30:00Z');

  // ---- 22-dic: abono al fiado de S2 ----
  at('2026-12-22T16:00:00Z');
  await db.registerCreditPayment({ creditId: sales.S2.credit!.id, amount: 1_000_000, date: '2026-12-22', note: 'Abono en efectivo' }, worker.id, new Date('2026-12-22T16:00:00Z'));
  await close('08-abono', '2026-12-22T16:10:00Z');

  // ---- 22-dic: devolución de una venta que ya se editó (la edición sigue en revisión en el PC) ----
  at('2026-12-22T17:00:00Z');
  await db.saveReturnReport(report(idOf(6), {
    // S7 es de la tienda B (`TDA:13`): el informe lleva la de su venta, no la de `report()` por defecto (A).
    createdAt: '2026-12-22T17:00:00.000Z', reportDate: '2026-12-22', storeId: STORE_B, storeName: 'Mini Mercado Sol', note: 'Una se cayó',
    items: [{ productId: GOM, name: 'Gomitas 80 g', quantity: 1 }],
    // El celular declara la venta COMO ESTÁ AHORA (editada: 3 × 3.000), no como la conoce el PC (10 × 3.000).
    saleLocalId: sales.S7.id, saleCreatedAt: sales.S7.created_at, saleTotal: 900_000,
  }));
  reports.afterEdit = idOf(6);
  await close('12-devolucion-venta-editada', '2026-12-22T17:10:00Z');

  // ---- 23-dic: la misma visita (llegada marcada) en dos jornadas del mismo día ----
  const arrival: VisitTiming = {
    storeId: STORE_A, arrivedAt: '2026-12-23T13:50:00Z', departedAt: null, outcome: 'invoiced', noSaleReason: null, sent: false,
  };
  at('2026-12-23T14:00:00Z');
  await sell('S10', STORE_A, { variant: variant.gom, quantity: 1 }, {
    payment_mode: 'paid', paid_amount: 300_000, payments: [{ method: 'cash', amount: 300_000, declared: false }],
  });
  await close('09-visita-a', '2026-12-23T14:05:00Z', [arrival]);
  at('2026-12-23T14:30:00Z');
  await sell('S11', STORE_A, { variant: variant.cho, quantity: 2 }, {
    payment_mode: 'paid', paid_amount: 200_000, payments: [{ method: 'cash', amount: 200_000, declared: false }],
  });
  await close('10-visita-b', '2026-12-23T14:35:00Z', [arrival]);

  // ---- 23-dic: notas con «<» (texto libre válido para el celular) ----
  at('2026-12-23T15:00:00Z');
  await sell('S12', STORE_B, { variant: variant.cho, quantity: 4 }, {
    payment_mode: 'mixed', paid_amount: 100_000, payments: [{ method: 'cash', amount: 100_000, declared: false }],
    credit: { amount: 300_000, due_date: '2026-12-30', note: 'Paga < viernes' }, notes: 'Entregar < mediodía',
  });
  await close('11-notas-con-menor-que', '2026-12-23T15:05:00Z');

  return { db, steps, sales, reports, edits, variant };
}
