//! Medición de rendimiento: 3 vendedores, 30 tiendas de 10 líneas al día,
//! 300 días por año, cargados por el camino real de importación.
//! No corre en la CI (tarda varios minutos). Ver `docs/RENDIMIENTO.md`.
//!
//! ```text
//! DATABASE_URL=postgres://postgres@localhost:5432/postgres \
//!   cargo test --test performance -- --ignored --nocapture
//! ```
//!
//! Variables opcionales:
//! - `CF_PERF_DB`: nombre de la base (debe empezar por `cf_perf_`). Solo se
//!   cargan las jornadas que le falten.
//! - `CF_PERF_DAYS`: jornadas por vendedor (300 = un año, 900 = tres).
//! - `CF_PERF_KEEP=1`: no la borra al acabar.
//! - `CF_PERF_BACKUP=1`: mide también respaldo y restauración.
//!
//! Solo crea y borra bases `cf_perf_*`; nunca la de `DATABASE_URL`.

use std::future::Future;
use std::path::PathBuf;
use std::time::Instant;

use chrono::{Duration, NaiveDate, Utc};
use pos_lib::modules::{
    audit, backup,
    field_team::service as team,
    inventory, reports,
    sales::{self, workday_import},
};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, Connection, PgConnection, PgPool};

const VENDORS: usize = 3;
const STORES_PER_DAY: usize = 30;
const LINES: usize = 10;
const DAYS_PER_YEAR: usize = 300;
/// Cada vendedor rota entre seis rutas de 30 tiendas.
const ROUTES: usize = 6;
const PRODUCTS: usize = 500;

fn barcode(product: usize) -> String {
    format!("779{product:010}")
}

fn price(product: usize) -> i64 {
    100_000 + (product as i64 % 50) * 10_000
}

