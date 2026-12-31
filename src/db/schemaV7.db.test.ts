// Esquema 7 (R-01/R-02): `snapshot_products`. El stock nuevo debe ser IDÉNTICO al de la consulta anterior,
// que se conserva aquí SOLO como oráculo (ORACLE_SQL: el texto exacto de PRODUCTS_WITH_STOCK de V6).
// Corre contra un SQLite real: el que trae Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate, openMobileDb, type SqlDb } from './mobileDb';

const ORACLE_SQL = `
  WITH latest AS MATERIALIZED (
    SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1
  ),
  partial AS MATERIALIZED (
    SELECT q.value AS shift_id FROM latest, json_each(latest.payload, '$.partial_shift_ids') q
  ),
  unapplied AS MATERIALIZED (
    SELECT u.value AS sale_key FROM latest, json_each(latest.payload, '$.unapplied_sale_ids') u
  ),
  snap AS MATERIALIZED (
    SELECT json_extract(j.value, '$.barcode') AS barcode,
           json_extract(j.value, '$.stock') AS stock,
           -- Presentación (caja, media caja…): solo vale el par completo y válido.
           CASE WHEN typeof(json_extract(j.value, '$.units')) = 'integer'
                 AND json_extract(j.value, '$.units') BETWEEN 2 AND 100000
                 AND typeof(json_extract(j.value, '$.base_barcode')) = 'text'
                 AND json_extract(j.value, '$.base_barcode') <> ''
                 AND json_extract(j.value, '$.base_barcode') <> json_extract(j.value, '$.barcode')
                THEN json_extract(j.value, '$.base_barcode') END AS base_barcode,
           json_extract(j.value, '$.units') AS units,
           MIN(CAST(j.key AS INTEGER))
    FROM latest, json_each(latest.payload, '$.products') j
    GROUP BY 1
  ),
  applied AS MATERIALIZED (
    SELECT a.value AS shift_id FROM latest, json_each(latest.payload, '$.applied_shift_ids') a
  ),
  -- Lo que el inventario del PC aún no descuenta: sin enviar, o en una jornada sin aplicar.
  uncounted AS MATERIALIZED (
    SELECT id FROM sales INDEXED BY sales_day
  WHERE id NOT IN (SELECT sale_id FROM sent_sales)
    UNION ALL
    SELECT sale_id FROM sent_sales WHERE shift_id NOT IN (SELECT shift_id FROM applied)
      AND shift_id NOT IN (SELECT shift_id FROM partial)
    UNION ALL
    -- Jornada recibida, pero esta venta en concreto no se descontó.
    SELECT sale_id FROM sent_sales
    WHERE shift_id IN (SELECT shift_id FROM partial)
      AND 'sale-' || shift_id || '-' || sale_id IN (SELECT sale_key FROM unapplied)
  ),
  -- Ediciones de ventas YA enviadas: el PC conoce la última aplicada (de una jornada que ya recibió);
  -- lo que cambió después (sin enviar, sin recibir, rechazada o en revisión) sigue restando como Δ.
  known AS MATERIALIZED (
    SELECT e.sale_id AS sale_id, MAX(e.revision) AS revision
    FROM sale_edits e
    WHERE e.sent_export_id IS NOT NULL AND e.sent_export_id <> 'inline'
      AND substr(e.sent_export_id, 5) IN (SELECT shift_id FROM applied UNION ALL SELECT shift_id FROM partial)
      -- Sin respuesta del PC (decision NULL) NO es «aplicada»: un PC que no entiende saleEdits confirma la
      -- jornada y descarta la edición; solo una decisión explícita 'applied' deja de restar el Δ (H-02).
      AND e.decision = 'applied'
    GROUP BY e.sale_id
  ),
  edit_adj AS MATERIALIZED (
    SELECT CAST(d.key AS INTEGER) AS variant_id, d.value AS quantity
    FROM sale_edits e, json_each(e.stock_delta) d
    WHERE (e.sent_export_id IS NULL OR e.sent_export_id <> 'inline')
      AND e.sale_id NOT IN (SELECT id FROM uncounted)
      AND e.revision > COALESCE((SELECT k.revision FROM known k WHERE k.sale_id = e.sale_id), 0)
  ),
  pending AS MATERIALIZED (
    SELECT variant_id, SUM(quantity) AS quantity FROM (
      SELECT json_extract(i.value, '$.variant_id') AS variant_id,
             json_extract(i.value, '$.quantity') AS quantity
      FROM sales s, json_each(s.data, '$.items') i
      WHERE s.id IN (SELECT id FROM uncounted)
        AND json_extract(s.data, '$.status') = 'completed'
      UNION ALL
      SELECT variant_id, quantity FROM edit_adj
    )
    GROUP BY 1
  ),
  sold AS MATERIALIZED (
    SELECT p.barcode AS barcode, pending.quantity AS quantity
    FROM pending JOIN products p ON p.id = pending.variant_id
  ),
  -- Presentaciones con base conocida en el inventario y que no son base de otra (sin cadenas ni ciclos).
  link AS MATERIALIZED (
    SELECT s.barcode AS barcode, s.base_barcode AS base, s.units AS units
    FROM snap s JOIN snap b ON b.barcode = s.base_barcode
    WHERE s.base_barcode IS NOT NULL AND b.base_barcode IS NULL
  ),
  -- Unidades base que las presentaciones vendidas ya gastaron de cada base.
  consumed AS MATERIALIZED (
    SELECT link.base AS barcode, SUM(sold.quantity * link.units) AS quantity
    FROM link JOIN sold ON sold.barcode = link.barcode
    GROUP BY 1
  ),
  calc AS (
    SELECT p.id, p.barcode, p.name, p.price,
           CASE WHEN link.barcode IS NOT NULL
                THEN COALESCE(bs.stock, 0) - COALESCE(sb.quantity, 0) - COALESCE(cb.quantity, 0)
                ELSE COALESCE(snap.stock, 0) - COALESCE(pending.quantity, 0) - COALESCE(consumed.quantity, 0)
           END AS avail,
           COALESCE(link.units, 1) AS units,
           (snap.barcode IS NOT NULL OR NOT EXISTS (SELECT 1 FROM latest)) AS in_snapshot
    FROM products p
    LEFT JOIN snap ON snap.barcode = p.barcode
    LEFT JOIN pending ON pending.variant_id = p.id
    LEFT JOIN consumed ON consumed.barcode = p.barcode
    LEFT JOIN link ON link.barcode = p.barcode
    LEFT JOIN snap bs ON bs.barcode = link.base
    LEFT JOIN sold sb ON sb.barcode = link.base
    LEFT JOIN consumed cb ON cb.barcode = link.base
  )
  SELECT id, barcode, name, price,
         -- Una presentación muestra cajas enteras: división hacia abajo, también con faltante.
         CASE WHEN units = 1 THEN avail
              ELSE CAST(avail / units AS INTEGER) - (CAST(avail / units AS INTEGER) * units > avail) END AS stock,
         in_snapshot
  FROM calc
  ORDER BY name`;

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}

