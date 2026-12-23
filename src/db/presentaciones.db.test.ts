// Cruce de stock entre un producto base y sus presentaciones (caja, media caja…).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { parseInventorySnapshot } from '../utils/mobileWorkday';
import { openMobileDb, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return {
    execute: async (query, values) => run(query, values),
    select: async <T>(query: string, values?: unknown[]) => run(query, values) as T,
  };
}

const snapshot = (products: unknown[]) => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-09', applied_shift_ids: [], products,
});
const UNIT = { barcode: 'U', name: 'Unidad', stock: 100, price: 1000 };
const BOX = { barcode: 'C', name: 'Caja', stock: 10, price: 9000, base_barcode: 'U', units: 10 };
const HALF = { barcode: 'M', name: 'Media caja', stock: 20, price: 4800, base_barcode: 'U', units: 5 };

describe('presentaciones: cruce de stock', () => {
  let db: Awaited<ReturnType<typeof openMobileDb>>;
  beforeEach(async () => { db = await openMobileDb(memoryDb()); });

  const load = (products: unknown[]) => db.applyInventory(snapshot(products));
  const stocks = async () => Object.fromEntries((await db.listProducts()).map(p => [p.barcode, p.stock]));
  const sell = async (barcode: string, quantity: number, allow = false) => {
    const product = (await db.listProducts()).find(p => p.barcode === barcode)!;
    return db.createSale({
      items: [{ variant_id: product.id, quantity }],
      payments: [{ method: 'cash', amount: product.price * quantity }],
      created_by: 'Andrés', allow_oversell: allow,
    }, MOCK_STORES[0].id);
  };

  it('listPresentations (vista del vendedor): solo presentaciones con base conocida', async () => {
    await load([UNIT, BOX, HALF, { barcode: 'X', name: 'Huérfana', stock: 1, price: 1, base_barcode: 'NOPE', units: 4 }]);
    const packs = (await db.listPresentations()).sort((a, b) => a.barcode.localeCompare(b.barcode));
    expect(packs).toEqual([
      { barcode: 'C', base_barcode: 'U', units: 10 },
      { barcode: 'M', base_barcode: 'U', units: 5 },
    ]);
  });

  it('sin vender nada muestra lo mismo que el PC envió', async () => {
    await load([UNIT, BOX, HALF]);
    expect(await stocks()).toEqual({ U: 100, C: 10, M: 20 });
  });

  it('vender 2 medias cajas baja la unidad (10) y las cajas (floor 90/10 = 9)', async () => {
    await load([UNIT, BOX, HALF]);
    await sell('M', 2);
    expect(await stocks()).toEqual({ U: 90, C: 9, M: 18 });
  });

  it('vender unidades baja el stock mostrado de la caja con floor', async () => {
    await load([UNIT, BOX, HALF]);
    await sell('U', 15);
    expect(await stocks()).toEqual({ U: 85, C: 8, M: 17 });
  });

  it('vender una caja baja unidades y medias cajas', async () => {
    await load([UNIT, BOX, HALF]);
    await sell('C', 3);
    expect(await stocks()).toEqual({ U: 70, C: 7, M: 14 });
  });

  it('advierte stock insuficiente de la caja cuando la base ya no alcanza', async () => {
    await load([UNIT, BOX]);
    await sell('U', 95); // quedan 5 unidades: 0 cajas
    expect((await stocks()).C).toBe(0);
    await expect(sell('C', 1)).rejects.toThrow('Stock insuficiente');
    await expect(sell('C', 1, true)).resolves.toBeTruthy();
    expect((await stocks()).U).toBe(-5);
    expect((await stocks()).C).toBe(-1); // floor(-5 / 10)
  });

  it('una presentación cuya base no viene en el inventario se comporta como hoy', async () => {
    await load([BOX]);
    expect(await stocks()).toEqual({ C: 10 });
    await sell('C', 2);
    expect(await stocks()).toEqual({ C: 8 });
  });

  it('una base que es presentación de otra no forma cadenas ni ciclos', async () => {
    await load([
      { barcode: 'A', name: 'A', stock: 10, price: 1, base_barcode: 'B', units: 2 },
      { barcode: 'B', name: 'B', stock: 20, price: 1, base_barcode: 'A', units: 2 },
    ]);
    await sell('A', 1);
    expect(await stocks()).toEqual({ A: 9, B: 20 });
  });

  it('sin presentaciones el resultado es el de siempre', async () => {
    await load([UNIT, { barcode: 'X', name: 'Otro', stock: 5, price: 10 }]);
    await sell('U', 4);
    expect(await stocks()).toEqual({ U: 96, X: 5 });
  });
});

describe('parseInventorySnapshot: campos de presentación', () => {
  const parse = (products: unknown[]) => parseInventorySnapshot(snapshot(products)).products;

  it('acepta el par válido', () => {
    expect(parse([BOX])[0]).toMatchObject({ base_barcode: 'U', units: 10 });
  });

  it('un snapshot viejo queda igual', () => {
    expect(parse([UNIT])[0]).toEqual(UNIT);
  });

  it.each([
    ['units 1', { units: 1 }], ['units decimal', { units: 2.5 }], ['units texto', { units: '10' }],
    ['units enorme', { units: 100001 }], ['base vacía', { base_barcode: '  ' }],
    ['base igual al código', { base_barcode: 'C' }], ['base no texto', { base_barcode: 7 }],
    ['sin units', { units: undefined }], ['sin base', { base_barcode: undefined }],
  ])('descarta el par inválido sin romper el inventario (%s)', (_, patch) => {
    const [entry] = parse([{ ...BOX, ...patch }, UNIT]);
    expect(entry).not.toHaveProperty('base_barcode');
    expect(entry).not.toHaveProperty('units');
    expect(entry).toMatchObject({ barcode: 'C', stock: 10, price: 9000 });
  });
});
