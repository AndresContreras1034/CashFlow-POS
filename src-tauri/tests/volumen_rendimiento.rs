//! Prueba de VOLUMEN (encargo E7): la escala real del negocio, 3 vendedores × 3 años
//! ≈ 156.000 ventas, ≈ 550.000 líneas y ≈ 1 M de movimientos de inventario.
//!
//! No corre en la CI (`#[ignore]`: siembra cientos de miles de filas). A mano:
//!
//! ```text
//! node scripts/probar-volumen.mjs            # escala completa
//! node scripts/probar-volumen.mjs 3          # 3 % (humo, segundos)
//! ```
//!
//! o directamente `node scripts/probar-bd.mjs --test volumen_rendimiento -- --ignored --nocapture`
//! (variable opcional `CF_VOL_ESCALA` = porcentaje de la escala, 100 por defecto).
//!
//! La siembra es SQL masivo por lotes de 30 días (`generate_series`, solo enteros: los
//! importes son centésimas). Después mide con `Instant` las mismas funciones que usa la app
//! y, con `auto_explain` (si el servidor lo trae), recoge el plan real (`ANALYZE, BUFFERS`)
//! de cada consulta lenta desde el registro del servidor. Cada línea `PERF |` es una medición;
//! `PLAN |` abre los planes de la consulta anterior. La base es la que crea `sqlx::test` y se
//! borra al terminar.

use std::future::Future;
use std::time::Instant;

use chrono::{Duration, NaiveDate, Utc};
use pos_lib::modules::{
    field_team::service as team,
    fiados::service::{self as fiados, FiadoFilter},
    inventory,
    payroll::{calc::PeriodKind, service as payroll},
    reports,
    sales::{self, workday_import},
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool};

const VENDORS: i64 = 3;
/// Ventas por jornada: 3 × ~940 jornadas (lunes–sábado, 3 años) × 56 ≈ 158.000.
const SALES_PER_DAY: i64 = 56;
const CUSTOMERS: i64 = 3000;
const PRODUCTS: i64 = 1000;
/// Una jornada de importación «gorda»: 300 ventas.
const BIG_WORKDAY: usize = 300;

async fn run(pool: &PgPool, sql: &str) -> u64 {
    sqlx::query(sql)
        .execute(pool)
        .await
        .unwrap_or_else(|e| panic!("falló el SQL: {e}\n{sql}"))
        .rows_affected()
}

async fn run2(pool: &PgPool, sql: &str, a: NaiveDate, b: NaiveDate) -> u64 {
    sqlx::query(sql)
        .bind(a)
        .bind(b)
        .execute(pool)
        .await
        .unwrap_or_else(|e| panic!("falló el SQL: {e}\n{sql}"))
        .rows_affected()
}

fn scale() -> i64 {
    std::env::var("CF_VOL_ESCALA")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|v| (1..=100).contains(v))
        .unwrap_or(100)
}

async fn seed_catalog(pool: &PgPool) {
    run(pool, "UPDATE app_settings SET timezone = 'America/Bogota' WHERE id = 1").await;
    run(pool, "INSERT INTO categories (name) SELECT 'categoria ' || n FROM generate_series(1, 20) n").await;
    run(
        pool,
        &format!(
            "INSERT INTO products (id, category_id, name)
             SELECT n, (SELECT id FROM categories ORDER BY id OFFSET (n % 20) LIMIT 1), 'Producto ' || n
               FROM generate_series(1, {PRODUCTS}) n"
        ),
    )
    .await;
    run(
        pool,
        &format!(
            "INSERT INTO product_variants (id, product_id, attributes, barcode, sku, price, cost, stock, stock_min)
             SELECT n, n, '{{}}'::jsonb, '779' || lpad(n::text, 10, '0'), 'SKU-' || n,
                    100000 + (n % 50) * 10000, (100000 + (n % 50) * 10000) / 2, 100000000, 20
               FROM generate_series(1, {PRODUCTS}) n"
        ),
    )
    .await;
    run(pool, "SELECT setval(pg_get_serial_sequence('products', 'id'), (SELECT MAX(id) FROM products))").await;
    run(pool, "SELECT setval(pg_get_serial_sequence('product_variants', 'id'), (SELECT MAX(id) FROM product_variants))").await;
    run(
        pool,
        &format!(
            "INSERT INTO customers (name, address) SELECT 'Tienda ' || n, 'Calle ' || n FROM generate_series(1, {CUSTOMERS}) n"
        ),
    )
    .await;
    run(
        pool,
        "INSERT INTO field_workers (id, name) SELECT 'w' || v, 'Vendedor ' || v FROM generate_series(0, 2) v",
    )
    .await;
    run(
        pool,
        "INSERT INTO payroll_profiles (worker_id, base_salary, salary_period, receives_commission, commission_bps)
         SELECT 'w' || v, 150000000, 'monthly', TRUE, 200 FROM generate_series(0, 2) v",
    )
    .await;
}

