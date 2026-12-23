/**
 * M5 (A): celular → PC. Genera las jornadas FIRMADAS (clave de prueba) con el código real del celular y las
 * guarda como fixtures que el PC importa en `src-tauri/tests/cross_contract_*.rs`.
 *
 * - Siempre comprueba que lo generado es válido para el validador del celular y que coincide con la copia
 *   guardada en `src/test/cross-fixtures/movil-a-pc/` (si el formato cambia, esta prueba lo avisa).
 * - Con `CROSS_FIXTURES_WRITE=1` reescribe esa copia (y, si existe `CROSS_FIXTURES_PC_DIR`, también la del PC).
 *
 *   CROSS_FIXTURES_WRITE=1 CROSS_FIXTURES_PC_DIR=../wt-pc-m5/src-tauri/tests/data/cross npx vitest run src/test/crossContract.generate.test.ts
 */
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { validateWorkday } from '../utils/workday';
import { validateReturnDraft } from '../utils/returnReports';
import { lineAmount, returnValue, QTY_SCALE } from '../utils/quantity';
import { runScenario, signTest, TEST_PUBLIC_KEY_HEX, useDeterministicIds, type Scenario } from './crossScenario';
import {
  CHO_STOCK, QUESO, QUESO_PRICE, QUESO_STOCK_MILLI, runScenarioFraccion, type ScenarioFraccion,
} from './crossScenarioFraccion';

declare const process: { env: Record<string, string | undefined> };