type Row = Record<string, unknown>;
/** Lo que devolvía `listProducts` con la consulta anterior (sin pares de otros celulares). */
const oracleProducts = async (sql: SqlDb) =>
  (await sql.select<(Row & { in_snapshot: number })[]>(ORACLE_SQL))
    .filter(product => product.in_snapshot)
    // V11: la consulta nueva suma `stock_milli` y `fractional`; con datos enteros valen `stock × 1000` y falso.
    .map(({ in_snapshot: _, ...product }) => ({ ...product, stock_milli: (product.stock as number) * 1000, fractional: false }));

/** Las columnas de la V7 (las nuevas de la V11 se prueban en schemaV11.db.test.ts). */
const flat = (sql: SqlDb) => sql.select<Row[]>('SELECT barcode, stock, base_barcode, units FROM snapshot_products ORDER BY barcode');

/** Generador pseudoaleatorio con semilla: los escenarios se repiten igual en cada corrida. */
function rng(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(items: T[]) => items[Math.floor(next() * items.length)],
    chance: (p: number) => next() < p,
  };
}

/** Un celular con datos de todos los tipos que tocan el stock. */
async function scenario(seed: number) {
  const r = rng(seed);
  const sql = memoryDb();
  const db = await openMobileDb(sql, () => []);
  const N = 12 + r.int(14);
  const code = (i: number) => `77${i}`;
  const shifts = Array.from({ length: 6 }, (_, i) => `s${i}`);
  const applied = shifts.filter(() => r.chance(0.5));
  const partial = shifts.filter(shift => !applied.includes(shift) && r.chance(0.5));

  // Productos: algunos sin precio y nuevos (no se crean), repetidos, cajas válidas e inválidas, cadenas y ciclos.
  const products: Row[] = [];
  for (let i = 1; i <= N; i += 1) {
    const entry: Row = { barcode: code(i), name: `Producto ${r.pick(['b', 'a', 'c'])}${i}`, stock: r.int(60) - 5 };
    if (!r.chance(0.1)) entry.price = 1000 + i;
    if (r.chance(0.3)) {
      const kind = r.int(6);
      entry.base_barcode = kind === 0 ? entry.barcode : code(1 + r.int(N));
      entry.units = kind === 1 ? 1 : kind === 2 ? '6' : kind === 3 ? 100001 : 2 + r.int(12);
    }
    products.push(entry);
    if (r.chance(0.08)) products.push({ ...entry, stock: r.int(60), name: `Repetido ${i}` });
  }
  // Los primeros se crean en el celular; el inventario puede traer más que no existen y no tienen precio.
  await db.applyInventory({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22',
    applied_shift_ids: applied, partial_shift_ids: partial,
    unapplied_sale_ids: [] as string[], products,
  });
  // Productos del celular que el PC ya no envía.
  for (let i = N + 1; i <= N + 3; i += 1) {
    await sql.execute('INSERT INTO products (barcode, name, price) VALUES ($1, $2, 500)', [code(i), `Viejo ${i}`]);
  }
  const ids = (await sql.select<{ id: number }[]>('SELECT id FROM products ORDER BY id')).map(row => row.id);

  const unapplied: string[] = [];
  const sentMap: Record<number, string> = {};
  const saleCount = 10 + r.int(30);
  for (let id = 1; id <= saleCount; id += 1) {
    const items = Array.from({ length: 1 + r.int(3) }, () => ({ variant_id: r.pick(ids), quantity: 1 + r.int(4) }));
    await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES ($1, $2, $3)', [
      id, `k${id}`, JSON.stringify({
        status: r.chance(0.2) ? 'voided' : 'completed', total: 1, created_by: 'x',
        created_at: '2026-12-10T15:00:00.000Z', items, payments: [],
      }),
    ]);
    if (r.chance(0.6)) {
      const shift = r.pick(shifts);
      sentMap[id] = shift; // de otro celular o de una jornada ya enviada
      if (partial.includes(shift) && r.chance(0.5)) unapplied.push(`sale-${shift}-${id}`);
    }
  }
  await sql.execute('INSERT INTO exports (workdays, sent_sales, sent_reports) VALUES ($1, $2, $3)', [
    '[]', JSON.stringify(sentMap), '[]',
  ]);
  // El inventario "unapplied_sale_ids" se conoce al recibirlo: se guarda uno nuevo con la lista completa.
  await db.applyInventory({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-23',
    applied_shift_ids: applied, partial_shift_ids: partial, unapplied_sale_ids: unapplied, products,
  });

  // Ediciones: pendientes (decision NULL), aplicadas, rechazadas, en línea, sin enviar y de jornadas sin recibir.
  let edit = 0;
  for (let sale = 1; sale <= saleCount; sale += 1) {
    for (let revision = 1; revision <= r.int(4); revision += 1) {
      edit += 1;
      const sentExport = r.pick([null, 'inline', `exp-${r.pick(shifts)}`, `exp-${r.pick(shifts)}`]);
      await sql.execute(
        `INSERT INTO sale_edits (id, sale_id, worker_id, revision, edited_at, reason, previous, current, stock_delta,
                                 sent_export_id, decision)
         VALUES ($1, $2, 'w1', $3, '2026-12-11T10:00:00.000Z', 'x', '{}', '{}', $4, $5, $6)`,
        [`e${edit}`, sale, revision, JSON.stringify({ [r.pick(ids)]: r.int(7) - 3 }), sentExport,
          r.pick([null, null, 'applied', 'applied', 'rejected', 'review'])],
      );
    }
  }
  return { sql, db, products };
}