/// Un registro por venta (todo el plan de 3 años) en una tabla auxiliar; los lotes la leen.
async fn seed_plan(pool: &PgPool, first: NaiveDate, last: NaiveDate) {
    sqlx::query(&format!(
        "CREATE TABLE vol_plan AS
         SELECT b.*,
                (b.local_ts AT TIME ZONE 'America/Bogota') AS ts,
                1 + ((b.vendor * 977 + b.seq * 61 + extract(doy FROM b.day)::int * 13) % {CUSTOMERS}) AS customer_id,
                3 + (b.sale_id % 2) AS n_lines,
                (b.sale_id % 5 = 0) AS credit,
                ((b.sale_id / 5) % 10) AS pay_k,
                CASE WHEN b.sale_id % 4 = 0 THEN 'transfer' ELSE 'cash' END AS method
           FROM (SELECT (row_number() OVER (ORDER BY d.day, v.vendor, s.seq))::int AS sale_id,
                        v.vendor, d.day, s.seq,
                        'shift-w' || v.vendor || '-' || to_char(d.day, 'YYYYMMDD') AS shift_id,
                        (d.day + time '08:00') + s.seq * interval '8 minutes' AS local_ts
                   FROM (SELECT g::date AS day FROM generate_series($1::date, $2::date, interval '1 day') g) d
                  CROSS JOIN generate_series(0, {}) v(vendor)
                  CROSS JOIN generate_series(1, {SALES_PER_DAY}) s(seq)
                  WHERE extract(dow FROM d.day) <> 0) b",
        VENDORS - 1
    ))
    .bind(first)
    .bind(last)
    .execute(pool)
    .await
    .unwrap();
    run(pool, "CREATE INDEX ON vol_plan (day)").await;
    run(pool, "CREATE INDEX ON vol_plan (shift_id)").await;
    run(pool, "CREATE INDEX ON vol_plan (sale_id)").await;
    run(
        pool,
        "CREATE TABLE vol_lines (sale_id INT, line INT, variant_id INT, qty INT, price BIGINT, subtotal BIGINT, cost BIGINT)",
    )
    .await;
    run(pool, "CREATE INDEX ON vol_lines (sale_id)").await;
}

const SQL_LINES: &str = "INSERT INTO vol_lines
    SELECT p.sale_id, l, v.id, q.qty, v.price, q.qty * v.price, v.cost
      FROM vol_plan p
     CROSS JOIN LATERAL generate_series(1, p.n_lines) l
     CROSS JOIN LATERAL (SELECT 1 + ((p.sale_id + l) % 5) AS qty) q
      JOIN product_variants v ON v.id = 1 + ((p.sale_id * 7 + l * 131) % 1000)
     WHERE p.day >= $1 AND p.day < $2";

const SQL_SALES: &str = "INSERT INTO sales (id, customer_id, subtotal, tax, discount, total, status, created_by, created_at)
    SELECT p.sale_id, p.customer_id, t.total, 0, 0, t.total, 'completed', 'w' || p.vendor, p.ts
      FROM vol_plan p
      JOIN (SELECT sale_id, SUM(subtotal) AS total FROM vol_lines GROUP BY sale_id) t USING (sale_id)
     WHERE p.day >= $1 AND p.day < $2";

const SQL_ITEMS: &str = "INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, subtotal, unit_cost)
    SELECT sale_id, variant_id, qty, price, subtotal, cost FROM vol_lines";

const SQL_PAYMENTS: &str = "INSERT INTO sale_payments (sale_id, method, amount)
    SELECT p.sale_id, p.method::payment_method, s.total
      FROM vol_plan p JOIN sales s ON s.id = p.sale_id
     WHERE NOT p.credit AND p.day >= $1 AND p.day < $2";

