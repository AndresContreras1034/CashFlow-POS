// Medición de P2 (R-16) con el método del apéndice A de la auditoría. No toca bases reales.
//   esbuild scripts/bench-p2.ts --bundle --platform=node --format=esm --external:node:sqlite \
//     --alias:DB_IMPL=./src/db/mobileDb.ts --outfile=dist/bench-p2.mjs
//   node --no-warnings dist/bench-p2.mjs <mem|disk> <productos> <ventas> <jornadas> <carpeta>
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
await db.applyInventory({
  type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: shiftIds,
  products: Array.from({ length: products }, (_, i) => ({
    barcode: `77${i + 1}`, name: `Producto ${i + 1}`, stock: 500, price: 1000 + i,
  })),
});
const list = await db.listProducts();
const methods = ['cash', 'card', 'transfer'], sellers = ['Andrés', 'Laura', 'Pedro'];
const sentMap: Record<number, string> = {};
sqlite.exec('BEGIN');
for (let s = 1; s <= salesCount; s += 1) {
  const day = new Date(Date.UTC(2026, 0, 1) + (s % 365) * 86_400_000 + 15 * 3_600_000).toISOString();
  sqlite.prepare('INSERT INTO sales (id, idempotency_key, data) VALUES (?, ?, ?)').run(1000 + s, `b${s}`, JSON.stringify({
    status: s % 25 === 0 ? 'cancelled' : 'completed', total: 4000, created_by: sellers[s % 3], created_at: day,
    items: [1, 3, 7, 11].map(m => ({ variant_id: list[(s * m) % products].id, quantity: 1 })),
    payments: s % 7 === 0
      ? [{ method: 'cash', amount: 2000 }, { method: methods[1 + (s % 2)], amount: 2000 }]
      : [{ method: methods[s % 3], amount: 4000 }],
  }));
  if (s > 20) sentMap[1000 + s] = shiftIds[s % shifts];
}
sqlite.prepare('INSERT INTO exports (workdays, sent_sales, sent_reports) VALUES (?, ?, ?)')
  .run('[]', JSON.stringify(sentMap), '[]');
sqlite.exec('COMMIT');
const r: Record<string, number> = {};
r.listProducts = await time(() => db.listProducts());
r.hist_sin_filtro = await time(() => db.listSalesPage({ page: 1, pageSize: 20 }));
r.hist_por_dia = await time(() => db.listSalesPage({ dateFrom: '2026-03-01', dateTo: '2026-03-01', page: 1, pageSize: 20 }));
r.hist_por_vendedor = await time(() => db.listSalesPage({ createdBy: 'Laura', page: 1, pageSize: 20 }));
r.hist_por_medio_pago = await time(() => db.listSalesPage({ paymentMethod: 'card', page: 1, pageSize: 20 }));
r.hist_combinado = await time(() => db.listSalesPage({ status: 'completed', createdBy: 'Pedro', paymentMethod: 'cash', dateFrom: '2026-02-01', dateTo: '2026-11-30', page: 3, pageSize: 20 }));
let n = 0;
r.createSale = await time(() => db.createSale({
  idempotency_key: `v${n += 1}`, allow_oversell: true,
  items: [{ variant_id: list[n].id, quantity: 1 }],
  payments: [{ method: 'cash', amount: list[n].price }],
} as never, null));
console.log(JSON.stringify({
  mode, products, sales: salesCount, shifts,
  ms: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 10) / 10])),
}));