describe('equivalencia: stock con snapshot_products === consulta anterior', { timeout: 120_000 }, () => {
  it('da el mismo resultado en 60 escenarios aleatorios (ventas, anuladas, otros celulares, ediciones, cajas)', async () => {
    let withBoxes = 0;
    let withEdits = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const { sql, db } = await scenario(seed * 7919);
      const expected = await oracleProducts(sql);
      expect(await db.listProducts(), `semilla ${seed}`).toEqual(expected);
      withBoxes += (await sql.select<Row[]>('SELECT 1 FROM snapshot_products WHERE base_barcode IS NOT NULL')).length > 0 ? 1 : 0;
      withEdits += (await sql.select<Row[]>('SELECT 1 FROM sale_edits')).length > 0 ? 1 : 0;
    }
    // El generador sí ejercita lo que se quiere comparar.
    expect(withBoxes).toBeGreaterThan(30);
    expect(withEdits).toBeGreaterThan(40);
  });

  it('sin ningún inventario todos los productos del celular se ofrecen, igual que antes', async () => {
    const sql = memoryDb();
    const db = await openMobileDb(sql, () => []);
    await sql.execute("INSERT INTO products (barcode, name, price) VALUES ('1', 'Uno', 100), ('2', 'Dos', 200)");
    expect(await db.listProducts()).toEqual(await oracleProducts(sql));
    expect(await flat(sql)).toEqual([]);
  });

  it('la edición pendiente (decision NULL) sigue restando y solo decision="applied" deja de restar', async () => {
    const sql = memoryDb();
    const db = await openMobileDb(sql, () => []);
    await db.applyInventory({
      type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: ['s1'],
      products: [{ barcode: '1', name: 'Uno', stock: 100, price: 100 }],
    });
    const [{ id }] = await sql.select<{ id: number }[]>('SELECT id FROM products');
    await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES (1, \'k\', $1)', [JSON.stringify({
      status: 'completed', created_at: '2026-12-10T15:00:00.000Z', items: [{ variant_id: id, quantity: 3 }],
    })]);
    await sql.execute("INSERT INTO exports (workdays, sent_sales, sent_reports) VALUES ('[]', '{\"1\":\"s1\"}', '[]')");
    const edit = (decision: string | null) => sql.execute(
      `INSERT OR REPLACE INTO sale_edits (id, sale_id, worker_id, revision, edited_at, reason, previous, current, stock_delta,
                                          sent_export_id, decision)
       VALUES ('e', 1, 'w1', 1, '2026-12-11T10:00:00.000Z', 'x', '{}', '{}', $1, 'exp-s1', $2)`,
      [JSON.stringify({ [id]: 2 }), decision],
    );
    const stock = async () => (await db.listProducts())[0].stock;
    await edit(null);
    expect(await stock()).toBe(98); // pendiente: Δ sigue restando
    await edit('rejected');
    expect(await stock()).toBe(98);
    await edit('applied');
    expect(await stock()).toBe(100); // aplicada: el PC ya la descontó
    for (const decision of [null, 'rejected', 'applied']) {
      await edit(decision);
      expect(await db.listProducts()).toEqual(await oracleProducts(sql));
    }
  });
});

