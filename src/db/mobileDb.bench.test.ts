// Medición de carga del SQLite del celular (node:sqlite, en memoria). No corre con la suite normal:
//   BENCH_SALES=5400,50000 npx vitest run src/db/mobileDb.bench.test.ts
// Imprime una tabla en ms (mediana de 5 repeticiones, salvo el cierre, que es una sola).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { appendFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { MOCK_STORES } from '../test/fixtures';
import { openMobileDb, type SqlDb } from './mobileDb';

const SIZES = (process.env.BENCH_SALES ?? '').split(',').map(Number).filter(Boolean);
const worker = { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' };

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

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
async function time(label: string, out: Record<string, number>, fn: () => Promise<unknown>, reps = 5) {
  const samples: number[] = [];
  for (let i = 0; i < reps; i += 1) {
    const started = performance.now();
    await fn();
    samples.push(performance.now() - started);
  }
  out[label] = Math.round(median(samples) * 10) / 10;
}

describe.skipIf(SIZES.length === 0)('carga del SQLite del celular', () => {
  for (const size of SIZES) {
    it(`${size} ventas`, async () => {
      const sql = memoryDb();
      const db = await openMobileDb(sql);
      const products = Array.from({ length: 500 }, (_, i) => ({
        barcode: `77${i + 1}`, name: `Producto ${i + 1}`, stock: 100_000, price: 1000 + i,
      }));
      const unsent = 30;
      const shifts = Array.from({ length: Math.ceil((size - unsent) / 30) }, (_, i) => `S${i}`);
      await db.applyInventory({
        type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-09',
        applied_shift_ids: shifts, products,
      });
      const list = await db.listProducts();
      const methods = ['cash', 'card', 'transfer'];
      const sellers = ['Andrés Rojas', 'Laura', 'Pedro'];
      await sql.execute('BEGIN');
      for (let i = 1; i <= size; i += 1) {
        const day = new Date(Date.UTC(2024, 0, 1) + Math.floor(i / 20) * 86_400_000 + (i % 20) * 3_600_000);
        const status = i % 25 === 0 ? 'cancelled' : 'completed';
        await sql.execute('INSERT INTO sales (id, idempotency_key, data) VALUES ($1, $2, $3)', [
          i, `b${i}`,
          JSON.stringify({
            status, total: 3000, created_by: sellers[i % 3], created_at: day.toISOString(),
            subtotal: 3000, tax: 0, discount: 0, store_id: null, customer_id: null, notes: null,
            items: Array.from({ length: 5 }, (_, k) => ({
              id: k + 1, sale_id: 0, variant_id: list[(i * 7 + k) % 500].id, quantity: 1,
              unit_price: 600, unit_cost: 0, discount: 0, tax: 0, subtotal: 600,
            })),
            item_names: Array.from({ length: 5 }, (_, k) => ({ item_id: k + 1, product_name: 'P', sku: null, attributes: {} })),
            payments: [{ id: 1, sale_id: 0, method: methods[i % 3], amount: 3000 }],
          }),
        ]);
        if (i <= size - unsent) {
          await sql.execute('INSERT INTO sent_sales (sale_id, shift_id, export_row) VALUES ($1, $2, 1)', [i, `S${Math.floor((i - 1) / 30)}`]);
        }
      }
      await sql.execute('COMMIT');
      await sql.execute('ANALYZE');

      const r: Record<string, number> = {};
      await time('catalogo', r, () => db.listProducts());
      await time('ventas pagina 1 (sin filtro)', r, () => db.listSalesPage({ page: 1, pageSize: 20 }));
      await time('ventas por dia', r, () => db.listSalesPage({ dateFrom: '2025-03-01', dateTo: '2025-03-01', page: 1, pageSize: 20 }));
      await time('ventas por vendedor', r, () => db.listSalesPage({ createdBy: 'Laura', page: 1, pageSize: 20 }));
      await time('ventas por medio de pago', r, () => db.listSalesPage({ paymentMethod: 'card', page: 1, pageSize: 20 }));
      await time('ventas por estado', r, () => db.listSalesPage({ status: 'cancelled', page: 1, pageSize: 20 }));
      await time('ventas filtros combinados', r, () => db.listSalesPage({
        status: 'completed', createdBy: 'Pedro', paymentMethod: 'cash', dateFrom: '2024-02-01', dateTo: '2024-12-31', page: 3, pageSize: 20,
      }));
      await time('registrar una venta', r, async () => {
        await db.createSale({
          items: [{ variant_id: list[1].id, quantity: 1 }],
          payments: [{ method: 'cash', amount: list[1].price }], created_by: worker.name,
        }, MOCK_STORES[0].id);
      });
      await time('cierre/envio pendiente', r, () => db.closeWorkday(worker, [], [MOCK_STORES[0]], new Date('2026-12-09T20:00:00Z')), 1);
      appendFileSync(process.env.BENCH_OUT ?? 'bench-result.txt', `BENCH ${size} ventas ${JSON.stringify(r)}\n`);
    }, 600_000);
  }
});