const SQL_MOVEMENTS: &str = "INSERT INTO inventory_movements
        (variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, sale_id, created_by, created_at)
    SELECT l.variant_id, 'sale', l.qty, 100000, 100000 - l.qty, l.cost, p.sale_id, 'w' || p.vendor, p.ts
      FROM vol_lines l JOIN vol_plan p ON p.sale_id = l.sale_id";

const SQL_IMPORTS: &str = "INSERT INTO workday_sales_imports
        (device_id, export_id, shift_id, worker_id, source_application, payload_sha256, result, created_at, payload)
    SELECT 'movil-w' || j.vendor, 'exp-' || j.shift_id, j.shift_id, 'w' || j.vendor, 'CashFlow-POS',
           md5(j.shift_id), '{\"imported\":[],\"rejected\":[],\"skipped\":[]}'::jsonb,
           (j.day + time '17:30') AT TIME ZONE 'America/Bogota',
           jsonb_build_object(
             'schema_version', 1, 'export_id', 'exp-' || j.shift_id,
             'exported_at', to_char(j.day, 'YYYY-MM-DD') || 'T18:00:00-05:00',
             'source', jsonb_build_object('application', 'CashFlow-POS', 'device_id', 'movil-w' || j.vendor),
             'worker', jsonb_build_object('id', 'w' || j.vendor, 'name', 'Vendedor ' || j.vendor),
             'route', NULL, 'cash', NULL,
             'shift', jsonb_build_object('id', j.shift_id,
                 'opened_at', to_char(j.day, 'YYYY-MM-DD') || 'T08:00:00-05:00',
                 'closed_at', to_char(j.day, 'YYYY-MM-DD') || 'T17:00:00-05:00',
                 'timezone', 'America/Bogota', 'breaks', '[]'::jsonb),
             'customers_registered', '[]'::jsonb,
             'visits', (SELECT jsonb_agg(jsonb_build_object(
                    'id', 'visit-' || p.shift_id || '-' || p.seq, 'sequence', p.seq, 'planned_stop', NULL,
                    'customer_key', 'local:c' || p.customer_id, 'customer_name', 'Tienda ' || p.customer_id,
                    'arrived_at', to_char(p.local_ts, 'YYYY-MM-DD\"T\"HH24:MI:SS') || '-05:00',
                    'departed_at', NULL, 'outcome', 'invoiced', 'no_sale_reason', NULL, 'location', NULL) ORDER BY p.seq)
                  FROM vol_plan p WHERE p.shift_id = j.shift_id),
             'sales', (SELECT jsonb_agg(jsonb_build_object(
                    'id', 'sale-' || p.shift_id || '-' || p.seq,
                    'invoice', 'W' || p.vendor || '-' || to_char(p.day, 'YYYYMMDD') || '-' || p.seq,
                    'visit_id', 'visit-' || p.shift_id || '-' || p.seq,
                    'customer_key', 'local:c' || p.customer_id,
                    'created_at', to_char(p.local_ts, 'YYYY-MM-DD\"T\"HH24:MI:SS') || '-05:00',
                    'observations', NULL, 'status', 'completed',
                    'subtotal', s.total, 'discount', 0, 'tax', 0, 'total', s.total,
                    'items', (SELECT jsonb_agg(jsonb_build_object(
                          'barcode', '779' || lpad(l.variant_id::text, 10, '0'), 'name', 'Producto ' || l.variant_id,
                          'quantity', l.qty, 'unit_price', l.price, 'discount', 0, 'tax', 0, 'subtotal', l.subtotal))
                        FROM vol_lines l WHERE l.sale_id = p.sale_id),
                    'payments', CASE WHEN p.credit THEN '[]'::jsonb
                                ELSE jsonb_build_array(jsonb_build_object('method', p.method, 'amount', s.total)) END
                  ) ORDER BY p.seq)
                  FROM vol_plan p JOIN sales s ON s.id = p.sale_id WHERE p.shift_id = j.shift_id),
             'summary', jsonb_build_object('visits_count', 56, 'sales_count', 56))
      FROM (SELECT DISTINCT vendor, day, shift_id FROM vol_plan WHERE day >= $1 AND day < $2) j";

