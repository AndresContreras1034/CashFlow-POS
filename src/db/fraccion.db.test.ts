// F-10: venta fraccionada contra el SQLite real de Node. Dos candados (capacidad `fractionalSales` del PC y casilla «Caja»
// del inventario), importe con redondeo único, stock en milésimas, edición con Δ exacto, avance entre celulares y jornada.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { ALL_CAPABILITIES, type PcCapabilities } from '../utils/pcCapabilities';
import { validateWorkday } from '../utils/workday';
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

const ON: PcCapabilities = { ...ALL_CAPABILITIES, fractionalSales: true };
const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };
const store = MOCK_STORES[0].id;
const inventory = (extra: Record<string, unknown> = {}) => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [],
  products: [
    { barcode: 'Q', name: 'Queso bloque', stock: 2, stock_milli: 2500, fractional: 1, price: 333300 },
    { barcode: 'N', name: 'Gomitas', stock: 10, price: 100000 },
    { barcode: 'X', name: 'Panela', stock: 1, stock_milli: 1000, fractional: 1, price: 100000 },
  ],
  ...extra,
});

async function setup(capabilities: PcCapabilities = ON, snapshot: unknown = inventory()) {
  const db = await openMobileDb(memoryDb());
  await db.saveCapabilities(capabilities, '2026-12-01T00:00:00Z');
  await db.applyInventory(snapshot);
  const products = await db.listProducts();
  const id = (barcode: string) => products.find(product => product.barcode === barcode)!.id;
  const stock = async (barcode: string) => {
    const product = (await db.listProducts()).find(entry => entry.barcode === barcode)!;
    return { stock: product.stock, milli: product.stock_milli };
  };
  const sell = (key: string, items: { variant_id: number; quantity: number; qty_milli?: number; discount?: number }[], extra: Record<string, unknown> = {}) =>
    db.createSale({
      idempotency_key: key, items, created_by: worker.name, payments: [], ...extra,
    }, store);
  return { db, id, stock, sell };
}
const pay = (amount: number) => ({ payments: [{ method: 'cash' as const, amount, declared: false }], paid_amount: amount });

describe('catálogo: la casilla «Caja» y el stock en milésimas llegan a quien vende', () => {
  it('Q es fraccionable con 2,5; la entera N no', async () => {
    const { db } = await setup();
    const products = await db.listProducts();
    expect(products.find(p => p.barcode === 'Q')).toMatchObject({ fractional: true, stock: 2, stock_milli: 2500 });
    expect(products.find(p => p.barcode === 'N')).toMatchObject({ fractional: false, stock: 10, stock_milli: 10000 });
  });
});

