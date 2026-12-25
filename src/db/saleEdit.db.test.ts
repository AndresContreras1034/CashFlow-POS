// Corre contra un SQLite real: el que trae Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import type { SaleDetail } from '../types';
import { validateWorkday } from '../utils/workday';
import { MAX_EDITS_PER_WORKDAY } from '../utils/saleEdit';
import type { ReturnReportRecord } from '../utils/returnReports';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { openMobileDb, type SqlDb } from './mobileDb';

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
const inventory = (stock: number, applied: string[] = []) => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: applied,
  products: [
    { barcode: BARCODE, name: 'Gomitas Trululu 80 g', stock, price: PRICE },
    { barcode: '7700000000050', name: 'Chocolatina', stock: 50, price: 100000 },
  ],
});

type Db = Awaited<ReturnType<typeof openMobileDb>>;
let sql: SqlDb;
let db: Db;
let variant: number;
let other: number;

const stockOf = async (id: number) => (await db.listProducts()).find(product => product.id === id)!.stock;
const sell = async (quantity: number, key = `k${Math.random()}`): Promise<SaleDetail> => db.createSale({
  idempotency_key: key, items: [{ variant_id: variant, quantity }],
  payments: [{ method: 'cash', amount: PRICE * quantity }], created_by: worker.name,
}, STORE);
const NOW = new Date(); // las ventas de la prueba son de hoy
// Cada cierre en un minuto distinto: el id de la jornada lleva la hora del cierre.
let tick = 0;
const close = () => db.closeWorkday(worker, [], MOCK_STORES, new Date(NOW.getTime() + (tick += 1) * 60_000));

beforeEach(async () => {
  tick = 0;
  sql = memoryDb();
  db = await openMobileDb(sql);
  await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
  await db.applyInventory(inventory(10));
  const products = await db.listProducts();
  variant = products.find(product => product.barcode === BARCODE)!.id;
  other = products.find(product => product.barcode !== BARCODE)!.id;
});

