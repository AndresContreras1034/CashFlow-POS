/**
 * M6: escenario de contrato cruzado de LOTES (R-04/R-14): un día de 346 ventas que el celular parte en jornadas
 * `…`, `…-p2`, `…-p3`. Se genera con el código REAL del celular (SQLite real, `closeWorkday`, firmado con la clave de prueba).
 *
 * Día 22-dic (hora de Bogotá), vendedor w1, tiendas 12 (A) y 13 (B):
 *  - Cierre 1 (`00-previo`): 6 ventas sueltas (ids locales 1-6): L3 = venta que luego se edita (viaja en `saleEdits` del
 *    último lote del cierre 2) y L4 = fiado que luego recibe un abono (también en el último lote).
 *  - Cierre 2: 340 ventas (ids 7-346) → 3 lotes de 150/150/40: `01-lote-1`, `02-lote-2` (`-p2`), `03-lote-3` (`-p3`).
 *    k = 1..340 → id local 6+k; tienda A si k es impar, B si par. Normales: 1 gomita pagada en efectivo ($3.000);
 *    si k es múltiplo de 7: 2 chocolatinas ($2.000).
 *      k=5   (lote 1) fiado total 2 gomitas $6.000 (vence 30-dic) · abono $2.000 en su mismo lote
 *      k=20  (lote 1) 3 gomitas $9.000 pagadas; el informe de devolución (1 gomita, daño) la atribuye · va en el lote 3
 *      k=40  (lote 1) 3 gomitas $9.000 editada SIN enviar a 2 gomitas $6.000 (edición en línea, viaja con la venta)
 *      k=170 (lote 2) mixta 3 gomitas $9.000: $3.000 efectivo + fiado $6.000 (vence 31-dic) · abonos $1.000 y $500 en lote 2
 *      k=330 (lote 3) fiado total 3 chocolatinas $3.000 (vence 29-dic) · abono $3.000 (lo salda)
 *  - Después: edición de la venta 3 (4 → 2 gomitas) y abono de $1.000 al fiado de la venta 4 (ambas en el cierre 1),
 *    más el informe de devolución sobre k=20: los tres viajan en el ÚLTIMO lote.
 *  - Las dos tiendas llevan su llegada marcada: la visita es la misma en las 4 jornadas (H-06).
 *  - `04-vieja`: una venta del 1-mar-2026 (id local 347) en su propia jornada: el PC la recibió hace meses (H-09).
 */
import { openMobileDb } from '../db/mobileDb';
import type { SaleDetail } from '../types';
import type { WorkdayExport } from '../types/workforce';
import type { ReturnReportRecord } from '../utils/returnReports';
import type { VisitTiming } from '../utils/visitLog';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { at, CHO, GOM, inventoryFile, memoryDb, STORE_A, STORE_B, STORES, worker, type Step } from './crossScenario';

export const BATCH_SIZE = 150;
export const BATCH_SALES = 340;
/** Id local de la venta del lote `k` (1-based) del cierre 2. */
export const localOf = (k: number) => 6 + k;

export interface LotesScenario {
  db: Awaited<ReturnType<typeof openMobileDb>>;
  steps: Step[];
  sales: Record<string, SaleDetail>;
  reportId: string;
  editId: string;
}

const minute = (n: number) => new Date(Date.parse('2026-12-22T14:00:00Z') + n * 60_000).toISOString();

