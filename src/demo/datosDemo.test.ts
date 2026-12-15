// @ts-nocheck El proyecto no incluye los tipos de Node (Buffer).
import { describe, expect, it } from 'vitest';
import { syncFileName, workdaySyncName } from '../utils/driveSync';
import { parseInventorySnapshot } from '../utils/mobileWorkday';
import { consolidate, stockImpact, validateWorkday } from '../utils/workday';
import { parseWorkerSetup } from '../utils/workerSetupFile';
import {
  DEMO_DAYS, DEMO_PRODUCTS, DEMO_STORES, DEMO_TODAY, DEMO_WORKER, WORKER_ID_RULE,
  barcodeOf, buildDemoWorkdays, buildInventory, buildSetupFile, expectedResults,
} from './datosDemo';
import { asList, deviceKey, fingerprintOf, signDemoWorkdays, verifySignedFile } from './firmaDemo';

const workdays = buildDemoWorkdays();
const results = expectedResults(workdays);

describe('datos de demostración', () => {
  it('trae 10 productos con códigos EAN-13 válidos y únicos, y existencias bajas', () => {
    expect(DEMO_PRODUCTS).toHaveLength(10);
    const codes = DEMO_PRODUCTS.map(product => barcodeOf(product.sku));
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^\d{13}$/);
      const sum = [...code.slice(0, 12)].reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3), 0);
      expect(Number(code[12])).toBe((10 - (sum % 10)) % 10);
    }
    for (const product of DEMO_PRODUCTS) {
      expect(product.stock).toBeLessThanOrEqual(80);
      expect(product.price).toBeGreaterThan(product.cost);
    }
  });

  it('el inventario pasa por el validador del celular y trae las 4 tiendas del vendedor', () => {
    const inventory = parseInventorySnapshot(JSON.parse(JSON.stringify(buildInventory())));
    expect(inventory.products).toHaveLength(10);
    expect(inventory.route_stores).toHaveLength(4);
    expect(inventory.route_stores!.every(store => store.worker_id === DEMO_WORKER.id)).toBe(true);
    expect(DEMO_STORES).toHaveLength(4);
  });

  it('hay un solo vendedor con un id válido y la configuración del celular lo acepta', () => {
    expect(WORKER_ID_RULE.test(DEMO_WORKER.id)).toBe(true);
    const setup = parseWorkerSetup(JSON.stringify(buildSetupFile()));
    expect(setup.worker.id).toBe(DEMO_WORKER.id);
  });

  it('una jornada por cada uno de los 7 días hasta ayer, y ninguna de hoy', () => {
    const dates = workdays.map(workday => workday.shift.opened_at.slice(0, 10));
    expect(dates).toEqual([...DEMO_DAYS]);
    expect(dates).not.toContain(DEMO_TODAY);
    expect(new Set(workdays.map(workday => workday.worker.id))).toEqual(new Set([DEMO_WORKER.id]));
    expect(new Set(workdays.map(workday => workday.export_id)).size).toBe(7);
    expect(new Set(workdays.map(workdaySyncName)).size).toBe(7);
  });

  it('cada jornada es válida, con visitas y facturas coherentes', () => {
    for (const workday of workdays) {
      const validation = validateWorkday(JSON.parse(JSON.stringify(workday)));
      expect(validation.errors).toEqual([]);
      expect(workday.visits.length).toBeGreaterThanOrEqual(2);
      const visitIds = new Set(workday.visits.map(visit => visit.id));
      for (const sale of workday.sales) {
        expect(visitIds.has(sale.visit_id!)).toBe(true);
        expect(sale.total).toBe(sale.subtotal - sale.discount);
        expect(sale.payments.reduce((total, payment) => total + payment.amount, 0)).toBe(sale.total);
        for (const item of sale.items) expect(item.subtotal).toBe(item.quantity * item.unit_price - item.discount);
      }
    }
    const invoices = workdays.flatMap(workday => workday.sales.map(sale => sale.invoice));
    expect(new Set(invoices).size).toBe(invoices.length);
  });

  it('las ventas superan el inventario en varios productos', () => {
    expect(results.overProducts).toBeGreaterThanOrEqual(5);
    expect(results.products.filter(product => product.shortfall === 0).length).toBeGreaterThanOrEqual(2);
    const catalog = DEMO_PRODUCTS.map(product => ({ barcode: barcodeOf(product.sku), name: product.name, stock: product.stock }));
    const negative = stockImpact(workdays, catalog).filter(row => row.negative);
    expect(negative).toHaveLength(results.overProducts);
  });

  it('el consolidado esperado coincide con el que calcula el código real', () => {
    const stats = consolidate(workdays);
    expect(stats.salesCount).toBe(results.totals.sales);
    expect(stats.salesTotal).toBe(results.totals.revenue);
    const catalog = DEMO_PRODUCTS.map(product => ({ barcode: barcodeOf(product.sku), name: product.name, stock: product.stock }));
    for (const row of stockImpact(workdays, catalog)) {
      const expected = results.products.find(product => product.barcode === row.barcode)!;
      expect(row.quantity).toBe(expected.sold);
      expect(row.after).toBe(expected.balance);
    }
    for (const day of results.days) {
      const workday = workdays.find(item => item.shift.opened_at.startsWith(day.date))!;
      expect(workday.summary.sales_total).toBe(day.total);
      expect(workday.summary.sales_count).toBe(day.salesCount);
    }
  });

  it('el nombre del archivo de Drive sigue la regla del celular', () => {
    const [first] = workdays;
    expect(workdaySyncName(first)).toBe(syncFileName(DEMO_WORKER.id, '2026-12-08', first.export_id));
    expect(workdaySyncName(first)).toMatch(/^Jornada_camilo\.demo_2026-12-08_[A-Za-z0-9]{1,8}\.json$/);
  });
});

describe('firma de prueba', () => {
  it('coincide con los valores fijos de la prueba de Rust (semilla [7; 32])', async () => {
    const key = deviceKey(Buffer.alloc(32, 7));
    expect(key.publicKeyHex).toBe('ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c');
    expect(key.fingerprint).toBe('FE81-2C12-F3AB-4CE6');
    const payload = '{"schema_version":1,"export_id":"exp-1","worker":"Ñandú"}';
    const signed = await signDemoWorkdays([{ ...JSON.parse(payload) }], key);
    expect(asList(signed)[0].payload).toBe(payload);
    expect(asList(signed)[0].signature).toBe(
      '39c7bdd996ce478b1650802e74db919a466790f2d7e4721107cec971f60da341'
      + 'cc335fa216e954240a4ca5a45b6a74f79bd207b717cb4bfcdc1b3ce2e8f6160b',
    );
  });

  it('cada día queda firmado con la ruta real, y alterarlo rompe la firma', async () => {
    const key = deviceKey();
    expect(fingerprintOf(Buffer.from(key.publicKeyHex, 'hex'))).toBe(key.fingerprint);
    for (const workday of workdays) {
      const [file] = asList(await signDemoWorkdays([workday], key));
      expect(file.format).toBe('cashflow-signed-workday');
      expect(file.public_key).toBe(key.publicKeyHex);
      expect(JSON.parse(file.payload)).toEqual(JSON.parse(JSON.stringify(workday)));
      expect(verifySignedFile(file)).toBe(true);
      expect(verifySignedFile({ ...file, payload: file.payload.replace('"quantity":', '"quantity":1') })).toBe(false);
    }
    const week = await signDemoWorkdays(workdays, key);
    expect(asList(week)).toHaveLength(7);
  });
});