describe('editar una venta que NO se ha enviado (camino 1)', () => {
  it('edita en el sitio: revisión 1, original, bloque edit y stock correcto', async () => {
    const sale = await sell(2);
    expect(await stockOf(variant)).toBe(8);
    const edited = await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error', note: 'Eran 3' }, worker.id);
    expect(edited).toMatchObject({ revision: 1, total: PRICE * 3, store_id: STORE });
    expect(edited.original).toMatchObject({ total: PRICE * 2, paid: PRICE * 2, credit: 0 });
    expect(edited.edit).toMatchObject({ revision: 1, reason: 'error', note: 'Eran 3', previous: { total: PRICE * 2 } });
    expect(await stockOf(variant)).toBe(7); // una sola vez: sin Δ doble
    const [row] = await db.listSaleEdits([sale.id]);
    expect(row).toMatchObject({ revision: 1, sentExportId: 'inline', stockDelta: { [variant]: 1 } });
    expect(await db.pendingSaleEdits()).toEqual([]); // no viaja como saleEdits

    const [day] = await close();
    expect(day.sales[0]).toMatchObject({ local_id: sale.id, total: PRICE * 3, edit: { revision: 1, previous: { total: PRICE * 2 } } });
    expect('saleEdits' in day).toBe(false);
    expect(validateWorkday(JSON.parse(JSON.stringify(day)))).toBeTruthy();
  });

  it('doble edición: revisión 2 y previous sigue siendo la revisión 0; máximo 5', async () => {
    const sale = await sell(2);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error' }, worker.id);
    const second = await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 4 }], reason: 'discount' }, worker.id);
    expect(second.revision).toBe(2);
    expect(second.edit).toMatchObject({ revision: 2, reason: 'discount', previous: { total: PRICE * 2 } });
    for (const quantity of [5, 6, 7]) {
      await db.editSale(sale.id, { items: [{ variant_id: variant, quantity }], reason: 'error' }, worker.id);
    }
    await expect(db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 8 }], reason: 'error' }, worker.id)).rejects.toThrow('máximo');
    expect(await stockOf(variant)).toBe(3);
  });

  it('quitar y añadir línea; no se puede dejar sin productos ni editar una venta anulada', async () => {
    const sale = await sell(2);
    const edited = await db.editSale(sale.id, { items: [{ variant_id: other, quantity: 2 }], reason: 'error' }, worker.id);
    expect(edited.items).toHaveLength(1);
    expect(edited.total).toBe(200000);
    expect(await stockOf(variant)).toBe(10); // la línea quitada devuelve su stock
    expect(await stockOf(other)).toBe(48);
    await expect(db.editSale(sale.id, { items: [], reason: 'error' }, worker.id)).rejects.toThrow('al menos un producto');
    const anulada = await sell(1);
    await db.voidSale(anulada.id, { target_status: 'cancelled', reason: 'x' });
    await expect(db.editSale(anulada.id, { items: [{ variant_id: variant, quantity: 2 }], reason: 'error' }, worker.id)).rejects.toThrow('anulada');
  });

  it('subir cantidad sin stock exige confirmar; sin cambios no se guarda', async () => {
    const sale = await sell(2);
    await expect(db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 20 }], reason: 'error' }, worker.id)).rejects.toThrow('Stock insuficiente');
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 20 }], reason: 'error', allow_oversell: true }, worker.id);
    expect(await stockOf(variant)).toBe(-10);
    await expect(db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 20 }], reason: 'error' }, worker.id)).rejects.toThrow('No hay cambios');
  });

  it('devoluciones: no baja de lo devuelto, ni quitando la línea', async () => {
    const sale = await sell(3);
    const report: ReturnReportRecord = {
      id: 'r1', workerId: 'w1', createdAt: NOW.toISOString(), reportDate: '2026-12-22', storeId: STORE, storeName: 'T',
      reason: 'damaged', items: [{ productId: BARCODE, name: 'Gomitas', quantity: 2 }], saleLocalId: sale.id, sentExportId: null,
    };
    await db.saveReturnReport(report);
    await expect(db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 1 }], reason: 'error' }, worker.id)).rejects.toThrow('devuelto');
    await expect(db.editSale(sale.id, { items: [{ variant_id: other, quantity: 1 }], reason: 'error' }, worker.id)).rejects.toThrow('devuelto');
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 2 }], reason: 'error' }, worker.id);
    // Si el PC rechazó la devolución, ya no cuenta.
    await db.applyReturnValidations([{ reportId: 'r1', status: 'rejected', acceptedQty: 0, at: '2026-12-23T00:00:00Z' }]);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 1 }], reason: 'error' }, worker.id);
  });
});