const HERE = new URL('./cross-fixtures/movil-a-pc/', import.meta.url);
const dirPath = (url: URL) => decodeURIComponent(url.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const WRITE = process.env.CROSS_FIXTURES_WRITE === '1';

let scenario: Scenario;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  useDeterministicIds();
  scenario = await runScenario();
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const fileOf = (step: Scenario['steps'][number]) => {
  const signed = step.workdays.map(signTest);
  return signed.length === 1 ? signed[0] : { workdays: signed };
};

describe('contrato cruzado: jornadas firmadas del celular', () => {
  it('la clave de prueba es la del vector del PC ([7; 32])', () => {
    expect(TEST_PUBLIC_KEY_HEX).toBe('ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c');
  });

  it('cada jornada generada pasa el validador del celular y trae los campos nuevos', () => {
    expect(scenario.steps.map(step => step.file)).toEqual([
      '01-ventas', '02-venta-huerfana', '03-devoluciones', '04-edicion-aplicable', '05-edicion-rev1',
      '06-edicion-rev2', '07-ediciones-revision', '08-abono', '12-devolucion-venta-editada', '09-visita-a', '10-visita-b', '11-notas-con-menor-que',
    ]);
    for (const step of scenario.steps) {
      for (const workday of step.workdays) {
        expect(() => validateWorkday(JSON.parse(JSON.stringify(workday))), step.file).not.toThrow();
        expect(workday.source.device_id).toBe('movil-w1');
      }
    }
    const [sales] = scenario.steps[0].workdays;
    const byLocal = (local: number) => sales.sales.find(sale => sale.local_id === local)!;
    // S1: pagado sin método → `declared:false`; S4: método elegido → sin `declared`.
    expect(byLocal(scenario.sales.S1.id).payments).toEqual([{ method: 'cash', amount: 3_000_000, declared: false }]);
    expect(byLocal(scenario.sales.S4.id).payments).toEqual([{ method: 'card', amount: 1_500_000 }]);
    // S2 mixta; S3 toda fiada (sin pagos).
    expect(byLocal(scenario.sales.S2.id).payments).toEqual([{ method: 'cash', amount: 4_000_000, declared: false }]);
    expect(byLocal(scenario.sales.S3.id).payments).toEqual([]);
    expect(sales.creditSales!.map(credit => [credit.saleId, credit.amount]).sort()).toEqual([
      [byLocal(scenario.sales.S2.id).id, 2_000_000], [byLocal(scenario.sales.S3.id).id, 1_000_000],
    ].sort());
    // Devoluciones: regret con atribución, sin venta y atribuidas.
    const returns = scenario.steps[2].workdays[0].returnReports!;
    expect(returns.map(item => `${item.reason}:${item.saleLocalId ?? '-'}`).sort()).toEqual([
      `regret:${scenario.sales.S6.id}`, 'damaged:-', `expired:${scenario.sales.S8.id}`, `damaged:${scenario.sales.S2.id}`,
      'damaged:-',
    ].sort());
    // Ediciones: una por archivo salvo el 07 (tres).
    expect(scenario.steps.map(step => step.workdays.flatMap(day => day.saleEdits ?? []).length)).toEqual([0, 0, 0, 1, 1, 1, 3, 0, 0, 0, 0, 0]);
    expect(scenario.steps[7].workdays[0].creditPayments).toEqual([
      { id: expect.any(String), creditId: scenario.sales.S2.credit!.id, amount: 1_000_000, method: 'cash', paidAt: '2026-12-22T11:00:00-05:00', note: 'Abono en efectivo' },
    ]);
  });

  it('D-01/D-02: un texto con «<» sale con «‹» (el PC rechazaría el informe entero) y las cantidades pasan el tope del PC', () => {
    const reports = scenario.steps[2].workdays[0].returnReports!;
    const item = reports.find(report => report.id === scenario.reports.angleNote)!;
    expect(item.note).toBe('Faltaban ‹ 5 cajas');
    // Escrita en el formulario con «<», la nota sigue siendo válida para el celular.
    const draft = {
      reportDate: item.reportDate, storeId: item.storeId ?? '', storeName: item.storeName, reason: item.reason, note: 'Faltaban < 5 cajas',
      items: item.items, noSale: true,
    };
    expect(validateReturnDraft(draft, '2026-12-23')).toBeNull();
    // Más de 10 000 unidades ya no se puede guardar (el PC rechaza el informe entero con más).
    expect(validateReturnDraft({ ...draft, items: [{ name: 'Chocolatina', quantity: 10_001 }] }, '2026-12-23')).toMatch(/entero mayor que cero/);
    const [credit] = scenario.steps[11].workdays[0].creditSales!;
    expect(credit.note).toBe('Paga ‹ viernes');
    expect(scenario.steps[11].workdays[0].sales[0].observations).toBe('Entregar ‹ mediodía');
    for (const step of scenario.steps) expect(JSON.stringify(step.workdays)).not.toMatch(/[<>]/);
  });

  it('la misma llegada reenviada en otra jornada del mismo día conserva el visit_id (H-06)', () => {
    const [a] = scenario.steps[9].workdays;
    const [b] = scenario.steps[10].workdays;
    expect(a.shift.id).not.toBe(b.shift.id);
    expect(a.visits).toHaveLength(1);
    expect(b.visits).toHaveLength(1);
    expect(a.visits[0].id).toMatch(/^visit-[0-9a-f]{16}$/);
    expect(b.visits[0].id).toBe(a.visits[0].id);
    expect(b.visits[0].arrived_at).toBe('2026-12-23T08:50:00-05:00');
  });

  it('coincide con la copia guardada (o la reescribe con CROSS_FIXTURES_WRITE=1)', () => {
    const targets = [dirPath(HERE)];
    if (process.env.CROSS_FIXTURES_PC_DIR) targets.push(process.env.CROSS_FIXTURES_PC_DIR);
    for (const step of scenario.steps) {
      const text = `${JSON.stringify(fileOf(step), null, 1)}\n`;
      for (const dir of targets) {
        const path = `${dir.replace(/[\\/]$/, '')}/${step.file}.json`;
        if (WRITE) {
          mkdirSync(dir, { recursive: true });
          writeFileSync(path, text);
        } else if (dir === targets[0]) {
          expect(existsSync(path), `falta ${path}: genera con CROSS_FIXTURES_WRITE=1`).toBe(true);
          // Windows puede bajar el archivo con CRLF (core.autocrlf): el contenido es el mismo.
          expect(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), step.file).toBe(text);
        }
      }
    }
  });
});

// ---- F-12: escenario FRACCIONARIO (capacidad `fractionalSales` encendida solo en el contexto de la prueba) ----
const HERE_FRACCION = new URL('./cross-fixtures/movil-a-pc-fraccion/', import.meta.url);

