/**
 * M6: celular → PC, días en LOTES. Genera con el código real del celular las jornadas firmadas de un día de 346 ventas
 * (`crossScenarioLotes.ts`) y las guarda en `cross-fixtures/movil-a-pc-lotes/` (y, con `CROSS_FIXTURES_PC_DIR`, en
 * `<PC>/lotes/`). Las importa `src-tauri/tests/cross_contract_lotes.rs`.
 *
 *   CROSS_FIXTURES_WRITE=1 CROSS_FIXTURES_PC_DIR=../wt-pc-m6/src-tauri/tests/data/cross npx vitest run src/test/crossContract.lotes.generate.test.ts
 */
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { validateWorkday } from '../utils/workday';
import { EXPORT_ID_PATTERN } from '../utils/relayClient';
import { signTest, useDeterministicIds } from './crossScenario';
import { BATCH_SALES, localOf, runLotesScenario, type LotesScenario } from './crossScenarioLotes';

declare const process: { env: Record<string, string | undefined> };

const HERE = new URL('./cross-fixtures/movil-a-pc-lotes/', import.meta.url);
const dirPath = (url: URL) => decodeURIComponent(url.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const WRITE = process.env.CROSS_FIXTURES_WRITE === '1';

let scenario: LotesScenario;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  useDeterministicIds();
  scenario = await runLotesScenario();
}, 120_000);
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('contrato cruzado: un día de 346 ventas en lotes', () => {
  it('cierre 1 suelto + cierre 2 en 3 lotes (150/150/40) con ids -p2/-p3 válidos', () => {
    expect(scenario.steps.map(step => step.file)).toEqual(['00-previo', '01-lote-1', '02-lote-2', '03-lote-3', '04-vieja']);
    const lots = scenario.steps.slice(1, 4).map(step => step.workdays[0]);
    expect(lots.map(day => day.sales.length)).toEqual([150, 150, 40]);
    const [base] = [lots[0].shift.id];
    expect(lots.map(day => day.shift.id)).toEqual([base, `${base}-p2`, `${base}-p3`]);
    expect(lots.map(day => day.export_id)).toEqual(lots.map(day => `exp-${day.shift.id}`));
    for (const day of lots) {
      expect(EXPORT_ID_PATTERN.test(day.export_id)).toBe(true);
      expect(() => validateWorkday(JSON.parse(JSON.stringify(day)))).not.toThrow();
    }
    for (const step of scenario.steps) for (const day of step.workdays) expect(() => validateWorkday(JSON.parse(JSON.stringify(day)))).not.toThrow();
    // Invoice con `-P2-`/`-P3-` en los lotes siguientes.
    expect(lots[1].sales[0].invoice).toMatch(/-P2-/);
    expect(lots[2].sales[0].invoice).toMatch(/-P3-/);
    expect(lots[0].sales[0].invoice).not.toMatch(/-P\d-/);
    const locals = lots.flatMap(day => day.sales.map(sale => sale.local_id as number));
    expect(locals).toEqual(Array.from({ length: BATCH_SALES }, (_, i) => localOf(i + 1)));
  });

  it('informe, edición pendiente y abono del fiado previo viajan solo en el último lote; cada abono en el lote de su fiado', () => {
    const [, l1, l2, l3] = scenario.steps.slice(0, 4).map(step => step.workdays[0]);
    expect([l1, l2].every(day => !day.returnReports && !day.saleEdits)).toBe(true);
    expect(l3.returnReports!.map(report => report.id)).toEqual([scenario.reportId]);
    expect(l3.returnReports![0].saleLocalId).toBe(localOf(20));
    expect(l3.returnReports![0].storeId).toBe('TDA:13');
    expect(l3.saleEdits!.map(edit => edit.id)).toEqual([scenario.editId]);
    const pays = (day: typeof l1) => (day.creditPayments ?? []).map(payment => payment.amount);
    expect(pays(l1)).toEqual([200_000]);
    expect(pays(l2)).toEqual([100_000, 50_000]);
    expect(pays(l3).sort()).toEqual([100_000, 300_000]); // 300 000 = fiado del lote 3; 100 000 = fiado del cierre previo
    expect(l1.creditSales!.map(credit => credit.amount)).toEqual([600_000]);
    expect(l2.creditSales!.map(credit => credit.amount)).toEqual([600_000]);
    expect(l3.creditSales!.map(credit => credit.amount)).toEqual([300_000]);
    // La edición en línea de la venta 40 viaja con su venta, en el lote 1.
    expect(l1.sales.find(sale => sale.local_id === localOf(40))!.edit).toBeTruthy();
  });

  it('la visita de cada tienda tiene el mismo id en los 4 archivos (H-06)', () => {
    const days = scenario.steps.slice(0, 4).map(step => step.workdays[0]);
    const ids = new Map<string, Set<string>>();
    for (const day of days) for (const visit of day.visits) {
      ids.set(visit.customer_key as string, (ids.get(visit.customer_key as string) ?? new Set()).add(visit.id));
    }
    expect([...ids.keys()].sort()).toEqual(['TDA:12', 'TDA:13']);
    for (const set of ids.values()) expect(set.size).toBe(1);
  });

  it('coincide con la copia guardada (o la reescribe con CROSS_FIXTURES_WRITE=1)', () => {
    const targets = [dirPath(HERE)];
    if (process.env.CROSS_FIXTURES_PC_DIR) targets.push(`${process.env.CROSS_FIXTURES_PC_DIR.replace(/[\\/]$/, '')}/lotes`);
    for (const step of scenario.steps) {
      const text = `${JSON.stringify(signTest(step.workdays[0]), null, 1)}\n`;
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