const SQL_IMPORTED_SALES: &str = "INSERT INTO imported_workday_sales
        (device_id, source_sale_id, source_export_id, sale_id, source_invoice, imported_at)
    SELECT 'movil-w' || p.vendor, 'sale-' || p.shift_id || '-' || p.seq, 'exp-' || p.shift_id, p.sale_id,
           'W' || p.vendor || '-' || to_char(p.day, 'YYYYMMDD') || '-' || p.seq, p.ts + interval '10 hours'
      FROM vol_plan p WHERE p.day >= $1 AND p.day < $2";

const SQL_FIADOS: &str = "INSERT INTO fiados
        (origin, device_id, source_credit_id, export_id, worker_id, worker_name, customer_id, store_key,
         store_name, source_sale_id, credit_date, due_date, total)
    SELECT 'movil', 'movil-w' || p.vendor, 'cr-' || p.sale_id, 'exp-' || p.shift_id, 'w' || p.vendor,
           'Vendedor ' || p.vendor, p.customer_id, 'local:c' || p.customer_id, 'Tienda ' || p.customer_id,
           'sale-' || p.shift_id || '-' || p.seq, p.day, p.day + 15, s.total
      FROM vol_plan p JOIN sales s ON s.id = p.sale_id
     WHERE p.credit AND p.day >= $1 AND p.day < $2";

/// 70 % de los fiados pagados del todo, 20 % con medio abono, 10 % sin abonos.
const SQL_FIADO_PAYMENTS: &str = "INSERT INTO fiado_payments
        (fiado_id, origin, device_id, source_payment_id, amount, method, paid_at, created_by)
    SELECT f.id, 'movil', f.device_id, 'pay-' || f.source_credit_id,
           CASE WHEN p.pay_k < 7 THEN f.total ELSE f.total / 2 END, 'cash',
           LEAST(p.ts + interval '10 days', NOW()), 'sistema'
      FROM fiados f JOIN vol_plan p ON p.sale_id = substr(f.source_credit_id, 4)::int
     WHERE p.credit AND p.pay_k < 9 AND p.day >= $1 AND p.day < $2";

async fn seed_batches(pool: &PgPool, first: NaiveDate, last: NaiveDate) {
    let mut from = first;
    while from <= last {
        let to = (from + Duration::days(30)).min(last + Duration::days(1));
        run(pool, "TRUNCATE vol_lines").await;
        for sql in [SQL_LINES, SQL_SALES] {
            run2(pool, sql, from, to).await;
        }
        run(pool, SQL_ITEMS).await;
        run2(pool, SQL_PAYMENTS, from, to).await;
        run(pool, SQL_MOVEMENTS).await;
        run2(pool, SQL_IMPORTS, from, to).await;
        run2(pool, SQL_IMPORTED_SALES, from, to).await;
        run2(pool, SQL_FIADOS, from, to).await;
        run2(pool, SQL_FIADO_PAYMENTS, from, to).await;
        from = to;
    }
    run(pool, "DROP TABLE vol_lines").await;
}

/// Compras y entradas manuales hasta completar ~1 M de movimientos.
async fn seed_other_movements(pool: &PgPool, percent: i64) {
    let purchases = (300 * percent / 100).max(1);
    let manual = (150 * percent / 100).max(1);
    for (kind, n) in [("purchase", purchases), ("manual_in", manual)] {
        run(
            pool,
            &format!(
                "INSERT INTO inventory_movements
                     (variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, created_by, created_at)
                 SELECT v.id, '{kind}', 10 + (g % 40), 1000, 1010 + (g % 40), v.cost, 'admin',
                        NOW() - ((g * 3 + v.id % 3) || ' days')::interval
                   FROM product_variants v CROSS JOIN generate_series(1, {n}) g"
            ),
        )
        .await;
    }
}

async fn counts(pool: &PgPool) {
    for table in [
        "sales", "sale_items", "sale_payments", "inventory_movements", "workday_sales_imports",
        "imported_workday_sales", "fiados", "fiado_payments", "customers",
    ] {
        let (n, size): (i64, i64) = sqlx::query_as(&format!(
            "SELECT COUNT(*)::bigint, pg_total_relation_size('{table}')::bigint FROM {table}"
        ))
        .fetch_one(pool)
        .await
        .unwrap();
        println!("SIEMBRA | {table} | {n} filas | {} MB", size / 1_000_000);
    }
    let size: i64 = sqlx::query_scalar("SELECT pg_database_size(current_database())")
        .fetch_one(pool)
        .await
        .unwrap();
    println!("SIEMBRA | base completa | {} MB", size / 1_000_000);
}

