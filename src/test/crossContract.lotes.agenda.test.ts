/**
 * M6 (H-09): PC → celular. `inventario-lotes-*.json` (en `cross-fixtures/pc-a-movil/`) los PUBLICÓ el código real del PC
 * (`cross_contract_lotes.rs` con `CROSS_FIXTURES_OUT`) después de importar los 5 archivos de `movil-a-pc-lotes/`:
 *  - `sin-marca`: las 5 jornadas dentro de la ventana de 120 días → sin `applied_before` (idéntico a un PC viejo).
 *  - `con-marca`: la jornada `04-vieja` (venta del 1-mar-2026) recibida hace 200 días → sale de `applied_shift_ids` y aparece
 *    `applied_before` = hoy − 120 días (el día en que se generó la fixture); las otras 4 jornadas siguen listadas.
 * El celular (parser y SQLite reales) debe tratar como aplicada toda jornada suya anterior a `applied_before`.
 */
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseInventorySnapshot } from '../utils/mobileWorkday';
import { GOM, useDeterministicIds } from './crossScenario';
import { runLotesScenario, type LotesScenario } from './crossScenarioLotes';

const DIR = new URL('./cross-fixtures/pc-a-movil/', import.meta.url);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, DIR), 'utf8') as string);

let scenario: LotesScenario;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  useDeterministicIds();
  scenario = await runLotesScenario();
}, 120_000);
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/**
 * Existencias con las 5 jornadas aplicadas por el PC. No es exactamente el stock del PC: la edición de la venta L3 viajó
 * en `saleEdits` y sin la decisión del PC (`agenda.json`) el celular sigue restando su Δ; eso no cambia de un caso a otro.
 */
async function baseline() {
  await scenario.db.applyInventory(read('inventario-lotes-sin-marca.json'));
  return stockOf();
}
const stockOf = async () => (await scenario.db.listProducts()).find(product => product.barcode === GOM)!.stock;
const pending = async () => (await scenario.db.unconfirmedExports()).map(day => day.shift.id);
const shiftIds = () => scenario.steps.map(step => step.workdays[0].shift.id);
/** `04-vieja`: la venta del 1-mar-2026. */
const oldShift = () => shiftIds()[4];

describe('PC → celular: inventario real con y sin applied_before', () => {
  it('el parser real lee los dos archivos: sin el campo (PC viejo) y con una fecha válida', () => {
    const without = parseInventorySnapshot(read('inventario-lotes-sin-marca.json'));
    const withMark = parseInventorySnapshot(read('inventario-lotes-con-marca.json'));
    expect('applied_before' in without).toBe(false);
    expect(withMark.applied_before).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(oldShift()).toMatch(/^shift-w1-20260301-20260301/);
    expect(without.applied_shift_ids).toEqual(shiftIds());
    // El PC lista las jornadas y los lotes con el MISMO id que generó el celular (con su sufijo -p2/-p3); la vieja quedó fuera.
    expect(withMark.applied_shift_ids).toEqual(shiftIds().slice(0, 4));
    expect(withMark.applied_shift_ids[2]).toMatch(/-p2$/);
    expect(withMark.applied_shift_ids[3]).toMatch(/-p3$/);
    expect(withMark.applied_before! > '2026-03-01').toBe(true);
  });

  it('sin la marca (PC viejo): la jornada vieja que el PC no lista sigue pendiente y resta; nada más queda pendiente', async () => {
    const inventory = read('inventario-lotes-sin-marca.json');
    const base = await baseline();
    expect(await pending()).toEqual([]); // el PC las lista todas
    // Quitamos la vieja de la lista, como hace el PC al sacarla de la ventana, pero SIN la marca (comportamiento actual).
    await scenario.db.applyInventory({ ...inventory, applied_shift_ids: shiftIds().slice(0, 4) });
    expect(await pending()).toEqual([oldShift()]);
    expect(await stockOf()).toBe(base - 1);
  });

  it('con la marca: la jornada vieja ya está aplicada (no resta, no se reenvía, sale confirmada)', async () => {
    const base = await baseline();
    await scenario.db.applyInventory(read('inventario-lotes-con-marca.json'));
    expect(await pending()).toEqual([]);
    expect(await stockOf()).toBe(base);
    const page = await scenario.db.listExports({ page: 1, pageSize: 50 });
    expect(page.items.map(item => item.confirmed)).toEqual(page.items.map(() => true));
    expect(page.items.map(item => item.exportId).sort()).toEqual(shiftIds().map(id => `exp-${id}`).sort());
  });
});