describe('contrato cruzado F-12: jornadas fraccionarias firmadas del celular', () => {
  let fr: ScenarioFraccion;
  beforeAll(async () => {
    vi.restoreAllMocks();
    useDeterministicIds();
    fr = await runScenarioFraccion();
  });

  it('(a) F1: 0,75 de «Caja» con descuento de línea + línea entera + descuento global; importes con lineAmount del celular', () => {
    expect(fr.steps.map(step => step.file)).toEqual(['13-fraccion-ventas', '14-fraccion-devolucion', '15-fraccion-edicion']);
    for (const step of fr.steps) {
      for (const workday of step.workdays) expect(() => validateWorkday(JSON.parse(JSON.stringify(workday))), step.file).not.toThrow();
    }
    const [day] = fr.steps[0].workdays;
    const gross075 = lineAmount(QUESO_PRICE, 750, 0)!; // 333300 × 0,75 = 249975 → $2.500
    expect(gross075).toBe(250_000);
    const f1 = day.sales.find(entry => entry.local_id === fr.sales.F1.id)!;
    expect(f1.items).toEqual([
      expect.objectContaining({ barcode: QUESO, quantity: 0, quantity_milli: 750, unit_price: QUESO_PRICE, discount: 16_700, subtotal: gross075 - 16_700 }),
      expect.objectContaining({ barcode: '7700000000050', quantity: 2, unit_price: 100_000, subtotal: 200_000 }),
    ]);
    expect(f1.items[1]).not.toHaveProperty('quantity_milli');
    expect(f1.subtotal).toBe(gross075 + 200_000);
    expect(f1.discount).toBe(16_700 + 10_000);
    expect(f1.total).toBe(gross075 + 200_000 - 26_700);
    expect(f1.total).toBe(423_300);
    expect(f1.payments).toEqual([{ method: 'cash', amount: 423_300, declared: false }]);
  });

  it('(b) F2: 0,5 pagada en parte con fiado (pagado + fiado = total)', () => {
    const [day] = fr.steps[0].workdays;
    const f2 = day.sales.find(entry => entry.local_id === fr.sales.F2.id)!;
    const gross05 = lineAmount(QUESO_PRICE, 500, 0)!; // 333300 × 0,5 = 166650 → $1.667 (mitad hacia afuera de cero)
    expect(gross05).toBe(166_700);
    expect(f2.items).toEqual([expect.objectContaining({ quantity: 0, quantity_milli: 500, subtotal: gross05 })]);
    expect(f2.total).toBe(gross05);
    expect(f2.payments).toEqual([{ method: 'cash', amount: 66_700, declared: false }]);
    expect(day.creditSales!.map(credit => [credit.saleId, credit.amount])).toEqual([[f2.id, 100_000]]);
    expect(66_700 + 100_000).toBe(f2.total);
  });

  it('(c) devolución de 0,25 de F1: quantity:0 + quantity_milli:250; valor exacto con returnValue', () => {
    const [day] = fr.steps[1].workdays;
    expect(day.returnReports).toHaveLength(1);
    const report = day.returnReports![0];
    expect(report.id).toBe(fr.returnReportId);
    expect(report.items).toEqual([expect.objectContaining({ quantity: 0, quantity_milli: 250 })]);
    expect(report.saleLocalId).toBe(fr.sales.F1.id);
    // Neto de la línea (0,75 → $2.500 − $167 = $2.333) × 0,25 / 0,75 = $777,67 → $778.
    const net = lineAmount(QUESO_PRICE, 750, 0)! - 16_700;
    expect(net).toBe(233_300);
    expect(returnValue(net, 750, 0, 250, 0)).toEqual({ amount: 77_800 });
  });

  it('(d) edición de F3 (ya enviada): 0,5 → 0,75 con quantity:0 + quantity_milli:750 y Δ de importe', () => {
    const [day] = fr.steps[2].workdays;
    expect(day.saleEdits).toHaveLength(1);
    const edit = day.saleEdits![0];
    expect(edit.sale.items).toEqual([expect.objectContaining({ barcode: QUESO, quantity: 0, quantity_milli: 750, subtotal: 250_000 })]);
    expect(edit.sale.total).toBe(250_000);
    expect(fr.f3Edited.total - fr.sales.F3.total).toBe(83_300); // +$833
  });

  it('stock restante: 10 − (0,75 + 0,5 + 0,75) = 8,0 de «Caja» (la devolución la repone el PC al validar); chocolatinas 198', async () => {
    const products = await fr.db.listProducts();
    const queso = products.find(product => product.barcode === QUESO)!;
    expect(queso.stock_milli).toBe(QUESO_STOCK_MILLI - 750 - 500 - 750);
    expect(queso.stock_milli).toBe(8_000);
    expect(products.find(product => product.barcode === '7700000000050')!.stock).toBe(CHO_STOCK - 2);
    expect(QTY_SCALE).toBe(1000);
  });

  it('coincide con la copia guardada (o la reescribe con CROSS_FIXTURES_WRITE=1)', () => {
    const targets = [dirPath(HERE_FRACCION)];
    if (process.env.CROSS_FIXTURES_PC_DIR_FRACCION) targets.push(process.env.CROSS_FIXTURES_PC_DIR_FRACCION);
    for (const step of fr.steps) {
      const text = `${JSON.stringify(fileOf(step), null, 1)}\n`;
      for (const dir of targets) {
        const path = `${dir.replace(/[\\/]$/, '')}/${step.file}.json`;
        if (WRITE) {
          mkdirSync(dir, { recursive: true });
          writeFileSync(path, text);
        } else if (dir === targets[0]) {
          expect(existsSync(path), `falta ${path}: genera con CROSS_FIXTURES_WRITE=1`).toBe(true);
          expect(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), step.file).toBe(text);
        }
      }
    }
  });
});