describe('aplicar inventario en lote', () => {
  const inventory = (products: Row[]) => ({
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [], products,
  });

  it('conserva las reglas: sin precio no crea, con precio actualiza, cajas, y responde igual', async () => {
    const sql = memoryDb();
    const db = await openMobileDb(sql, () => []);
    const first = await db.applyInventory(inventory([
      { barcode: 'A', name: 'Uno', stock: 5, price: 100 },
      { barcode: 'B', name: 'Sin precio nuevo', stock: 5 },
      { barcode: 'C', name: 'Precio negativo', stock: 5, price: -1 },
      { barcode: 'D', name: 'Precio decimal', stock: 5, price: 1.5 },
      { barcode: 'E', name: 'Caja de A', stock: 2, price: 500, base_barcode: 'A', units: 6 },
    ]));
    expect(first).toEqual({
      generatedOn: '2026-12-22', updated: 2, received: 5, duplicated: [], withoutPrice: ['Sin precio nuevo', 'Precio negativo', 'Precio decimal'],
    });
    expect(await sql.select('SELECT barcode, name, price FROM products ORDER BY barcode'))
      .toEqual([{ barcode: 'A', name: 'Uno', price: 100 }, { barcode: 'E', name: 'Caja de A', price: 500 }]);
    // Segundo inventario: A cambia de nombre/precio; B sin precio sigue sin crearse; A sin precio se conserva.
    const second = await db.applyInventory(inventory([
      { barcode: 'A', name: 'Uno nuevo', stock: 9, price: 150 },
      { barcode: 'E', name: 'Caja', stock: 1 },
      { barcode: 'B', name: 'Sin precio nuevo', stock: 5 },
    ]));
    expect(second).toMatchObject({ updated: 2, received: 3, withoutPrice: ['Sin precio nuevo'] });
    expect(await sql.select('SELECT barcode, name, price FROM products ORDER BY barcode'))
      .toEqual([{ barcode: 'A', name: 'Uno nuevo', price: 150 }, { barcode: 'E', name: 'Caja de A', price: 500 }]);
    expect(await flat(sql)).toEqual([
      { barcode: 'A', stock: 9, base_barcode: null, units: null },
      { barcode: 'B', stock: 5, base_barcode: null, units: null },
      { barcode: 'E', stock: 1, base_barcode: null, units: null },
    ]);
  });

  it('la tabla aplanada y el snapshot se guardan juntos: el inventario nuevo reemplaza al anterior', async () => {
    const sql = memoryDb();
    const db = await openMobileDb(sql, () => []);
    await db.applyInventory(inventory([{ barcode: 'A', name: 'Uno', stock: 5, price: 100 }]));
    await db.applyInventory(inventory([{ barcode: 'Z', name: 'Zeta', stock: 7, price: 100 }]));
    expect((await flat(sql)).map(row => row.barcode)).toEqual(['Z']);
    expect((await db.listProducts()).map(product => product.barcode)).toEqual(['Zeta'].map(() => 'Z'));
  });

  it('un lote de 2000 productos entra bien y sin repetir el trabajo por producto', async () => {
    const sql = memoryDb();
    const db = await openMobileDb(sql, () => []);
    const products = Array.from({ length: 2000 }, (_, i) => ({ barcode: `77${i}`, name: `P ${i}`, stock: 3, price: 10 + i }));
    const result = await db.applyInventory(inventory(products));
    expect(result).toMatchObject({ updated: 2000, received: 2000, withoutPrice: [] });
    expect((await flat(sql))).toHaveLength(2000);
    expect(await sql.select('SELECT COUNT(*) AS n FROM products')).toEqual([{ n: 2000 }]);
  });
});