// ---------------------------------------------------------------- medición

struct Probe {
    pool: PgPool,
    log: Option<String>,
    offset: i64,
    rows: Vec<(String, f64, f64)>,
}

impl Probe {
    /// Activa `auto_explain` en la base (conexiones nuevas) y devuelve el sondeo.
    async fn new(admin: &PgPool) -> Self {
        let name: String = sqlx::query_scalar("SELECT current_database()").fetch_one(admin).await.unwrap();
        let mut log = None;
        let ok = sqlx::query(&format!(
            "ALTER DATABASE \"{name}\" SET session_preload_libraries = 'auto_explain'"
        ))
        .execute(admin)
        .await
        .is_ok();
        if ok {
            for setting in [
                "auto_explain.log_min_duration = '30ms'",
                "auto_explain.log_analyze = on",
                "auto_explain.log_buffers = on",
                "auto_explain.log_timing = off",
                "auto_explain.log_nested_statements = on",
            ] {
                sqlx::query(&format!("ALTER DATABASE \"{name}\" SET {setting}"))
                    .execute(admin)
                    .await
                    .unwrap_or_else(|e| panic!("{setting}: {e}"));
            }
            let dir: String = sqlx::query_scalar("SHOW data_directory").fetch_one(admin).await.unwrap();
            log = Some(format!("{dir}/../postgres.log"));
        } else {
            println!("AVISO | auto_explain no disponible: solo se mide el tiempo");
        }
        let options = admin.connect_options().as_ref().clone();
        let pool = PgPoolOptions::new().max_connections(8).connect_with(options).await.unwrap();
        let mut probe = Probe { pool, log, offset: 0, rows: Vec::new() };
        if let Some(path) = &probe.log {
            probe.offset = sqlx::query_scalar("SELECT (pg_stat_file($1)).size")
                .bind(path)
                .fetch_one(admin)
                .await
                .unwrap_or(0);
        }
        probe
    }

    /// 1.ª ejecución (en frío relativo) y mediana de `runs`; imprime los planes nuevos.
    async fn measure<T, F, Fut>(&mut self, label: &str, runs: usize, mut operation: F) -> T
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = T>,
    {
        let mut times = Vec::new();
        let mut last = None;
        for _ in 0..runs {
            let start = Instant::now();
            last = Some(operation().await);
            times.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        let first = times[0];
        times.sort_by(f64::total_cmp);
        let median = times[times.len() / 2];
        println!("PERF | {label} | mediana {median:.0} ms | primera {first:.0} ms");
        self.rows.push((label.to_string(), median, first));
        self.plans(label).await;
        last.unwrap()
    }

    async fn plans(&mut self, label: &str) {
        let Some(path) = self.log.clone() else { return };
        let size: i64 = sqlx::query_scalar("SELECT (pg_stat_file($1)).size")
            .bind(&path)
            .fetch_one(&self.pool)
            .await
            .unwrap_or(self.offset);
        if size <= self.offset {
            return;
        }
        let bytes: Vec<u8> = sqlx::query_scalar("SELECT pg_read_binary_file($1, $2, $3)")
            .bind(&path)
            .bind(self.offset)
            .bind(size - self.offset)
            .fetch_one(&self.pool)
            .await
            .unwrap_or_default();
        self.offset = size;
        let text = String::from_utf8_lossy(&bytes);
        let text: String = text.chars().take(24_000).collect();
        println!("PLAN | {label}\n{text}\nFIN-PLAN | {label}");
    }
}

fn filter<T: DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}