describe('editar una venta YA enviada (camino 2)', () => {
  it('guarda saleEdits con la venta completa, saleCreatedAt/saleTotal y viaja una sola vez', async () => {
    const sale = await sell(2);
    const [first] = await close();
    const shift1 = first.shift.id;
    // El PC recibió la jornada y descontó la venta.
    await db.applyInventory(inventory(8, [shift1]));
    expect(await stockOf(variant)).toBe(8);

    const edited = await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 1 }], reason: 'error', note: 'Eran 4' }, worker.id, NOW);
    expect(edited).toMatchObject({ revision: 1, total: PRICE });
    expect(edited.edit).toBeUndefined();
    expect(await stockOf(variant)).toBe(9); // Δ −1 devuelve una unidad
    const [pending] = await db.pendingSaleEdits();
    expect(pending).toMatchObject({
      saleId: sale.id, revision: 1, saleCreatedAt: sale.created_at, saleTotal: PRICE * 2, sentExportId: null,
      previous: { total: PRICE * 2 }, stockDelta: { [variant]: -1 },
    });

    const days = await close();
    const day = days.find(item => item.saleEdits)!;
    expect(day.saleEdits).toHaveLength(1);
    expect(day.saleEdits![0]).toMatchObject({
      localId: sale.id, baseRevision: 0, revision: 1, reason: 'error', note: 'Eran 4', saleTotal: PRICE * 2,
      sale: { total: PRICE, items: [{ barcode: BARCODE, quantity: 1, unit_price: PRICE }], payments: [{ method: 'cash', amount: PRICE }] },
      credit: null,
    });
    expect(day.sales).toEqual([]);
    expect(validateWorkday(JSON.parse(JSON.stringify(day)))).toBeTruthy();
    expect(await db.pendingSaleEdits()).toEqual([]);
    expect((await db.listSaleEdits([sale.id]))[0].sentExportId).toBe(day.export_id);
  });

  it('saleTotal es el que conoce el PC aunque se editara antes de enviar, y la segunda edición lo conserva', async () => {
    const sale = await sell(2);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error' }, worker.id); // camino 1
    await close();
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 2 }], reason: 'error' }, worker.id, NOW);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 1 }], reason: 'error' }, worker.id, NOW);
    const edits = await db.pendingSaleEdits();
    expect(edits.map(edit => [edit.revision, edit.saleTotal])).toEqual([[2, PRICE * 3], [3, PRICE * 3]]);
    expect(edits[0].previous.total).toBe(PRICE * 3);
    expect(edits[1].previous.total).toBe(PRICE * 2);
  });

  it('stock: edición pendiente y tras rechazo del PC (Δ sigue restando) y tras aplicarla', async () => {
    const sale = await sell(2);
    const [first] = await close();
    await db.applyInventory(inventory(8, [first.shift.id]));
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 4 }], reason: 'error' }, worker.id, NOW); // Δ +2
    expect(await stockOf(variant)).toBe(6);
    const [second] = (await close()).filter(day => day.saleEdits);
    const edit = second.saleEdits![0];
    // Mientras el PC no recibió la jornada de la edición, sigue restando.
    await db.applyInventory(inventory(8, [first.shift.id]));
    expect(await stockOf(variant)).toBe(6);
    // El PC recibió la jornada y rechazó la edición: no movió stock → Δ sigue (el cambio local no se deshace).
    await db.applyInventory(inventory(8, [first.shift.id, second.shift.id]));
    expect(await db.applySaleEditDecisions([{ editId: edit.id, saleLocalId: sale.id, revision: 1, status: 'rejected', note: 'No cuadra', at: '2026-12-24T12:00:00Z' }])).toBe(1);
    expect(await stockOf(variant)).toBe(6);
    expect((await db.listSaleEdits([sale.id]))[0]).toMatchObject({ decision: 'rejected', decisionNote: 'No cuadra' });
    // Si luego la aplica (administrador), el PC ya descontó: el Δ deja de restar.
    await db.applySaleEditDecisions([{ editId: edit.id, saleLocalId: sale.id, revision: 1, status: 'applied', at: '2026-12-25T12:00:00Z' }]);
    await db.applyInventory(inventory(6, [first.shift.id, second.shift.id]));
    expect(await stockOf(variant)).toBe(6);
  });

  it('una edición aplicada recibida (jornada aplicada) no resta dos veces; en revisión sí sigue restando', async () => {
    const sale = await sell(2);
    const [first] = await close();
    await db.applyInventory(inventory(8, [first.shift.id]));
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 3 }], reason: 'error' }, worker.id, NOW);
    const [second] = (await close()).filter(day => day.saleEdits);
    const editId = second.saleEdits![0].id;
    await db.applySaleEditDecisions([{ editId, saleLocalId: sale.id, revision: 1, status: 'en_revision', at: '2026-12-24T12:00:00Z' }]);
    await db.applyInventory(inventory(8, [first.shift.id, second.shift.id]));
    expect(await stockOf(variant)).toBe(7); // el PC no la tocó: sigue restando
    await db.applySaleEditDecisions([{ editId, saleLocalId: sale.id, revision: 1, status: 'applied', at: '2026-12-25T12:00:00Z' }]);
    await db.applyInventory(inventory(7, [first.shift.id, second.shift.id]));
    expect(await stockOf(variant)).toBe(7);
  });

  it('rechazada y luego corregida con otra edición: el Δ del rechazo no se arrastra', async () => {
    const sale = await sell(2);
    const [first] = await close();
    await db.applyInventory(inventory(8, [first.shift.id]));
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 4 }], reason: 'error' }, worker.id, NOW);
    const [second] = (await close()).filter(day => day.saleEdits);
    await db.applySaleEditDecisions([{ editId: second.saleEdits![0].id, saleLocalId: sale.id, revision: 1, status: 'rejected', at: '2026-12-24T12:00:00Z' }]);
    await db.applyInventory(inventory(8, [first.shift.id, second.shift.id]));
    // Vuelve a 2 unidades (como el PC la tiene): Δ −2.
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 2 }], reason: 'error' }, worker.id, NOW);
    expect(await stockOf(variant)).toBe(8 + 2 - 2); // +2 (rechazada) y −2 (corrección) = 0 neto
    const [third] = (await close()).filter(day => day.saleEdits);
    await db.applySaleEditDecisions([{ editId: third.saleEdits![0].id, saleLocalId: sale.id, revision: 2, status: 'applied', at: '2026-12-26T12:00:00Z' }]);
    await db.applyInventory(inventory(8, [first.shift.id, second.shift.id, third.shift.id]));
    expect(await stockOf(variant)).toBe(8);
  });

  it('decisiones idempotentes: repetir no cambia nada; una más vieja no pisa; id desconocido se ignora', async () => {
    const sale = await sell(2);
    await close();
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 1 }], reason: 'error' }, worker.id, NOW);
    const [edit] = await db.pendingSaleEdits();
    const decision = { editId: edit.id, saleLocalId: sale.id, revision: 1, status: 'applied' as const, note: 'ok', at: '2026-12-24T12:00:00Z' };
    expect(await db.applySaleEditDecisions([decision, { ...decision, editId: 'no-existe' }])).toBe(1);
    expect(await db.applySaleEditDecisions([decision])).toBe(0);
    expect(await db.applySaleEditDecisions([{ ...decision, status: 'rejected', at: '2026-12-20T12:00:00Z' }])).toBe(0);
    expect((await db.listSaleEdits([sale.id]))[0]).toMatchObject({ decision: 'applied', decisionNote: 'ok', decidedAt: '2026-12-24T12:00:00Z' });
    expect(await db.applySaleEditDecisions([{ ...decision, status: 'rejected', at: '2026-12-25T12:00:00Z', note: 'luego' }])).toBe(1);
    expect((await db.listSaleEdits([sale.id]))[0]).toMatchObject({ decision: 'rejected', decisionNote: 'luego' });
  });

  it('fiado: editar una venta enviada a mixta lleva el fiado con id estable', async () => {
    const sale = await sell(2);
    const dueDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    await close();
    await db.editSale(sale.id, {
      items: [{ variant_id: variant, quantity: 2 }], paid_amount: 340000, credit: { amount: 500000, due_date: dueDate }, reason: 'payment',
    }, worker.id, NOW);
    const [day] = (await close()).filter(item => item.saleEdits);
    expect(day.saleEdits![0]).toMatchObject({
      sale: { total: PRICE * 2, payments: [{ method: 'cash', amount: 340000 }] },
      credit: { amount: 500000, dueDate },
    });
    expect(day.saleEdits![0].credit!.id).toMatch(/\S/);
  });

  it('límite: 100 ediciones por jornada', async () => {
    const sale = await sell(2);
    await close();
    const row = (i: number) => [
      `e${i}`, sale.id, 'w1', i + 1, NOW.toISOString(), 'error', null, '{"total":1,"discount":0,"notes":null,"paid":1,"credit":0,"items":[]}',
      '{"sale":{},"credit":null}', '{}', null,
    ];
    for (let i = 0; i < MAX_EDITS_PER_WORKDAY; i += 1) {
      await sql.execute(
        `INSERT INTO sale_edits (id, sale_id, worker_id, revision, edited_at, reason, note, previous, current, stock_delta, sent_export_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, row(i),
      );
    }
    await expect(db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 1 }], reason: 'error' }, worker.id, NOW)).rejects.toThrow('Máximo 100');
    // Otro día sí se puede.
    const tomorrow = new Date(NOW.getTime() + 2 * 86_400_000);
    await db.editSale(sale.id, { items: [{ variant_id: variant, quantity: 1 }], reason: 'error' }, worker.id, tomorrow);
  });
});