describe('createSale fraccionada', () => {
  it('0,5 de $3.333 = $1.667 (caso C): total, línea con qty_milli y stock 2,5 → 2,0', async () => {
    const { db, id, stock, sell } = await setup();
    const created = await sell('c1', [{ variant_id: id('Q'), quantity: 1, qty_milli: 500 }], pay(166700));
    expect(created.total).toBe(166700);
    expect(created.items[0]).toMatchObject({ quantity: 1, qty_milli: 500, unit_price: 333300, subtotal: 166700 });
    expect(await stock('Q')).toEqual({ stock: 2, milli: 2000 });
    // Idempotente: repetir la misma clave no vende dos veces.
    const again = await sell('c1', [{ variant_id: id('Q'), quantity: 1, qty_milli: 500 }], pay(166700));
    expect(again.id).toBe(created.id);
    expect(await stock('Q')).toEqual({ stock: 2, milli: 2000 });
    expect((await db.listSales())).toHaveLength(1);
  });

  it('una venta entera no lleva qty_milli y baja el stock exacto (×1000)', async () => {
    const { id, stock, sell } = await setup();
    const created = await sell('n1', [{ variant_id: id('N'), quantity: 3 }], pay(300000));
    expect(Object.keys(created.items[0])).not.toContain('qty_milli');
    expect(await stock('N')).toEqual({ stock: 7, milli: 7000 });
  });

  it('sin la capacidad del PC rechaza la fracción (AF), con el mensaje claro y sin vender nada', async () => {
    const { db, id, stock, sell } = await setup(ALL_CAPABILITIES);
    await expect(sell('f1', [{ variant_id: id('Q'), quantity: 1, qty_milli: 500 }], pay(166700)))
      .rejects.toThrow('El PC aún no admite fracciones: actualiza el PC.');
    expect(await db.listSales()).toHaveLength(0);
    expect(await stock('Q')).toEqual({ stock: 2, milli: 2500 });
    // Lo entero de la misma variante «Caja» sigue vendiéndose.
    await expect(sell('f2', [{ variant_id: id('Q'), quantity: 1 }], pay(333300))).resolves.toMatchObject({ total: 333300 });
  });

  it('con la capacidad pero sin la casilla «Caja» rechaza (N): unidades enteras', async () => {
    const { db, id, sell } = await setup();
    await expect(sell('g1', [{ variant_id: id('N'), quantity: 1, qty_milli: 500 }], pay(50000)))
      .rejects.toThrow('Este producto se vende por unidades enteras.');
    expect(await db.listSales()).toHaveLength(0);
  });

  it('un inventario de PC viejo (sin fractional) deja todo entero aunque la capacidad esté encendida', async () => {
    const { db, id, sell } = await setup(ON, { ...inventory(), products: [{ barcode: 'Q', name: 'Queso bloque', stock: 2, price: 333300 }] });
    await expect(sell('v1', [{ variant_id: id('Q'), quantity: 1, qty_milli: 500 }], pay(166700))).rejects.toThrow(/unidades enteras/);
    expect(await db.listSales()).toHaveLength(0);
  });

  it('importe cero (F) y fuera de rango (M) se rechazan', async () => {
    const cheap = await setup(ON, { ...inventory(), products: [{ barcode: 'C', name: 'Barato', stock: 5, stock_milli: 5000, fractional: 1, price: 33300 }] });
    await expect(cheap.sell('r1', [{ variant_id: cheap.id('C'), quantity: 1, qty_milli: 1 }], pay(0)))
      .rejects.toThrow('Esa cantidad cuesta menos de $1: sube la cantidad.');
    await expect(cheap.sell('r2', [{ variant_id: cheap.id('C'), quantity: 1, qty_milli: 100_000_001 }], pay(0))).rejects.toThrow('Máximo 100.000 por línea.');
    await expect(cheap.sell('r3', [{ variant_id: cheap.id('C'), quantity: 1, qty_milli: 0 }], pay(0))).rejects.toThrow('Escribe una cantidad mayor que cero.');
    await expect(cheap.sell('r4', [{ variant_id: cheap.id('C'), quantity: 1, qty_milli: 1.5 }], pay(0))).rejects.toThrow();
  });

  it('stock (X): 1 → 0,5 → 0 → −0,001 solo con confirmación de sobreventa', async () => {
    const { id, stock, sell } = await setup();
    const x = id('X');
    await sell('x1', [{ variant_id: x, quantity: 1, qty_milli: 500 }], pay(50000));
    expect(await stock('X')).toEqual({ stock: 0, milli: 500 });
    await sell('x2', [{ variant_id: x, quantity: 1, qty_milli: 500 }], pay(50000));
    expect(await stock('X')).toEqual({ stock: 0, milli: 0 });
    await expect(sell('x3', [{ variant_id: x, quantity: 1, qty_milli: 1 }], pay(100))).rejects.toThrow('Stock insuficiente para Panela.');
    await sell('x3', [{ variant_id: x, quantity: 1, qty_milli: 1 }], { ...pay(100), allow_oversell: true });
    expect(await stock('X')).toEqual({ stock: -1, milli: -1 });
  });

  it('los decimales de la moneda salen del inventario del PC (AH: $3,33 × 0,125 = $0,42)', async () => {
    const { id, sell } = await setup(ON, {
      ...inventory({ currency_decimals: 2 }),
      products: [{ barcode: 'D', name: 'Decimal', stock: 5, stock_milli: 5000, fractional: 1, price: 333 }],
    });
    const created = await sell('d1', [{ variant_id: id('D'), quantity: 1, qty_milli: 125 }], pay(42));
    expect(created.total).toBe(42);
    expect(created.items[0].subtotal).toBe(42);
  });

  it('descuento por línea sobre el bruto ya redondeado (Q) y fusión de líneas repetidas de la misma variante', async () => {
    const { id, sell } = await setup();
    const q = id('Q');
    const created = await sell('q1', [{ variant_id: q, quantity: 1, qty_milli: 500, discount: 16700 }], pay(150000));
    expect(created.total).toBe(150000);
    await expect(sell('q2', [{ variant_id: q, quantity: 1, qty_milli: 500, discount: 166701 }], pay(0))).rejects.toThrow('El descuento no es válido.');
  });
});