/// Jornada con la forma que exporta el celular. `run` distingue las jornadas
/// extra de las de los años cargados.
fn workday(vendor: usize, day: usize, date: NaiveDate, run: &str) -> Value {
    let worker = format!("w{vendor}");
    let shift = format!("shift-{worker}-{run}{day}");
    let route = day % ROUTES;
    let mut customers = Vec::new();
    let mut visits = Vec::new();
    let mut sales = Vec::new();
    let mut day_total = 0;
    for store in 0..STORES_PER_DAY {
        let key = format!("local:store-{vendor}-{route}-{store}");
        let name = format!("Tienda {vendor}-{route}-{store}");
        let time = format!("{date}T{:02}:{:02}:00-05:00", 8 + store / 4, store % 4 * 15);
        // El PC exige que cada tienda visitada venga en el archivo.
        customers.push(json!({
            "key": key, "registered_at": time, "name": name,
            "document_type": null, "document_number": null, "phone": null,
            "email": null, "address": format!("Calle {store}"), "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 },
            "created_by_worker_id": worker
        }));
        visits.push(json!({
            "id": format!("visit-{worker}-{run}{day}-{store}"), "sequence": store + 1,
            "planned_stop": null, "customer_key": key, "customer_name": name,
            "arrived_at": time, "departed_at": null, "checkin_method": "manual",
            "location": null, "outcome": "invoiced", "no_sale_reason": null, "notes": null
        }));
        let mut items = Vec::new();
        let mut total = 0;
        for line in 0..LINES {
            let product = (day * 7 + store * 13 + vendor * 101 + line * 47) % PRODUCTS;
            let quantity = 1 + ((day + store + line) % 5) as i64;
            let subtotal = price(product) * quantity;
            total += subtotal;
            // Cada décima jornada trae una venta que el PC no puede aceptar.
            let code = if day % 10 == 9 && store == 0 && line == 0 {
                format!("000-sin-producto-{run}{vendor}-{day}")
            } else {
                barcode(product)
            };
            items.push(json!({
                "barcode": code, "name": format!("Producto {product}"),
                "quantity": quantity, "unit_price": price(product),
                "discount": 0, "tax": 0, "subtotal": subtotal
            }));
        }
        day_total += total;
        sales.push(json!({
            "id": format!("sale-{shift}-{}", day * STORES_PER_DAY + store + 1),
            "invoice": format!("W{vendor}-{run}{day}-{store}"),
            "visit_id": format!("visit-{worker}-{run}{day}-{store}"),
            "customer_key": key, "created_at": time, "observations": null,
            "status": "completed", "subtotal": total, "discount": 0, "tax": 0,
            "total": total, "items": items,
            "payments": [{ "method": "cash", "amount": total }]
        }));
    }
    json!({
        "schema_version": 1,
        "export_id": format!("exp-{shift}"),
        "exported_at": format!("{date}T18:00:00-05:00"),
        "source": { "application": "CashFlow-POS", "device_id": format!("movil-{worker}") },
        "worker": { "id": worker, "name": format!("Vendedor {vendor}") },
        "route": null,
        "shift": {
            "id": shift,
            "opened_at": format!("{date}T08:00:00-05:00"),
            "closed_at": format!("{date}T17:00:00-05:00"),
            "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": customers,
        "visits": visits,
        "sales": sales,
        "summary": {
            "visits_count": STORES_PER_DAY, "sales_count": STORES_PER_DAY,
            "sales_total": day_total
        }
    })
}

async fn seed_catalog(pool: &PgPool) {
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 1900 WHERE id = 1")
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO categories (name) SELECT 'categoria ' || n FROM generate_series(1, 20) n",
    )
    .execute(pool)
    .await
    .unwrap();
    for product in 0..PRODUCTS {
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO products (category_id, name)
             SELECT id, $2 FROM categories ORDER BY id OFFSET $1 LIMIT 1 RETURNING id",
        )
        .bind((product % 20) as i64)
        .bind(format!("Producto {product}"))
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO product_variants
                 (product_id, attributes, barcode, sku, price, cost, stock, stock_min)
             VALUES ($1, '{}'::jsonb, $2, $3, $4, $5, $6, 20)",
        )
        .bind(id)
        .bind(barcode(product))
        .bind(format!("SKU-{product}"))
        .bind(price(product))
        .bind(price(product) / 2)
        .bind(if product % 25 == 0 { 5 } else { 100_000 })
        .execute(pool)
        .await
        .unwrap();
    }
}

/// Repite la operación y devuelve el último resultado; informa la mediana.
async fn measure<T, F, Fut>(label: &str, runs: usize, mut operation: F) -> T
where
    F: FnMut() -> Fut,
    Fut: Future<Output = T>,
{
    let mut times = Vec::with_capacity(runs);
    let mut last = None;
    for _ in 0..runs {
        let start = Instant::now();
        last = Some(operation().await);
        times.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    times.sort_by(f64::total_cmp);
    println!("PERF | {label} | {:.0} ms", times[times.len() / 2]);
    last.unwrap()
}

fn filter<T: DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}

/// Una jornada nueva de hoy por cada vendedor: la mediana de las tres.
async fn measure_import(pool: &PgPool, label: &str, today: NaiveDate) {
    let run = format!("x{}-", Utc::now().timestamp_millis());
    // Cada medición usa otro contenido: si no, serían ventas ya recibidas. Es
    // múltiplo de 10 más 0 para que no traiga la venta rechazada.
    let received: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM workday_sales_imports")
        .fetch_one(pool)
        .await
        .unwrap();
    let day = received as usize * 10;
    let files: Vec<Value> = (0..VENDORS)
        .map(|vendor| workday(vendor, day, today, &run))
        .collect();
    let mut next = files.iter().cloned();
    measure(label, VENDORS, || {
        let file = next.next().unwrap();
        async {
            let report = workday_import::import_workday_sales(pool, file)
                .await
                .unwrap();
            assert_eq!(report.imported.len(), STORES_PER_DAY);
        }
    })
    .await;
    measure("volver a cargar un archivo ya recibido", 3, || async {
        workday_import::import_workday_sales(pool, files[0].clone())
            .await
            .unwrap()
    })
    .await;
    // El celular restauró un respaldo y volvió a cerrar: mismas ventas, otros ids.
    let mut again = files[0].clone();
    again["export_id"] = json!(format!("{}-bis", again["export_id"].as_str().unwrap()));
    for sale in again["sales"].as_array_mut().unwrap() {
        let id = sale["id"].as_str().unwrap();
        let local = id.rsplit('-').next().unwrap();
        sale["id"] = json!(format!("sale-{run}bis-{local}"));
    }
    measure(
        "importar el mismo día cerrado otra vez (30 repetidas)",
        1,
        || async {
            let report = workday_import::import_workday_sales(pool, again.clone())
                .await
                .unwrap();
            assert_eq!(report.skipped.len(), STORES_PER_DAY);
        },
    )
    .await;
}