fn workday(run: &str, salt: i64, today: NaiveDate, stores: usize) -> Value {
    let worker = "w0";
    let shift = format!("shift-{worker}-{run}");
    let (mut customers, mut visits, mut sales_list) = (Vec::new(), Vec::new(), Vec::new());
    let mut day_total: i64 = 0;
    for store in 0..stores {
        let key = format!("local:{run}-store-{store}");
        let time = format!("{today}T{:02}:{:02}:00-05:00", 8 + store / 60, store % 60);
        customers.push(json!({
            "key": key, "registered_at": time, "name": format!("Tienda gorda {run} {store}"),
            "document_type": null, "document_number": null, "phone": null, "email": null,
            "address": format!("Calle {store}"), "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": worker
        }));
        visits.push(json!({
            "id": format!("visit-{run}-{store}"), "sequence": store + 1, "planned_stop": null,
            "customer_key": key, "customer_name": format!("Tienda gorda {run} {store}"),
            "arrived_at": time, "departed_at": null, "checkin_method": "manual", "location": null,
            "outcome": "invoiced", "no_sale_reason": null, "notes": null
        }));
        let mut items = Vec::new();
        let mut total: i64 = 0;
        for line in 0..4usize {
            let id = 1 + (store * 13 + line * 47) % PRODUCTS as usize;
            let price = 100_000 + (id as i64 % 50) * 10_000 + salt * 1_000; // la sal evita el choque «ya recibida» por contenido
            let quantity = 1 + ((store + line) % 5) as i64;
            total += price * quantity;
            items.push(json!({
                "barcode": format!("779{id:010}"), "name": format!("Producto {id}"),
                "quantity": quantity, "unit_price": price, "discount": 0, "tax": 0,
                "subtotal": price * quantity
            }));
        }
        day_total += total;
        sales_list.push(json!({
            "id": format!("sale-{shift}-{store}"), "invoice": format!("G-{run}-{store}"),
            "visit_id": format!("visit-{run}-{store}"), "customer_key": key, "created_at": time,
            "observations": null, "status": "completed", "subtotal": total, "discount": 0,
            "tax": 0, "total": total, "items": items,
            "payments": [{ "method": "cash", "amount": total }]
        }));
    }
    json!({
        "schema_version": 1, "export_id": format!("exp-{shift}"),
        "exported_at": format!("{today}T18:00:00-05:00"),
        "source": { "application": "CashFlow-POS", "device_id": "movil-w0" },
        "worker": { "id": worker, "name": "Vendedor 0" }, "route": null,
        "shift": {
            "id": shift, "opened_at": format!("{today}T08:00:00-05:00"),
            "closed_at": format!("{today}T17:00:00-05:00"), "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null, "customers_registered": customers, "visits": visits, "sales": sales_list,
        "summary": { "visits_count": stores, "sales_count": stores, "sales_total": day_total }
    })
}

#[sqlx::test(migrations = "./migrations")]
#[ignore]
async fn volumen_rendimiento(pool: PgPool) {
    let percent = scale();
    let today: NaiveDate = sqlx::query_scalar("SELECT (NOW() AT TIME ZONE 'America/Bogota')::date")
        .fetch_one(&pool)
        .await
        .unwrap();
    // La jornada de hoy se importa al final: la siembra llega hasta antier.
    let last = today - Duration::days(2);
    let span = 1094 * percent / 100;
    let first = last - Duration::days(span);

    let t = Instant::now();
    seed_catalog(&pool).await;
    seed_plan(&pool, first, last).await;
    seed_batches(&pool, first, last).await;
    seed_other_movements(&pool, percent).await;
    run(&pool, "DROP TABLE vol_plan").await;
    run(
        &pool,
        "SELECT setval(pg_get_serial_sequence('sales', 'id'), (SELECT MAX(id) FROM sales))",
    )
    .await;
    run(&pool, "ANALYZE").await;
    println!("SIEMBRA | tiempo total | {:.0} s | escala {percent} %", t.elapsed().as_secs_f64());
    counts(&pool).await;

    let mut probe = Probe::new(&pool).await;
    let p = probe.pool.clone();
    let p = &p;
    let month = today - Duration::days(29);
    let year = today - Duration::days(364);
    let two_years = today - Duration::days(731); // MAX_RANGE_DAYS = 732
    // El lunes de la semana pasada y su domingo.
    let week_start = {
        let seven = today - Duration::days(7);
        let weekday: i64 = seven.format("%u").to_string().parse().unwrap();
        seven - Duration::days(weekday - 1)
    };

    // --- reportes de rango largo ---
    for (name, from) in [("30 días", month), ("1 año", year), ("2 años (máximo)", two_years)] {
        let value = json!({ "date_from": from, "date_to": today, "compare_previous": true });
        macro_rules! report {
            ($label:literal, $function:ident) => {
                probe
                    .measure(&format!("reporte {} ({name})", $label), 3, || async {
                        reports::service::$function(p, filter(value.clone())).await.unwrap()
                    })
                    .await
            };
        }
        report!("indicadores", get_dashboard_kpis);
        report!("serie de ventas (día/mes)", get_sales_series);
        report!("métodos de pago", get_sales_by_payment_method);
        report!("mapa de calor", get_sales_heatmap);
        report!("productos más vendidos", get_top_products);
        report!("por categoría", get_sales_by_category);
        report!("mejores clientes", get_top_customers);
        report!("con y sin cliente", get_customer_sales_split);
        report!("sin movimiento", get_stale_products);
    }
    probe.measure("reporte valor del inventario", 3, || async {
        reports::service::get_inventory_valuation(p, filter(json!({ "date_from": month, "date_to": today }))).await.unwrap()
    }).await;
    probe.measure("reporte rotación (1 año)", 3, || async {
        reports::service::get_inventory_turnover(p, filter(json!({ "date_from": year, "date_to": today }))).await.unwrap()
    }).await;
    probe.measure("ventas por vendedor y mes (36 meses)", 3, || async {
        team::worker_sales(p, 36).await.unwrap()
    }).await;
    // --- ventas (lista por día / filtros) ---
    for (label, value) in [
        ("ventas: primera página", json!({})),
        ("ventas: un día", json!({ "date_from": today - Duration::days(3), "date_to": today - Duration::days(3) })),
        ("ventas: último mes", json!({ "date_from": month, "date_to": today })),
        ("ventas: un año por efectivo", json!({ "date_from": year, "date_to": today, "payment_method": "cash" })),
        ("ventas: página 2000", json!({ "page": 2000 })),
    ] {
        probe.measure(label, 3, || async {
            sales::service::list_sales(p, filter(value.clone())).await.unwrap()
        }).await;
    }

    // --- cierre semanal y tablero de jornadas ---
    let week_end = week_start + Duration::days(6);
    probe.measure("cierre semanal: tablero de la semana (detalle)", 3, || async {
        team::workday_board(p, week_start, week_end).await.unwrap()
    }).await;
    probe.measure("cierre semanal: tablero de la semana (resumen)", 3, || async {
        team::workday_board_summary(p, week_start, week_end).await.unwrap()
    }).await;
    probe.measure("tablero de jornadas: 60 días (resumen)", 3, || async {
        team::workday_board_summary(p, today - Duration::days(60), today).await.unwrap()
    }).await;
    probe.measure("tablero de jornadas: 1 día (detalle)", 3, || async {
        team::workday_board(p, today - Duration::days(3), today - Duration::days(3)).await.unwrap()
    }).await;

    // --- Cuentas / fiados ---
    let pending = || FiadoFilter { today, status: Some("pending".into()), search: None, worker_id: None, customer_id: None };
    let all = || FiadoFilter { today, status: None, search: None, worker_id: None, customer_id: None };
    let list = probe.measure("fiados: lista «pendientes»", 3, || async { fiados::list(p, pending()).await.unwrap() }).await;
    probe.measure("fiados: lista sin filtro (tope 2.000)", 3, || async { fiados::list(p, all()).await.unwrap() }).await;
    probe.measure("fiados: lista buscando una tienda", 3, || async {
        fiados::list(p, FiadoFilter { search: Some("Tienda 17".into()), ..pending() }).await.unwrap()
    }).await;
    probe.measure("fiados: lista de un vendedor", 3, || async {
        fiados::list(p, FiadoFilter { worker_id: Some("w1".into()), ..pending() }).await.unwrap()
    }).await;
    let totals = probe.measure("fiados: get_fiado_totals (totals)", 3, || async { fiados::totals(p, today).await.unwrap() }).await;
    println!("PERF | fiados: filas listadas {} / abiertos {} / me deben {}", list.data.len(), totals.open_count, totals.balance);
    let id = list.data.first().map(|f| f.id).unwrap_or(1);
    probe.measure("fiados: detalle de uno (get)", 5, || async { fiados::get(p, id, today).await.unwrap() }).await;

    // --- kardex ---
    for (label, value) in [
        ("kardex: primera página (todos)", json!({})),
        ("kardex: un producto (variante)", json!({ "variant_id": 7 })),
        ("kardex: un producto (product_id)", json!({ "product_id": 7 })),
        ("kardex: un producto, último año", json!({ "variant_id": 7, "date_from": year, "date_to": today })),
        ("kardex: todos, último mes", json!({ "date_from": month, "date_to": today })),
        ("kardex: solo ventas, página 3000", json!({ "movement_type": "sale", "page": 3000 })),
    ] {
        probe.measure(label, 3, || async {
            inventory::service::get_kardex(p, filter(value.clone())).await.unwrap()
        }).await;
    }

    // --- nómina del período ---
    for (label, kind, on) in [
        ("nómina: semana pasada", PeriodKind::Weekly, today - Duration::days(7)),
        ("nómina: quincena pasada", PeriodKind::Biweekly, today - Duration::days(16)),
        ("nómina: mes pasado", PeriodKind::Monthly, today - Duration::days(32)),
    ] {
        probe.measure(label, 3, || async { payroll::preview(p, kind, on).await.unwrap() }).await;
    }

    // --- antes/después del índice de la migración 089: mismo resultado, otro plan ---
    // Misma consulta que usa la importación para detectar «ya recibida» por contenido.
    const DEDUPE: &str = "SELECT s.id, i.source_invoice FROM imported_workday_sales i
         JOIN sales s ON s.id = i.sale_id
         WHERE i.device_id = $1 AND i.source_export_id <> $2
           AND s.created_at = $3 AND s.total = $4
           AND regexp_replace(i.source_sale_id, '^.*-', '') = regexp_replace($5, '^.*-', '')";
    let sample: Vec<(String, chrono::DateTime<Utc>, i64, String, String)> = sqlx::query_as(
        "SELECT i.device_id, s.created_at, s.total::bigint, i.source_sale_id, i.source_export_id
         FROM imported_workday_sales i JOIN sales s ON s.id = i.sale_id
         ORDER BY i.sale_id DESC LIMIT 60",
    )
    .fetch_all(p)
    .await
    .unwrap();
    let mut answers = Vec::new();
    for with_index in [false, true] {
        if with_index {
            run(p, include_str!("../migrations/089_indices_volumen.sql")).await;
            run(p, "ANALYZE imported_workday_sales").await;
        } else {
            run(p, "DROP INDEX IF EXISTS idx_iws_sale").await;
        }
        let start = Instant::now();
        let mut found: Vec<Vec<(i32, String)>> = Vec::new();
        for (device, at, total, sale_id, export) in &sample {
            // Se busca como «otra jornada»: un export distinto del propio.
            let rows: Vec<(i32, String)> = sqlx::query_as(DEDUPE)
                .bind(device).bind(format!("{export}-otro")).bind(at).bind(total).bind(sale_id)
                .fetch_all(p).await.unwrap();
            found.push(rows);
        }
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        println!("PERF | 089 dedupe por contenido x{} {} | {ms:.0} ms total", sample.len(), if with_index { "CON índice" } else { "SIN índice" });
        answers.push(found);
    }
    assert!(answers[0].iter().any(|r| !r.is_empty()), "la muestra debe encontrar filas");
    assert_eq!(answers[0], answers[1], "el índice no debe cambiar ningún resultado");

    // --- importación de una jornada de 300 ventas sobre la base grande ---
    let stamp = Utc::now().timestamp_millis();
    let files: Vec<Value> = (0..3).map(|i| workday(&format!("g{stamp}-{i}"), i as i64 + 1, today, BIG_WORKDAY)).collect();
    let mut next = files.iter().cloned();
    probe.measure("importar jornada de 300 ventas (base grande)", 3, || {
        let file = next.next().unwrap();
        async {
            let report = workday_import::import_workday_sales(p, file).await.unwrap();
            assert_eq!(report.imported.len(), BIG_WORKDAY, "rechazadas: {:?} omitidas: {:?}", report.rejected, report.skipped.iter().take(3).collect::<Vec<_>>());
        }
    }).await;
    probe.measure("importar de nuevo un archivo ya recibido", 3, || async {
        workday_import::import_workday_sales(p, files[0].clone()).await.unwrap()
    }).await;

    println!("\n| Consulta | mediana ms | primera ms |\n| --- | ---: | ---: |");
    for (label, median, first) in &probe.rows {
        println!("| {label} | {median:.0} | {first:.0} |");
    }
    let over: Vec<_> = probe.rows.iter().filter(|r| r.1 > 500.0).map(|r| r.0.clone()).collect();
    println!("SUPERAN 500 ms: {over:?}");
}
