/**
 * F-12 (celular → PC): escenario FRACCIONARIO (U-05) con el código REAL del celular (base SQLite de Node, `createSale`,
 * `saveReturnReport`, `editSale`, `closeWorkday`) y la capacidad `fractionalSales` ENCENDIDA en el contexto de la prueba.
 * Las cantidades salen como las emite hoy el celular: línea fraccionaria = `quantity: 0` + `quantity_milli`.
 * Solo para pruebas: ids y horas deterministas, clave de prueba [7; 32] (ver crossScenario.ts).
 */
import type { SaleDetail } from '../types';
import type { WorkdayExport } from '../types/workforce';
import type { ReturnReportRecord } from '../utils/returnReports';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { openMobileDb } from '../db/mobileDb';
import { at, memoryDb, STORES, STORE_A, worker, CHO, CHO_PRICE, type Db, type Step } from './crossScenario';

export const QUESO = '7700000000067'; // variante «Caja» (fractional)
export const QUESO_PRICE = 333_300; // centésimas: $3.333
export const QUESO_STOCK_MILLI = 10_000; // inventario de partida: 10 unidades
export const CHO_STOCK = 200;

export const inventoryFraccion = () => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-23', applied_shift_ids: [], currency_decimals: 0,
  products: [
    { barcode: QUESO, name: 'Queso · Caja', stock: QUESO_STOCK_MILLI / 1000, stock_milli: QUESO_STOCK_MILLI, fractional: 1, price: QUESO_PRICE },
    { barcode: CHO, name: 'Chocolatina', stock: CHO_STOCK, price: CHO_PRICE },
  ],
});

export interface ScenarioFraccion {
  db: Db;
  steps: Step[];
  sales: Record<'F1' | 'F2' | 'F3', SaleDetail>;
  /** Venta F3 tal como quedó tras la edición. */
  f3Edited: SaleDetail;
  returnReportId: string;
  variant: { queso: number; cho: number };
}

export async function runScenarioFraccion(): Promise<ScenarioFraccion> {
  const db = await openMobileDb(memoryDb());
  await db.saveCapabilities({ ...ALL_CAPABILITIES, fractionalSales: true }, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventoryFraccion());
  const products = await db.listProducts();
  const variant = {
    queso: products.find(product => product.barcode === QUESO)!.id,
    cho: products.find(product => product.barcode === CHO)!.id,
  };
  const steps: Step[] = [];
  const close = async (file: string, now: string) => {
    at(now);
    steps.push({ file, workdays: await db.closeWorkday(worker, [], STORES, new Date(now), []) as WorkdayExport[] });
  };

  // (a) 0,75 de «Caja» con descuento de línea $167 + 2 chocolatinas enteras + descuento global $100.
  at('2026-12-23T15:00:00Z');
  const total1 = 250_000 - 16_700 + 200_000 - 10_000; // 0,75 × $3.333 = $2.500 (redondeado) − $167 + $2.000 − $100
  const F1 = await db.createSale({
    idempotency_key: 'cross-fr-F1', created_by: worker.name, discount: 10_000,
    items: [{ variant_id: variant.queso, quantity: 1, qty_milli: 750, discount: 16_700 }, { variant_id: variant.cho, quantity: 2 }],
    payment_mode: 'paid', paid_amount: total1, payments: [{ method: 'cash', amount: total1, declared: false }],
  }, STORE_A);
  // (b) 0,5 pagada en parte ($667 efectivo) y el resto ($1.000) fiado.
  at('2026-12-23T15:10:00Z');
  const F2 = await db.createSale({
    idempotency_key: 'cross-fr-F2', created_by: worker.name,
    items: [{ variant_id: variant.queso, quantity: 1, qty_milli: 500 }],
    payment_mode: 'mixed', paid_amount: 66_700, payments: [{ method: 'cash', amount: 66_700, declared: false }],
    credit: { amount: 100_000, due_date: '2026-12-30', note: 'Paga el viernes' },
  }, STORE_A);
  // Venta que luego se edita (d): 0,5 pagada completa.
  at('2026-12-23T15:20:00Z');
  const F3 = await db.createSale({
    idempotency_key: 'cross-fr-F3', created_by: worker.name,
    items: [{ variant_id: variant.queso, quantity: 1, qty_milli: 500 }],
    payment_mode: 'paid', paid_amount: 166_700, payments: [{ method: 'cash', amount: 166_700, declared: false }],
  }, STORE_A);
  await close('13-fraccion-ventas', '2026-12-23T22:00:00Z');

  // (c) Informe de devolución de 0,25 de F1 (centinela quantity:0 + quantity_milli:250 al viajar).
  at('2026-12-23T23:00:00Z');
  const returnReportId = '00000000-0000-4000-9000-000000000101';
  const record: ReturnReportRecord = {
    id: returnReportId, workerId: worker.id, createdAt: '2026-12-23T23:00:00.000Z', reportDate: '2026-12-23', storeId: STORE_A,
    storeName: 'La Esquina', reason: 'regret', kind: 'regret', note: 'Devolvió una cuarta parte',
    items: [{ productId: QUESO, name: 'Queso · Caja', quantity: 1, quantity_milli: 250 }],
    saleLocalId: F1.id, saleInvoice: `${worker.id}-${F1.id}`, saleCreatedAt: F1.created_at, saleTotal: F1.total,
    sentExportId: null,
  };
  await db.saveReturnReport(record);
  await close('14-fraccion-devolucion', '2026-12-23T23:30:00Z');

  // (d) Edición de una venta ya enviada: 0,5 → 0,75.
  const editedAt = new Date('2026-12-24T13:00:00Z');
  at('2026-12-24T13:00:00Z');
  const f3Edited = await db.editSale(F3.id, {
    items: [{ variant_id: variant.queso, quantity: 1, qty_milli: 750 }], reason: 'error', note: 'Eran 0,75',
  }, worker.id, editedAt);
  await close('15-fraccion-edicion', '2026-12-24T13:05:00Z');

  return { db, steps, sales: { F1, F2, F3 }, f3Edited, returnReportId, variant };
}