async fn measure_screens(pool: &PgPool, today: NaiveDate) {
    let month = today - Duration::days(29);
    let year = today - Duration::days(364);

    for (label, value) in [
        ("ventas: primera página", json!({})),
        ("ventas: página 500", json!({ "page": 500 })),
        (
            "ventas: último mes",
            json!({ "date_from": month, "date_to": today }),
        ),
        (
            "ventas: por método de pago",
            json!({ "payment_method": "cash" }),
        ),
        ("ventas: por cliente", json!({ "customer_id": 1 })),
        ("ventas: por número", json!({ "sale_id": 100 })),
    ] {
        measure(label, 5, || async {
            sales::service::list_sales(pool, filter(value.clone()))
                .await
                .unwrap()
        })
        .await;
    }

    // Dos años es el rango más largo que admiten los reportes.
    let two_years = today - Duration::days(729);
    for (name, from) in [
        ("30 días", month),
        ("un año", year),
        ("dos años", two_years),
    ] {
        let value = json!({ "date_from": from, "date_to": today, "compare_previous": true });
        macro_rules! report {
            ($label:literal, $function:ident) => {
                measure(&format!("{} ({name})", $label), 3, || async {
                    reports::service::$function(pool, filter(value.clone()))
                        .await
                        .unwrap()
                })
                .await
            };
        }
        report!("reportes: indicadores", get_dashboard_kpis);
        report!("reportes: serie de ventas", get_sales_series);
        report!("reportes: métodos de pago", get_sales_by_payment_method);
        report!("reportes: mapa de calor", get_sales_heatmap);
        report!("reportes: productos más vendidos", get_top_products);
        report!("reportes: por categoría", get_sales_by_category);
        report!("reportes: mejores clientes", get_top_customers);
        report!("reportes: con y sin cliente", get_customer_sales_split);
        report!("reportes: sin movimiento", get_stale_products);
        report!("reportes: valor del inventario", get_inventory_valuation);
        report!("reportes: rotación", get_inventory_turnover);
        report!("reportes: alertas de existencias", get_stock_alerts);
    }
    measure("reportes: ventas por vendedor (12 meses)", 3, || async {
        team::worker_sales(pool, 12).await.unwrap()
    })
    .await;

    measure("inventario: lista de productos", 5, || async {
        inventory::service::list_products(pool, filter(json!({})))
            .await
            .unwrap()
    })
    .await;
    measure("inventario: buscar producto", 5, || async {
        inventory::service::search_variants(pool, "Producto 42")
            .await
            .unwrap()
    })
    .await;
    for (label, value) in [
        ("kardex: primera página", json!({})),
        ("kardex: un producto", json!({ "variant_id": 1 })),
        (
            "kardex: último mes",
            json!({ "date_from": month, "date_to": today }),
        ),
    ] {
        measure(label, 5, || async {
            inventory::service::get_kardex(pool, filter(value.clone()))
                .await
                .unwrap()
        })
        .await;
    }
    measure("inventario: existencias bajas", 5, || async {
        inventory::service::get_low_stock(pool).await.unwrap()
    })
    .await;
    measure("inventario: exportar a Excel (datos)", 3, || async {
        inventory::repository::get_export_rows(pool).await.unwrap()
    })
    .await;
    measure("inventario: foto para el celular", 5, || async {
        workday_import::inventory_snapshot(pool).await.unwrap()
    })
    .await;

    measure("trabajadores: detalle de un día", 3, || async {
        team::workday_board(pool, today - Duration::days(2), today - Duration::days(2))
            .await
            .unwrap()
    })
    .await;
    let board = measure("trabajadores: panel de 60 días", 3, || async {
        team::workday_board_summary(pool, today - Duration::days(60), today + Duration::days(1))
            .await
            .unwrap()
    })
    .await;
    println!(
        "PERF | trabajadores: datos que viajan a la pantalla | {} KB",
        serde_json::to_vec(&board).unwrap().len() / 1024
    );
    measure("trabajadores: tiendas de ruta", 5, || async {
        team::list_route_stores(pool).await.unwrap()
    })
    .await;

    for (label, value) in [
        ("auditoría: primera página", json!({})),
        ("auditoría: buscar texto", json!({ "search": "W1-100" })),
    ] {
        measure(label, 3, || async {
            audit::repository::list_events(pool, &filter(value.clone()))
                .await
                .unwrap()
        })
        .await;
    }
}

