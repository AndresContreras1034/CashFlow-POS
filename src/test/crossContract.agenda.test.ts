/**
 * M5 (B): PC → celular. Los `agenda.json` e inventarios de `cross-fixtures/pc-a-movil/` los PUBLICÓ el código real
 * del PC (`wt-pc-m5/src-tauri/tests/cross_contract_phone.rs`, con `CROSS_FIXTURES_OUT`) después de importar las
 * jornadas de `movil-a-pc/`. Aquí el parser real del celular (`parseAgenda`, `parseInventorySnapshot`) los lee y el
 * código real que aplica la agenda (`applyAgendaDecisions`) cambia el estado local de un celular reconstruido con
 * el mismo escenario (base SQLite real, ids deterministas).
 */
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyAgendaDecisions } from '../db/agendaApply';
import { parseAgenda } from '../utils/agenda';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { reportBadge, rejectionText, wasRejectedOnImport } from '../utils/returnReports';
import { runScenario, useDeterministicIds, type Scenario } from './crossScenario';

/** Lo que el PC publica HOY: el relé automático va encendido por defecto; la venta fraccionada sigue apagada. */
const PC_PUBLISHES = { ...ALL_CAPABILITIES, relayAutoLink: true };
const DIR = new URL('./cross-fixtures/pc-a-movil/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DIR), 'utf8') as string;
const idOf = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;

let scenario: Scenario;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  useDeterministicIds();
  scenario = await runScenario();
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** Lo que hace el celular al recibir los archivos del PC: leer la agenda, aplicarla y cargar el inventario. */
async function receive(stage: string) {
  const { db } = scenario;
  const { agenda } = parseAgenda(read(`agenda-${stage}.json`), 'w1');
  const applied = await applyAgendaDecisions(db, agenda);
  await db.applyInventory(JSON.parse(read(`inventario-${stage}.json`)));
  return { agenda, applied };
}
const stockOf = async (barcode: string) => (await scenario.db.listProducts()).find(product => product.barcode === barcode)!.stock;
const editOf = async (name: string, sale: string) => {
  const edits = await scenario.db.listSaleEdits([scenario.sales[sale].id]);
  return edits.find(edit => edit.id === scenario.edits[name])!;
};
const report = async (id: string) => (await scenario.db.listReturnReports('w1')).find(item => item.id === id)!;

describe('PC → celular: el parser real lee lo que el PC publica y el estado local cambia como debe', () => {
  it('antes de recibir nada: ninguna edición enviada tiene respuesta («sin entrada = sin respuesta, no applied»)', async () => {
    for (const [name, sale] of [['S5-r1', 'S5'], ['S4-r1', 'S4'], ['S4-r2', 'S4'], ['S7-r1', 'S7'], ['S8-r1', 'S8']] as const) {
      expect((await editOf(name, sale)).decision).toBeUndefined();
    }
    // Capacidades: PC viejo/sin noticias = todo apagado en un celular recién instalado (el escenario las enciende a mano).
    expect((await scenario.db.getCapabilities()).capabilities).toEqual(ALL_CAPABILITIES);
  });

  it('etapa 1: aplicada, superada, rechazos al importar (origin:import) y capacidades', async () => {
    const { agenda, applied } = await receive('1-aplicadas');
    expect(agenda.capabilities).toEqual(PC_PUBLISHES);
    expect(agenda.saleEditDecisions!.map(item => [item.status, item.saleLocalId, item.revision]).sort()).toEqual([
      ['applied', scenario.sales.S4.id, 2], ['applied', scenario.sales.S5.id, 1], ['superseded', scenario.sales.S4.id, 1],
    ].sort());
    expect(applied.editsChanged).toBe(3);

    expect((await editOf('S5-r1', 'S5')).decision).toBe('applied');
    expect((await editOf('S4-r2', 'S4')).decision).toBe('applied');
    expect((await editOf('S4-r1', 'S4')).decision).toBe('superseded');
    // Sin entrada para las demás: siguen «pendientes sin respuesta».
    expect((await editOf('S7-r1', 'S7')).decision).toBeUndefined();

    // El PC rechazó al recibir el informe con «<» (apk anterior): el celular lo muestra como rechazado por el PC.
    const rejected = await report(idOf(5));
    expect(rejected).toMatchObject({ validationStatus: 'rejected', validationOrigin: 'import', acceptedQty: 0 });
    expect(wasRejectedOnImport(rejected)).toBe(true);
    expect(reportBadge(rejected)).toBe('rejected');
    expect(rejectionText(rejected)).toMatch(/^Rechazado por el PC al recibirlo: .*levanta uno nuevo\.$/);
    expect(rejected.validationNote).toMatch(/HTML|caracteres/);
    // Los informes que el PC aún no decidió siguen pendientes.
    expect((await report(idOf(1))).validationStatus).toBeUndefined();
  });

  it('etapa 1: el stock del celular = inventario del PC − lo que el PC aún no descontó + lo que sigue pendiente de edición', async () => {
    // PC: gomitas 139, chocolatinas 190 (ver las pruebas del PC). El celular resta sus ventas sin recibir
    // (S10, S11, S12, S8) y devuelve el Δ de las ediciones sin respuesta (S7: +7 gomitas; S8: +1 chocolatina).
    expect(await stockOf('7700000000043')).toBe(139 - 1 + 7);
    expect(await stockOf('7700000000050')).toBe(190 - 6 - 2 - 4 + 1);
  });

  it('etapa 2: en revisión y huérfana siguen restando; devoluciones validadas con venta, ajuste y dinero', async () => {
    const { agenda } = await receive('2-en-revision');
    const status = (name: string, sale: string) => editOf(name, sale).then(edit => [edit.decision, Boolean(edit.decisionNote)]);
    expect(await status('S7-r1', 'S7')).toEqual(['en_revision', true]);
    expect(await status('S9-r1', 'S9')).toEqual(['en_revision', true]);
    expect(await status('S8-r1', 'S8')).toEqual(['orphan', true]);
    expect(agenda.saleEditDecisions).toHaveLength(6);

    const regret = await report(idOf(1));
    expect(regret).toMatchObject({ validationStatus: 'accepted', acceptedQty: 2, link: 'linked', linkedSaleLocalId: scenario.sales.S6.id, moneyReturned: true });
    expect(regret.saleLocalId).toBe(scenario.sales.S6.id);
    expect(await report(idOf(4))).toMatchObject({ validationStatus: 'adjusted', acceptedQty: 3, link: 'linked', linkedSaleLocalId: scenario.sales.S2.id, validationNote: 'Una estaba abierta' });
    const byAdmin = await report(idOf(2));
    expect(byAdmin).toMatchObject({ validationStatus: 'rejected', validationNote: 'No la recibimos' });
    expect(wasRejectedOnImport(byAdmin)).toBe(false);
    expect(rejectionText(byAdmin)).toBe('Rechazado: No la recibimos');
    expect('moneyReturned' in (await report(idOf(4)))).toBe(false);

    // PC: gomitas 144 (S7 sigue en 10). El celular: −S10 (1) + Δ pendiente de S7 (+7).
    expect(await stockOf('7700000000043')).toBe(144 - 1 + 7);
  });

  it('etapa 3: aplicada por el administrador (deja de restar), rechazada (queda) y en revisión (sigue)', async () => {
    await receive('3-decididas');
    expect((await editOf('S7-r1', 'S7')).decision).toBe('applied');
    const rejected = await editOf('S9-r1', 'S9');
    expect(rejected).toMatchObject({ decision: 'rejected', decisionNote: 'Rechazada por el administrador: No la acordamos' });
    expect((await editOf('S8-r1', 'S8')).decision).toBe('en_revision');
    expect(await report(idOf(3))).toMatchObject({ validationStatus: 'accepted', link: 'linked', linkedSaleLocalId: scenario.sales.S8.id });
    // PC: gomitas 150, chocolatinas 184. Celular: S7 aplicada → ya no suma +7; no hay más ventas sin recibir de gomitas.
    expect(await stockOf('7700000000043')).toBe(150);
    // Chocolatinas: −S12 (4, su jornada 11 no se importó) y la edición de S8 sigue en revisión (+1).
    expect(await stockOf('7700000000050')).toBe(184 - 4 + 1);
  });

  it('un archivo más viejo no deshace lo ya decidido ni apaga capacidades', async () => {
    const { agenda } = parseAgenda(read('agenda-1-aplicadas.json'), 'w1');
    const again = await applyAgendaDecisions(scenario.db, agenda);
    expect(again.editsChanged).toBe(0);
    expect(again.returnsChanged).toBe(0);
    expect((await editOf('S7-r1', 'S7')).decision).toBe('applied');
    expect((await report(idOf(1))).moneyReturned).toBe(true);
  });

  it('el estado final no cambia si llega dos veces el mismo archivo (idempotente)', async () => {
    const { agenda } = parseAgenda(read('agenda-3-decididas.json'), 'w1');
    const first = await applyAgendaDecisions(scenario.db, agenda);
    const second = await applyAgendaDecisions(scenario.db, agenda);
    expect([first.editsChanged, first.returnsChanged, second.editsChanged, second.returnsChanged]).toEqual([0, 0, 0, 0]);
  });
});
