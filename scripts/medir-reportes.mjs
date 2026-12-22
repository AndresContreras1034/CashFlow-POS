// Mide los reportes por categoría y por producto con un volumen grande, sobre un
// PostgreSQL TEMPORAL (nunca la base real). Carga datos inventados por SQL
// (114.000 ventas en 12 meses por defecto) y mide las dos consultas.
//
//   node scripts/medir-reportes.mjs [ventas=114000]
//   Aplica las migraciones hasta la 060, carga los datos, mide la consulta ANTERIOR, aplica la 061
//   (y las siguientes) y mide la consulta NUEVA. Los tiempos dependen de la máquina: compara
//   «antes» y «después» de una misma corrida.
//   CF_MED_MANTENER=1 deja el servidor temporal encendido para investigar a mano (hay que apagarlo después).
//
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exe = process.platform === "win32" ? ".exe" : "";
const base = process.platform === "win32" ? join(process.env.ProgramFiles ?? "C:\\Program Files", "PostgreSQL") : "/usr/lib/postgresql";
const bin = process.env.PG_BIN ?? join(base, readdirSync(base).filter((n) => existsSync(join(base, n, "bin", `initdb${exe}`))).sort((a, b) => b - a)[0], "bin");
const tool = (n) => join(bin, n + exe);
const args = process.argv.slice(2);
const sales = Number(args.find((a) => /^\d+$/.test(a)) ?? 114000);
const upTo = "060";
const migDir = fileURLToPath(new URL("../src-tauri/migrations/", import.meta.url));
const port = await new Promise((res) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const work = mkdtempSync(join(tmpdir(), "cashflow-med-"));
const pw = randomBytes(12).toString("hex");
const env = { ...process.env, PGPASSWORD: pw };
const run = (cmd, a, o = {}) => spawnSync(cmd, a, { encoding: "utf8", env, ...o });
const psql = (sql, file) => {
  const r = run(tool("psql"), ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q", ...(file ? ["-f", file] : ["-c", sql])]);
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
  return r.stdout;
};
let started = false;
try {
  writeFileSync(join(work, "pw"), pw);
  run(tool("initdb"), ["-D", join(work, "d"), "-U", "postgres", "-E", "UTF8", "--locale=C", "--auth=scram-sha-256", `--pwfile=${join(work, "pw")}`]);
  run(tool("pg_ctl"), ["-D", join(work, "d"), "-l", join(work, "log"), "-o", `-p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c shared_buffers=256MB`, "-w", "start"], { stdio: "ignore" });
  started = true;
  for (const f of readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
    if (f.slice(0, 3) > upTo) break;
    psql(null, join(migDir, f));
  }
  console.log(`Migraciones aplicadas hasta ${upTo}. Cargando ${sales} ventas…`);
  psql(`
    INSERT INTO categories (name) SELECT 'categoria ' || n FROM generate_series(1, 20) n;
    CREATE TEMP TABLE cat AS SELECT row_number() OVER (ORDER BY id) - 1 AS k, id FROM categories WHERE name LIKE 'categoria %';
    INSERT INTO products (category_id, name) SELECT cat.id, 'Producto ' || n FROM generate_series(1, 500) n JOIN cat ON cat.k = n % 20;
    INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
      SELECT n, '{}'::jsonb, '779' || lpad(n::text, 10, '0'), 100000 + (n % 50) * 10000, 1000 FROM generate_series(1, 500) n;
    INSERT INTO sales (subtotal, tax, discount, total, status, created_at, courtesy_reason)
      SELECT 0, 0, 0, CASE WHEN n % 997 = 0 THEN 0 ELSE 1 END, 'completed',
             NOW() - (n::numeric / ${sales} * 365 || ' days')::interval,
             CASE WHEN n % 997 = 0 THEN 'cortesia' END
      FROM generate_series(1, ${sales}) n;
    INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, subtotal, unit_cost, tax)
      SELECT s.id, 1 + ((s.id * 7 + l * 47) % 500), 1 + ((s.id + l) % 5), 100000 + (((s.id * 7 + l * 47) % 500) % 50) * 10000,
             (100000 + (((s.id * 7 + l * 47) % 500) % 50) * 10000) * (1 + ((s.id + l) % 5)),
             CASE WHEN (s.id + l) % 41 = 0 THEN NULL ELSE 60000 END, 0
      FROM sales s, generate_series(1, 5) l WHERE s.id % 3 <> 0 OR l <= 2;
    UPDATE sales s SET subtotal = t.sub, total = CASE WHEN s.total = 0 THEN 0 WHEN s.id % 11 = 0 THEN t.sub - 5000 ELSE t.sub END,
                       discount = CASE WHEN s.id % 11 = 0 AND s.total <> 0 THEN 5000 ELSE 0 END, tax = CASE WHEN s.total = 0 THEN 0 ELSE t.sub * 19 / 119 END
      FROM (SELECT sale_id, SUM(subtotal) sub FROM sale_items GROUP BY sale_id) t WHERE t.sale_id = s.id;
    ANALYZE;`);
  const count = psql("SELECT (SELECT count(*) FROM sales) || ' ventas, ' || (SELECT count(*) FROM sale_items) || ' lineas'").trim();
  console.log(count);
  const sqlFile = (name) => fileURLToPath(new URL(`./sql/${name}`, import.meta.url));
  // Tiempo de cada consulta (psql \timing), `rondas` veces; se informa el mínimo, el menos afectado por otras cargas.
  const measure = (label, file, rondas = 3) => {
    const times = { categoria: [], producto: [] };
    for (let i = 0; i < rondas; i++) {
      const out = run(tool("psql"), ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-f", file]);
      if (out.status !== 0) throw new Error(out.stderr);
      let which = null;
      for (const line of out.stdout.split(/\r?\n/)) {
        if (line.includes("=== POR CATEGORIA")) which = "categoria";
        else if (line.includes("=== POR PRODUCTO")) which = "producto";
        const m = which && line.match(/:\s*([\d.]+,\d+) ms/);
        if (m) times[which].push(Number(m[1].replace(/\./g, "").replace(",", ".")));
      }
    }
    const min = (xs) => (Math.min(...xs) / 1000).toFixed(2);
    console.log(`${label}: por categoría ${min(times.categoria)} s, por producto ${min(times.producto)} s (mínimo de ${rondas}; todas: ${JSON.stringify(times)})`);
  };
  psql("ANALYZE");
  measure("ANTES   (migraciones hasta 060, consulta anterior)", sqlFile("reportes-antes.sql"));
  for (const f of readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
    if (f.slice(0, 3) > upTo) psql(null, join(migDir, f));
  }
  psql("ANALYZE");
  measure("DESPUÉS (con migración 061, consulta nueva)  ", sqlFile("reportes-despues.sql"));
} finally {
  if (process.env.CF_MED_MANTENER) {
    console.log(`MANTENIDO: puerto ${port}, clave ${pw}, carpeta ${work}`);
  } else if (started) spawnSync(tool("pg_ctl"), ["-D", join(work, "d"), "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
  if (!process.env.CF_MED_MANTENER) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