async fn measure_pending(pool: &PgPool) {
    let pending = measure("ventas por resolver: lista", 5, || async {
        workday_import::list_pending_sales(pool).await.unwrap()
    })
    .await;
    println!(
        "PERF | ventas por resolver: cuántas hay | {}",
        pending.len()
    );
    let Some(first) = pending.first() else {
        return;
    };
    measure("ventas por resolver: reintentar", 3, || async {
        workday_import::retry_import(pool, &first.device_id, &first.export_id)
            .await
            .unwrap()
    })
    .await;
    measure("ventas por resolver: descartar", 1, || async {
        workday_import::dismiss_sale(
            pool,
            &first.device_id,
            &first.export_id,
            &first.source_sale_id,
            "medición",
        )
        .await
        .unwrap()
    })
    .await;
}

async fn measure_backup(pool: PgPool) {
    let dir: PathBuf = std::env::temp_dir().join(format!("cashflow-perf-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // Sin cifrado: no depende del Administrador de credenciales.
    sqlx::query("UPDATE backup_settings SET encrypt_enabled = FALSE WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();
    let record = measure("respaldo", 1, || async {
        backup::service::run_backup(
            &pool,
            &dir,
            backup::models::BackupKind::Manual,
            Some("rendimiento".into()),
        )
        .await
        .unwrap()
    })
    .await;
    assert_eq!(record.status, "success");
    let file = PathBuf::from(record.file_path.unwrap());
    println!(
        "PERF | respaldo: tamaño | {:.1} MB",
        std::fs::metadata(&file).unwrap().len() as f64 / 1_048_576.0
    );
    measure("restauración", 1, || {
        let pool = pool.clone();
        let (dir, file) = (dir.clone(), file.clone());
        async move {
            backup::restore::restore_without_restart(
                pool,
                dir,
                file,
                None,
                Some("rendimiento".into()),
            )
            .await
            .unwrap()
        }
    })
    .await;
    let _ = std::fs::remove_dir_all(&dir);
}

async fn admin_query(master: &str, sql: &str) {
    let mut admin = PgConnection::connect(master).await.unwrap();
    sqlx::query(sql).execute(&mut admin).await.unwrap();
    admin.close().await.unwrap();
}

#[tokio::test]
#[ignore = "medición manual: tarda varios minutos"]
async fn one_year_of_workdays() {
    let _ = dotenvy::dotenv();
    let master = std::env::var("DATABASE_URL").expect("DATABASE_URL es obligatoria");
    let name =
        std::env::var("CF_PERF_DB").unwrap_or_else(|_| format!("cf_perf_{}", std::process::id()));
    assert!(
        name.starts_with("cf_perf_")
            && name.len() <= 26
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'),
        "CF_PERF_DB debe empezar por cf_perf_"
    );
    let mut url = url::Url::parse(&master).expect("DATABASE_URL válida");
    url.set_path(&format!("/{name}"));
    let url = url.to_string();

    let mut admin = PgConnection::connect(&master).await.unwrap();
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1)")
            .bind(&name)
            .fetch_one(&mut admin)
            .await
            .unwrap();
    admin.close().await.unwrap();
    if !exists {
        admin_query(&master, &format!("CREATE DATABASE \"{name}\"")).await;
    }
    // El respaldo y la restauración leen la conexión de DATABASE_URL.
    std::env::set_var("DATABASE_URL", &url);
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();

    let today: NaiveDate = sqlx::query_scalar("SELECT (NOW() AT TIME ZONE 'America/Bogota')::DATE")
        .fetch_one(&pool)
        .await
        .unwrap();
    let days: usize = std::env::var("CF_PERF_DAYS")
        .map(|value| value.parse().expect("CF_PERF_DAYS es un número"))
        .unwrap_or(DAYS_PER_YEAR);
    // Las jornadas extra de las mediciones llevan `-x` en el id.
    let loaded: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM workday_sales_imports WHERE export_id NOT LIKE '%-x%'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let loaded = loaded as usize;
    assert_eq!(
        loaded % VENDORS,
        0,
        "carga a medias: borra la base y repite"
    );
    if loaded == 0 {
        seed_catalog(&pool).await;
        measure_import(&pool, "importar una jornada (base vacía)", today).await;
        println!("--- base vacía (una jornada por vendedor) ---");
        measure_screens(&pool, today).await;
    }
    let start = Instant::now();
    let first = loaded / VENDORS;
    for day in first..days {
        // 300 jornadas repartidas en cada año, de la más reciente a la más vieja.
        let date = today - Duration::days((day * 365 / DAYS_PER_YEAR + 1) as i64);
        for vendor in 0..VENDORS {
            workday_import::import_workday_sales(&pool, workday(vendor, day, date, ""))
                .await
                .unwrap();
        }
        if day % 100 == 99 {
            println!("{} días en {:.0?}", day + 1, start.elapsed());
        }
    }
    if first < days {
        println!(
            "PERF | carga de {} jornadas | {:.0} s",
            (days - first) * VENDORS,
            start.elapsed().as_secs_f64()
        );
    }
    // Lo que el autovacuum habría hecho a lo largo del tiempo.
    sqlx::query("VACUUM ANALYZE").execute(&pool).await.unwrap();

    let (sales, lines, size): (i64, i64, String) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM sales), (SELECT COUNT(*) FROM sale_items),
                pg_size_pretty(pg_database_size(current_database()))",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    println!("--- base llena: {sales} ventas, {lines} líneas, {size} ---");
    measure_import(&pool, "importar una jornada (base llena)", today).await;
    measure_screens(&pool, today).await;
    measure_pending(&pool).await;

    if std::env::var("CF_PERF_BACKUP").is_ok_and(|value| value == "1") {
        measure_backup(pool.clone()).await;
    }
    pool.close().await;

    if std::env::var("CF_PERF_KEEP").is_ok_and(|value| value == "1") {
        println!("Se conserva la base {name}");
        return;
    }
    // La restauración deja al lado la base reemplazada, con el mismo prefijo.
    let mut admin = PgConnection::connect(&master).await.unwrap();
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT datname FROM pg_database WHERE datname = $1 OR starts_with(datname, $1 || '_')",
    )
    .bind(&name)
    .fetch_all(&mut admin)
    .await
    .unwrap();
    for database in names {
        sqlx::query(&format!("DROP DATABASE \"{database}\" WITH (FORCE)"))
            .execute(&mut admin)
            .await
            .unwrap();
    }
    admin.close().await.unwrap();
}
