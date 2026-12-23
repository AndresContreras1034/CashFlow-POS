// Medición de R-01/R-02 (apéndice A de la auditoría de rendimiento). No toca bases reales.
//   esbuild scripts/bench-stock.ts --bundle --platform=node --format=esm --external:node:sqlite \
//     --alias:DB_IMPL=./src/db/mobileDb.ts --outfile=dist/bench-stock.mjs
//   node --no-warnings dist/bench-stock.mjs <mem|disk> <productos> <ventas> <jornadas> <carpeta>
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error alias de esbuild
import { openMobileDb } from 'DB_IMPL';

const [mode = 'mem', P = '2000', S = '1500', K = '60', dir = '.'] = process.argv.slice(2);
const products = Number(P), salesCount = Number(S), shifts = Number(K);
const path = mode === 'disk' ? `${dir}/bench-${Date.now()}.db` : ':memory:';
const sqlite = new DatabaseSync(path);
if (mode === 'disk') sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
const run = async (q: string, v: unknown[] = []) =>
  sqlite.prepare(q).all(Object.fromEntries(v.map((x, i) => [`$${i + 1}`, x])));
const sql = { execute: run, select: run };
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const time = async (fn: () => Promise<unknown>, runs = 5) => {
  const out: number[] = [];
  for (let i = 0; i < runs; i += 1) { const t = performance.now(); await fn(); out.push(performance.now() - t); }
  return median(out);
};
const db = await openMobileDb(sql as never, () => []);
const shiftIds = Array.from({ length: shifts }, (_, i) => `shift-${i}`);
const inventory = (stock: number) => ({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: shiftIds,
  products: Array.from({ length: products }, (_, i) => ({
    barcode: `77${i + 1}`, name: `Producto ${i + 1}`, stock, price: 1000 + i,
  })),
});
const results: Record<string, number> = {};
const first = performance.now();
await db.applyInventory(inventory(500));
results.applyInventoryFirst = performance.now() - first;
const list = await db.listProducts();
const sentMap: Record<number, string> = {};
for (let s = 1; s <= salesCount; s += 1) {
  const day = String((s % 28) + 1).padStart(2, '0');
  sqlite.prepare('INSERT INTO sales (id, idempotency_key, data) VALUES (?, ?, ?)').run(1000 + s, `b${s}`, JSON.stringify({
    status: 'completed', total: 4000, created_by: 'x', created_at: `2026-11-${day}T15:00:00.000Z`,
    items: [1, 3, 7, 11].map(m => ({ variant_id: list[(s * m) % products].id, quantity: 1 })),
    payments: [{ method: 'cash', amount: 4000 }],
  }));
  if (s > 20) sentMap[1000 + s] = shiftIds[s % shifts];
}
sqlite.prepare('INSERT INTO exports (workdays, sent_sales, sent_reports) VALUES (?, ?, ?)')
  .run('[]', JSON.stringify(sentMap), '[]');
results.listProducts = await time(() => db.listProducts());
let n = 0;
results.createSale = await time(() => db.createSale({
  idempotency_key: `v${n += 1}`, allow_oversell: true,
  items: [{ variant_id: list[n].id, quantity: 1 }, { variant_id: list[n + 5].id, quantity: 1 }],
  payments: [{ method: 'cash', amount: list[n].price + list[n + 5].price }],
} as never, null));
results.applyInventory = await time(() => db.applyInventory(inventory(400)), 3);
console.log(JSON.stringify({
  mode, products, sales: salesCount, shifts,
  ms: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, Math.round(v * 10) / 10])),
}));