describe('migración 7', () => {
  const oldInventory = {
    type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: ['s1'],
    products: [
      { barcode: 'A', name: 'Uno', stock: 10, price: 100 },
      { barcode: 'B', name: 'Caja', stock: 3, price: 500, base_barcode: 'A', units: 6 },
      { barcode: 'A', name: 'Repetido', stock: 99, price: 100 },
    ],
  };

  it('un celular V6 con inventario guardado rellena la tabla en el primer arranque, sin tocar nada más', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 6));
    await sql.execute("INSERT INTO products (id, barcode, name, price) VALUES (1, 'A', 'Uno', 100), (2, 'B', 'Caja', 500)");
    await sql.execute('INSERT INTO snapshots (payload) VALUES ($1)', [JSON.stringify({ ...oldInventory, generated_on: '2026-12-01' })]);
    await sql.execute('INSERT INTO snapshots (payload) VALUES ($1)', [JSON.stringify(oldInventory)]);
    const before = {
      products: await sql.select('SELECT * FROM products'), snapshots: await sql.select('SELECT * FROM snapshots'),
    };
    const oracleBefore = await oracleProducts(sql);

    const db = await openMobileDb(sql, () => []);
    expect((await sql.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version).toBe(MIGRATIONS.length);
    expect(MIGRATIONS.length).toBe(15);
    expect(await flat(sql)).toEqual([
      { barcode: 'A', stock: 10, base_barcode: null, units: null },
      { barcode: 'B', stock: 3, base_barcode: 'A', units: 6 },
    ]);
    expect({ products: await sql.select('SELECT * FROM products'), snapshots: await sql.select('SELECT * FROM snapshots') })
      .toEqual(before);
    expect(await db.listProducts()).toEqual(oracleBefore);
  });

  it('un celular V6 sin ningún inventario queda con la tabla vacía', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 6));
    await migrate(sql);
    expect(await flat(sql)).toEqual([]);
  });

  it('es idempotente: repetir las sentencias de V7 deja lo mismo', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 6));
    await sql.execute('INSERT INTO snapshots (payload) VALUES ($1)', [JSON.stringify(oldInventory)]);
    await migrate(sql);
    const once = await flat(sql);
    for (const statement of MIGRATIONS[6]) await sql.execute(statement);
    for (const statement of MIGRATIONS[6]) await sql.execute(statement);
    expect(await flat(sql)).toEqual(once);
    expect(once).toHaveLength(2);
  });

  it('respaldos de V5 y V6 se restauran bien y rehacen la tabla; la tabla no viaja en el respaldo', async () => {
    const source = memoryDb();
    const sdb = await openMobileDb(source, () => []);
    await sdb.applyInventory({ ...oldInventory, products: oldInventory.products });
    const backup = (await sdb.exportBackup(new Date('2026-12-22T20:00:00Z'))) as unknown as Row;
    expect(Object.keys(backup)).not.toContain('snapshot_products');

    for (const schema of [5, 6, 7]) {
      const target = memoryDb();
      const tdb = await openMobileDb(target, () => []);
      await tdb.restoreBackup({ ...backup, schema_version: schema });
      expect(await flat(target)).toEqual(await flat(source));
      expect(await tdb.listProducts()).toEqual(await sdb.listProducts());
      expect(await tdb.listProducts()).toEqual(await oracleProducts(target));
    }
  });
});