describe('edición de una venta fraccionada (S y T)', () => {
  it('0,5 → 0,75: línea $2.500, Δ importe +$833 y una sola salida de 0,250 (stock_delta_milli); luego 0,5 → 0,25', async () => {
    const { db, id, stock, sell } = await setup();
    const q = id('Q');
    const created = await sell('e1', [{ variant_id: q, quantity: 1, qty_milli: 500 }], pay(166700));
    expect(await stock('Q')).toEqual({ stock: 2, milli: 2000 });
    const edited = await db.editSale(created.id, { items: [{ variant_id: q, quantity: 1, qty_milli: 750 }], reason: 'error' }, worker.id);
    expect(edited.total).toBe(250000);
    expect(edited.total - created.total).toBe(83300);
    expect(edited.items[0]).toMatchObject({ qty_milli: 750, quantity: 1, subtotal: 250000 });
    expect(await stock('Q')).toEqual({ stock: 1, milli: 1750 });
    const [row] = await db.listSaleEdits([created.id]);
    expect(row.stockDelta).toEqual({ [q]: 1 }); // lectores viejos: 0,25 → 1 (hacia afuera de cero)
    const back = await db.editSale(created.id, { items: [{ variant_id: q, quantity: 1, qty_milli: 250 }], reason: 'error' }, worker.id);
    expect(back.total).toBe(83300);
    expect(await stock('Q')).toEqual({ stock: 2, milli: 2250 });
  });

  it('una edición no puede crear una fracción en una variante sin casilla ni con el PC apagado', async () => {
    const off = await setup(ALL_CAPABILITIES);
    const created = await off.sell('e2', [{ variant_id: off.id('Q'), quantity: 2 }], pay(666600));
    await expect(off.db.editSale(created.id, { items: [{ variant_id: off.id('Q'), quantity: 1, qty_milli: 500 }], reason: 'error' }, worker.id))
      .rejects.toThrow('El PC aún no admite fracciones: actualiza el PC.');
    const on = await setup();
    const n = await on.sell('e3', [{ variant_id: on.id('N'), quantity: 2 }], pay(200000));
    await expect(on.db.editSale(n.id, { items: [{ variant_id: on.id('N'), quantity: 1, qty_milli: 500 }], reason: 'error' }, worker.id))
      .rejects.toThrow('Este producto se vende por unidades enteras.');
  });

  it('editar solo el descuento de una línea fraccionaria conserva su cantidad y su importe', async () => {
    const { db, id, sell } = await setup();
    const q = id('Q');
    const created = await sell('e4', [{ variant_id: q, quantity: 1, qty_milli: 500 }], pay(166700));
    const edited = await db.editSale(created.id, { items: [{ variant_id: q, quantity: 1, qty_milli: 500, discount: 16700 }], reason: 'discount', paid_amount: 150000 }, worker.id);
    expect(edited.items[0]).toMatchObject({ qty_milli: 500, subtotal: 150000 });
    expect(edited.total).toBe(150000);
  });
});

describe('avance entre celulares y jornada', () => {
  it('el avance lleva el techo y el exacto; un celular que lo recibe resta 0,5 y no 1', async () => {
    const { db, id, sell } = await setup();
    await sell('a1', [{ variant_id: id('Q'), quantity: 1, qty_milli: 500 }, { variant_id: id('N'), quantity: 2 }], pay(166700 + 200000));
    const advance = await db.advanceSales();
    expect(advance[0].items).toEqual([
      { barcode: 'Q', quantity: 1, quantity_milli: 500 },
      { barcode: 'N', quantity: 2 },
    ]);
  });

  it('cerrar la jornada: con la capacidad encendida sale con centinela y pasa la validación; apagada, la venta queda pendiente', async () => {
    const on = await setup();
    await on.sell('j1', [{ variant_id: on.id('Q'), quantity: 1, qty_milli: 500 }, { variant_id: on.id('N'), quantity: 2 }], pay(166700 + 200000));
    const [day] = await on.db.closeWorkday(worker, [], MOCK_STORES, new Date());
    expect(day.sales[0].items).toEqual([
      expect.objectContaining({ barcode: 'Q', quantity: 0, quantity_milli: 500, subtotal: 166700 }),
      expect.objectContaining({ barcode: 'N', quantity: 2, subtotal: 200000 }),
    ]);
    expect(day.sales[0].items[1]).not.toHaveProperty('quantity_milli');
    expect(day.sales[0].subtotal).toBe(366700);
    expect(day.sales[0].total).toBe(366700);
    const checked = validateWorkday(JSON.parse(JSON.stringify(day)));
    expect(checked.errors).toEqual([]);

    // Se enciende después y se apaga: lo ya hecho se queda pendiente (nada se pierde).
    const late = await setup();
    await late.sell('j2', [{ variant_id: late.id('Q'), quantity: 1, qty_milli: 500 }], pay(166700));
    await late.db.saveCapabilities(ALL_CAPABILITIES, '2026-12-02T00:00:00Z');
    await expect(late.db.closeWorkday(worker, [], MOCK_STORES, new Date())).rejects.toThrow();
    expect((await late.db.pendingWork([])).sales).toHaveLength(1);
    await late.db.saveCapabilities(ON, '2026-12-03T00:00:00Z');
    const [after] = await late.db.closeWorkday(worker, [], MOCK_STORES, new Date());
    expect(after.sales[0].items[0]).toMatchObject({ quantity: 0, quantity_milli: 500 });
  });
});