export async function runLotesScenario(): Promise<LotesScenario> {
  const db = await openMobileDb(memoryDb());
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventoryFile(2000, 2000));
  const products = await db.listProducts();
  const gom = products.find(product => product.barcode === GOM)!.id;
  const cho = products.find(product => product.barcode === CHO)!.id;
  const sales: Record<string, SaleDetail> = {};
  const steps: Step[] = [];
  // La misma llegada marcada en cada cierre del día: la visita lleva el mismo id (H-06).
  const arrivals: VisitTiming[] = [
    { storeId: STORE_A, arrivedAt: '2026-12-22T12:55:00Z', departedAt: null, outcome: 'invoiced', noSaleReason: null, sent: false },
    { storeId: STORE_B, arrivedAt: '2026-12-22T13:00:00Z', departedAt: null, outcome: 'invoiced', noSaleReason: null, sent: false },
  ];
  const cash = (amount: number) => ({ payment_mode: 'paid' as const, paid_amount: amount, payments: [{ method: 'cash' as const, amount, declared: false }] });
  const sell = async (name: string, storeId: string, variant: number, quantity: number, extra: object) => {
    const sale = await db.createSale({
      idempotency_key: `lotes-${name}`, items: [{ variant_id: variant, quantity }], payments: [], created_by: worker.name, ...extra,
    }, storeId);
    sales[name] = sale;
    return sale;
  };

  // ---- Cierre 1: 6 ventas (13:00-13:05 hora UTC = 08:00 Bogotá) ----
  const early = [
    ['L1', STORE_A, gom, 1, cash(300_000)],
    ['L2', STORE_B, gom, 1, cash(300_000)],
    ['L3', STORE_B, gom, 4, cash(1_200_000)],
    ['L4', STORE_A, gom, 2, { payment_mode: 'credit', paid_amount: 0, credit: { amount: 600_000, due_date: '2026-12-30', note: 'Previo' } }],
    ['L5', STORE_A, gom, 1, cash(300_000)],
    ['L6', STORE_B, cho, 2, cash(200_000)],
  ] as const;
  for (const [index, [name, store, variant, quantity, extra]] of early.entries()) {
    at(`2026-12-22T13:0${index}:00Z`);
    await sell(name, store, variant, quantity, extra);
  }
  at('2026-12-22T13:30:00Z');
  steps.push({ file: '00-previo', workdays: await db.closeWorkday(worker, [], STORES, new Date('2026-12-22T13:30:00Z'), arrivals) });

  // ---- Cierre 2: 340 ventas, una por minuto desde las 09:00 Bogotá ----
  for (let k = 1; k <= BATCH_SALES; k += 1) {
    at(minute(k));
    const store = k % 2 === 1 ? STORE_A : STORE_B;
    const name = `K${k}`;
    if (k === 5) await sell(name, store, gom, 2, { payment_mode: 'credit', paid_amount: 0, credit: { amount: 600_000, due_date: '2026-12-30', note: 'Fiado lote 1' } });
    else if (k === 20) await sell(name, store, gom, 3, cash(900_000));
    else if (k === 40) await sell(name, store, gom, 3, cash(900_000));
    else if (k === 170) await sell(name, store, gom, 3, { ...cash(300_000), payment_mode: 'mixed', credit: { amount: 600_000, due_date: '2026-12-31', note: 'Fiado lote 2' } });
    else if (k === 330) await sell(name, store, cho, 3, { payment_mode: 'credit', paid_amount: 0, credit: { amount: 300_000, due_date: '2026-12-29', note: 'Fiado lote 3' } });
    else if (k % 7 === 0) await sell(name, store, cho, 2, cash(200_000));
    else await sell(name, store, gom, 1, cash(300_000));
  }
  // Abonos de los fiados que salen en este cierre: viajan en el lote de su fiado.
  const pay = async (credit: SaleDetail, amount: number, when: string, note: string) => {
    at(when);
    await db.registerCreditPayment({ creditId: credit.credit!.id, amount, date: '2026-12-22', note }, worker.id, new Date(when));
  };
  await pay(sales.K5, 200_000, '2026-12-22T19:55:00Z', 'Abono lote 1');
  await pay(sales.K170, 100_000, '2026-12-22T19:56:00Z', 'Abono lote 2 (a)');
  await pay(sales.K170, 50_000, '2026-12-22T19:57:00Z', 'Abono lote 2 (b)');
  await pay(sales.K330, 300_000, '2026-12-22T19:58:00Z', 'Abono lote 3 (salda)');
  // Edición SIN enviar (viaja dentro de la venta, en el lote 1).
  at('2026-12-22T19:59:00Z');
  await db.editSale(sales.K40.id, { items: [{ variant_id: gom, quantity: 2 }], reason: 'error', note: 'Eran 2' }, worker.id, new Date('2026-12-22T19:59:00Z'));
  // Edición de una venta ya enviada (L3), abono de un fiado ya enviado (L4) e informe sobre K20: van en el ÚLTIMO lote.
  at('2026-12-22T20:00:00Z');
  await db.editSale(sales.L3.id, { items: [{ variant_id: gom, quantity: 2 }], reason: 'error', note: 'Eran 2' }, worker.id, new Date('2026-12-22T20:00:00Z'));
  const [latest] = await db.listSaleEdits([sales.L3.id]);
  await pay(sales.L4, 100_000, '2026-12-22T20:05:00Z', 'Abono al fiado previo');
  const reportId = '00000000-0000-4000-9000-000000000101';
  const k20 = sales.K20;
  at('2026-12-22T20:10:00Z');
  const record: ReturnReportRecord = {
    id: reportId, workerId: worker.id, createdAt: '2026-12-22T20:10:00.000Z', reportDate: '2026-12-22', storeId: STORE_B,
    storeName: 'Mini Mercado Sol', reason: 'damaged', note: 'Una se rompió', sentExportId: null,
    items: [{ productId: GOM, name: 'Gomitas 80 g', quantity: 1 }],
    saleLocalId: k20.id, saleInvoice: `${worker.id}-${k20.id}`, saleCreatedAt: k20.created_at, saleTotal: k20.total,
  };
  await db.saveReturnReport(record);
  at('2026-12-22T23:00:00Z');
  const days = await db.closeWorkday(worker, [], STORES, new Date('2026-12-22T23:00:00Z'), arrivals);
  days.forEach((day: WorkdayExport, index: number) => steps.push({ file: `0${index + 1}-lote-${index + 1}`, workdays: [day] }));

  // ---- Una venta VIEJA (1-mar-2026, id local 347) que el PC recibió hace meses (H-09: fuera de su ventana de 120 días) ----
  at('2026-03-01T15:00:00Z');
  await sell('VIEJA', STORE_A, gom, 1, cash(300_000));
  at('2026-03-01T22:00:00Z');
  steps.push({ file: '04-vieja', workdays: await db.closeWorkday(worker, [], STORES, new Date('2026-03-01T22:00:00Z'), arrivals.map(item => ({ ...item, arrivedAt: '2026-03-01T14:00:00Z' }))) });
  return { db, steps, sales, reportId, editId: latest.id };
}
