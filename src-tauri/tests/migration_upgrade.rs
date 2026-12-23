//! Actualización de una base con datos: se crea como la dejó una versión
//! anterior, se llena y se aplican las migraciones restantes. Nada de lo que
//! ya había puede cambiar ni perderse.

use std::borrow::Cow;

use serde_json::Value;
use sqlx::{migrate::Migrator, PgPool};

static ALL: Migrator = sqlx::migrate!("./migrations");

/// Última migración de la versión 0.1.3 (etiqueta `rutas-pc-v0.1.3`).
const RELEASE_0_1_3: i64 = 45;
/// Estado previo a las migraciones 055 en adelante, con Drive ya disponible.
const BEFORE_055: i64 = 54;

/// Migra hasta `version`, como lo haría una instalación de ese momento.
async fn migrate_to(pool: &PgPool, version: i64) {
    let migrator = Migrator {
        migrations: Cow::Owned(
            ALL.iter()
                .filter(|m| m.version <= version)
                .cloned()
                .collect(),
        ),
        ..Migrator::DEFAULT
    };
    migrator.run(pool).await.unwrap();
}

async fn exec(pool: &PgPool, sql: &str) {
    sqlx::raw_sql(sql).execute(pool).await.unwrap();
}

/// Datos de una instalación en uso, solo con columnas que ya existían en 045.
async fn seed(pool: &PgPool) {
    exec(
        pool,
        "UPDATE app_settings SET business_name = 'Dulcería de prueba', tax_rate_bps = 1900 WHERE id = 1;
         INSERT INTO categories (name) VALUES ('Dulces');
         INSERT INTO products (category_id, name)
             SELECT id, 'Gomitas' FROM categories WHERE name = 'Dulces';
         INSERT INTO products (category_id, name)
             SELECT id, 'Camiseta' FROM categories WHERE name = 'Ropa';
         INSERT INTO product_variants (product_id, attributes, barcode, price, cost, stock, stock_min)
             SELECT id, '{}', '7700000000012', 5500, 3000, 40, 5 FROM products WHERE name = 'Gomitas';
         INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
             SELECT id, '{\"talla\":\"M\"}', '7700000000029', 2800, -3, TRUE
             FROM products WHERE name = 'Camiseta';
         INSERT INTO customers (name, document_type, document_number, address)
             VALUES ('Tienda La Esquina', 'NIT', '900123', 'Calle 4');
         INSERT INTO sales (customer_id, subtotal, tax, total, created_by)
             SELECT id, 11000, 1756, 11000, 'ana' FROM customers;
         INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, tax, subtotal)
             SELECT s.id, v.id, 2, 5500, 1756, 11000 FROM sales s, product_variants v
             WHERE v.barcode = '7700000000012';
         INSERT INTO sale_payments (sale_id, method, amount) SELECT id, 'cash', 11000 FROM sales;
         INSERT INTO inventory_movements
             (variant_id, movement_type, quantity, stock_before, stock_after, sale_id, created_by)
             SELECT v.id, 'sale', 2, 42, 40, s.id, 'ana' FROM sales s, product_variants v
             WHERE v.barcode = '7700000000012';
         INSERT INTO debts
             (creditor_name, category, nature, concept, original_amount, issued_on, idempotency_key)
             VALUES ('Proveedor', 'business_operation', 'operating', 'Factura', 90000,
                     '2026-10-01', gen_random_uuid());
         INSERT INTO debt_payments (debt_id, amount, paid_on, method, idempotency_key)
             SELECT id, 30000, '2026-10-05', 'cash', gen_random_uuid() FROM debts;",
    )
    .await;
}

const TABLES: [&str; 11] = [
    "app_settings",
    "products",
    "product_variants",
    "customers",
    "sales",
    "sale_items",
    "sale_payments",
    "inventory_movements",
    "debts",
    "debt_payments",
    "debt_overview",
];

async fn rows(pool: &PgPool, table: &str) -> Vec<Value> {
    sqlx::query_scalar(&format!(
        "SELECT to_jsonb(t) FROM {table} t ORDER BY to_jsonb(t)->>'id'"
    ))
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn snapshot(pool: &PgPool) -> Vec<(&'static str, Vec<Value>)> {
    let mut all = Vec::new();
    for table in TABLES {
        all.push((table, rows(pool, table).await));
    }
    all
}

/// Las columnas nuevas pueden aparecer; las que había conservan su valor.
async fn assert_preserved(pool: &PgPool, before: &[(&'static str, Vec<Value>)]) {
    for (table, old_rows) in before {
        let new_rows = rows(pool, table).await;
        assert_eq!(new_rows.len(), old_rows.len(), "filas de {table}");
        for (old, new) in old_rows.iter().zip(&new_rows) {
            for (column, value) in old.as_object().unwrap() {
                assert_eq!(new.get(column), Some(value), "{table}.{column}");
            }
        }
    }
}

async fn applied(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations WHERE success")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = false)]
async fn upgrading_from_the_last_release_keeps_the_data(pool: PgPool) {
    migrate_to(&pool, RELEASE_0_1_3).await;
    seed(&pool).await;
    let before = snapshot(&pool).await;

    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);

    // 054: solo se van las categorías de fábrica sin productos.
    let categories: Vec<String> = sqlx::query_scalar("SELECT name FROM categories ORDER BY name")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(categories, ["Dulces", "Ropa"]);

    // 048: la regla de stock sigue viva como trigger.
    assert!(
        sqlx::query("UPDATE product_variants SET stock = -1 WHERE barcode = '7700000000012'")
            .execute(&pool)
            .await
            .is_err()
    );

    // 052: las variantes nuevas admiten negativo; la existente no cambió.
    let allow: bool = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price)
         SELECT id, '{\"nueva\":\"si\"}', 100 FROM products WHERE name = 'Gomitas'
         RETURNING allow_negative",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(allow);

    // Volver a abrir la app no aplica nada más.
    ALL.run(&pool).await.unwrap();
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
}

async fn requires_signature(pool: &PgPool) -> bool {
    sqlx::query_scalar("SELECT require_signature FROM workday_sync_policy WHERE id = 1")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = false)]
async fn upgrading_with_drive_configured_turns_on_signatures(pool: PgPool) {
    migrate_to(&pool, BEFORE_055).await;
    seed(&pool).await;
    exec(
        &pool,
        "UPDATE drive_sync_settings SET root_dir = 'C:\\Drive' WHERE id = 1;
         UPDATE workday_sync_policy SET require_signature = FALSE WHERE id = 1;",
    )
    .await;
    let before = snapshot(&pool).await;

    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert!(requires_signature(&pool).await, "056");
    let pending: bool =
        sqlx::query_scalar("SELECT publish_pending FROM drive_sync_settings WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(!pending, "058");
    let keys: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM inventory_movements WHERE idempotency_key IS NOT NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(keys, 0, "055");
}

#[sqlx::test(migrations = false)]
async fn upgrading_without_drive_leaves_signatures_as_they_were(pool: PgPool) {
    migrate_to(&pool, BEFORE_055).await;
    exec(
        &pool,
        "UPDATE workday_sync_policy SET require_signature = FALSE WHERE id = 1",
    )
    .await;
    ALL.run(&pool).await.unwrap();
    assert!(!requires_signature(&pool).await);
}

/// Estado justo antes de las presentaciones de venta (migración 066).
const BEFORE_066: i64 = 64;

#[sqlx::test(migrations = false)]
async fn presentations_migration_is_additive_over_existing_data(pool: PgPool) {
    migrate_to(&pool, BEFORE_066).await;
    seed(&pool).await;
    let before = snapshot(&pool).await;

    ALL.run(&pool).await.unwrap();
    // Nada de lo que había cambió ni se perdió.
    assert_preserved(&pool, &before).await;
    // Las tablas nuevas nacen vacías: ninguna venta ni variante se reinterpreta.
    for table in ["product_presentations", "sale_presentation_lines"] {
        let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
    // No se agregó ninguna columna a las tablas existentes.
    let columns: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.columns
         WHERE table_name IN ('product_variants', 'sale_items') AND column_name LIKE '%presentation%'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(columns, 0);
    ALL.run(&pool).await.unwrap();
}

/// Estado justo antes de las casillas de presentación (migración 074). La 072 y la 073
/// pertenecen a otra rama: aquí solo importa que 066 ya esté aplicada.
const BEFORE_074: i64 = 71;

#[sqlx::test(migrations = false)]
async fn presentation_checkboxes_migration_keeps_every_066_row(pool: PgPool) {
    migrate_to(&pool, BEFORE_074).await;
    seed(&pool).await;
    exec(
        &pool,
        "INSERT INTO product_presentations (variant_id, name, kind, units, barcode, price)
             SELECT id, 'Caja x12', 'caja', 12, 'CAJA-12', 66000 FROM product_variants
             WHERE barcode = '7700000000012';
         INSERT INTO product_presentations (variant_id, name, kind, units, price, is_active)
             SELECT id, 'Paquete x4', 'paquete', 4, 22000, FALSE FROM product_variants
             WHERE barcode = '7700000000012';
         INSERT INTO product_presentations (variant_id, name, kind, units, barcode, price)
             SELECT id, 'Media caja', 'media', 6, 'MEDIA-6', 33000 FROM product_variants
             WHERE barcode = '7700000000012';
         INSERT INTO sale_presentation_lines
             (sale_id, presentation_id, presentation_name, quantity, units_each, unit_price)
             SELECT s.id, p.id, p.name, 1, p.units, p.price FROM sales s, product_presentations p
             WHERE p.barcode = 'CAJA-12';",
    )
    .await;
    let before = snapshot(&pool).await;
    let presentations_before = rows(&pool, "product_presentations").await;
    let lines_before = rows(&pool, "sale_presentation_lines").await;
    assert_eq!(presentations_before.len(), 3);

    ALL.run(&pool).await.unwrap();

    // Las tablas de siempre y las de 066 conservan cada fila y cada valor.
    assert_preserved(&pool, &before).await;
    for (table, old_rows) in [
        ("product_presentations", &presentations_before),
        ("sale_presentation_lines", &lines_before),
    ] {
        let new_rows = rows(&pool, table).await;
        assert_eq!(new_rows.len(), old_rows.len(), "filas de {table}");
        for (old, new) in old_rows.iter().zip(&new_rows) {
            for (column, value) in old.as_object().unwrap() {
                assert_eq!(new.get(column), Some(value), "{table}.{column}");
            }
        }
    }
    // Con código → se vende (siguen viajando al celular); sin código → no se vende.
    let flags: Vec<(String, bool, bool)> = sqlx::query_as(
        "SELECT name, for_sale, for_purchase FROM product_presentations ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        flags,
        vec![
            ("Caja x12".to_string(), true, true),
            ("Paquete x4".to_string(), false, true),
            ("Media caja".to_string(), true, true),
        ]
    );
    // Solo se agregaron las dos columnas a product_presentations: ninguna tabla existente
    // de ventas, inventario o variantes cambió de forma.
    let elsewhere: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.columns
         WHERE column_name IN ('for_sale', 'for_purchase')
           AND table_name <> 'product_presentations'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(elsewhere, 0);
    // La restricción nueva ya está activa sobre los datos migrados.
    let refused = sqlx::raw_sql(
        "UPDATE product_presentations SET for_sale = TRUE WHERE name = 'Paquete x4'",
    )
    .execute(&pool)
    .await;
    assert!(refused.is_err());
    // Reintentar las migraciones no falla ni cambia nada.
    let after = rows(&pool, "product_presentations").await;
    ALL.run(&pool).await.unwrap();
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    assert_eq!(rows(&pool, "product_presentations").await, after);
}

#[sqlx::test(migrations = false)]
async fn presentation_checkboxes_migration_runs_on_an_empty_presentations_table(pool: PgPool) {
    migrate_to(&pool, BEFORE_074).await;
    seed(&pool).await;
    let before = snapshot(&pool).await;
    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert!(rows(&pool, "product_presentations").await.is_empty());
}

// ───────────────────────── 076 y 077 (identidad de venta móvil, ediciones, atribución) ─────────────────────────

/// Estado justo antes de la 076 (la 075 pertenece a otra rama y no es requisito).
const BEFORE_076: i64 = 74;

const M076: &str = include_str!("../migrations/076_ventas_moviles_identidad_edicion_cobro.sql");
const M077: &str = include_str!("../migrations/077_devoluciones_atribuidas.sql");

/// Una base de la 074 con ventas importadas del celular (ids de varios formatos),
/// pagos e informes de devolución ya recibidos.
async fn seed_mobile(pool: &PgPool) {
    exec(
        pool,
        "INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256)
             VALUES ('movil-w1', 'exp-1', 'shift-1', 'w1', 'CashFlow-POS', 'abc');
         INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice)
             SELECT 'movil-w1', ids.source, 'exp-1', s.id, 'F-' || ids.source
             FROM sales s, (VALUES ('sale-shift-w1-20261209-104500-118'), ('sale-77'),
                                   ('sale-abc'), ('singuion'), ('sale-x-1234567890123456')) AS ids(source);
         INSERT INTO seller_return_reports
             (report_id, device_id, export_id, worker_id, worker_name, store_name, report_date, reported_at, reason_code, note)
             VALUES (gen_random_uuid(), 'movil-w1', 'exp-1', 'w1', 'Andrés', 'La Esquina', '2026-12-09', NOW(), 'damaged', 'Rotas'),
                    (gen_random_uuid(), 'movil-w1', 'exp-1', 'w1', 'Andrés', 'La Esquina', '2026-12-09', NOW(), 'expired', NULL);
         INSERT INTO seller_return_report_items (report_pk, name, quantity)
             SELECT id, 'Gomitas', 3 FROM seller_return_reports;",
    )
    .await;
}

async fn assert_076_077_effects(pool: &PgPool) {
    // Relleno: el sufijo numérico de 1 a 15 dígitos; si no hay, queda NULL.
    let locals: std::collections::BTreeMap<String, (Option<i64>, i32)> = sqlx::query_as::<_, (String, Option<i64>, i32)>(
        "SELECT source_sale_id, source_local_id, revision FROM imported_workday_sales",
    )
    .fetch_all(pool)
    .await
    .unwrap()
    .into_iter()
    .map(|(id, local, revision)| (id, (local, revision)))
    .collect();
    let expected: std::collections::BTreeMap<String, (Option<i64>, i32)> = [
        ("sale-shift-w1-20261209-104500-118", Some(118)),
        ("sale-77", Some(77)),
        ("sale-abc", None),
        ("singuion", None),
        ("sale-x-1234567890123456", None),
    ]
    .into_iter()
    .map(|(id, local)| (id.to_string(), (local, 0)))
    .collect();
    assert_eq!(locals, expected);
    // Pagos y informes de antes: método elegido, tipo «return», sin venta.
    let sources: Vec<String> = sqlx::query_scalar("SELECT DISTINCT method_source FROM sale_payments")
        .fetch_all(pool)
        .await
        .unwrap();
    assert_eq!(sources, ["explicit"]);
    let reports: Vec<(String, String, Option<i64>)> =
        sqlx::query_as("SELECT kind, sale_link, sale_local_id FROM seller_return_reports")
            .fetch_all(pool)
            .await
            .unwrap();
    assert_eq!(reports.len(), 2);
    assert!(reports.iter().all(|r| *r == ("return".to_string(), "none".to_string(), None)));
    let sold: i64 = sqlx::query_scalar("SELECT COUNT(sold_qty) FROM seller_return_report_items")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(sold, 0);
    let edits: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mobile_sale_edits").fetch_one(pool).await.unwrap();
    assert_eq!(edits, 0);
    let money: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns WHERE stock_from_report")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(money, 0);
}

#[sqlx::test(migrations = false)]
async fn migrations_076_and_077_are_additive_over_a_074_database_with_data(pool: PgPool) {
    migrate_to(&pool, BEFORE_076).await;
    seed(&pool).await;
    seed_mobile(&pool).await;
    let before = snapshot(&pool).await;
    let reports_before = rows(&pool, "seller_return_reports").await;
    let imports_before = rows(&pool, "imported_workday_sales").await;

    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    assert!(ALL.iter().any(|m| m.version == 76) && ALL.iter().any(|m| m.version == 77));
    // Lo que ya había no cambia de valor (solo aparecen columnas).
    for (table, old_rows) in [("seller_return_reports", &reports_before), ("imported_workday_sales", &imports_before)] {
        let new_rows = rows(&pool, table).await;
        assert_eq!(new_rows.len(), old_rows.len(), "filas de {table}");
        for old in old_rows {
            let id = old.get("id").or_else(|| old.get("source_sale_id")).unwrap();
            let new = new_rows
                .iter()
                .find(|n| n.get("id").or_else(|| n.get("source_sale_id")) == Some(id))
                .unwrap();
            for (column, value) in old.as_object().unwrap() {
                assert_eq!(new.get(column), Some(value), "{table}.{column}");
            }
        }
    }
    assert_076_077_effects(&pool).await;

    // Las restricciones nuevas están activas sobre los datos migrados.
    exec(
        &pool,
        "INSERT INTO seller_return_reports
             (report_id, device_id, export_id, worker_id, worker_name, store_name, report_date, reported_at,
              reason_code, kind, sale_local_id, sale_link)
         VALUES (gen_random_uuid(), 'movil-w1', 'exp-2', 'w1', 'Andrés', 'La Esquina', '2026-12-10', NOW(),
                 'regret', 'regret', 118, 'pending')",
    )
    .await;
    for bad in [
        "UPDATE seller_return_reports SET kind = 'otro'",
        "UPDATE seller_return_reports SET sale_link = 'linked' WHERE sale_id IS NULL",
        "UPDATE seller_return_reports SET reason_code = 'robo'",
        "UPDATE sale_payments SET method_source = 'raro'",
    ] {
        assert!(sqlx::raw_sql(bad).execute(&pool).await.is_err(), "{bad}");
    }
    exec(&pool, "UPDATE sale_payments SET method_source = 'default'").await;

    // Reabrir la app no aplica nada más, y ejecutar los dos archivos otra vez no falla ni cambia datos.
    ALL.run(&pool).await.unwrap();
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    let sorted = |mut list: Vec<Value>| {
        list.sort_by_key(Value::to_string);
        list
    };
    let imports_after = sorted(rows(&pool, "imported_workday_sales").await);
    exec(&pool, M076).await;
    exec(&pool, M077).await;
    assert_eq!(sorted(rows(&pool, "imported_workday_sales").await), imports_after);
    let regret: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM seller_return_reports WHERE kind = 'regret'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(regret, 1);
    let defaults: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_payments WHERE method_source = 'default'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(defaults >= 1, "el reintento no devuelve a 'explicit' lo ya marcado");
}

#[sqlx::test(migrations = false)]
async fn migrations_076_and_077_run_on_an_empty_074_database(pool: PgPool) {
    migrate_to(&pool, BEFORE_076).await;
    let before = snapshot(&pool).await;
    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    exec(&pool, M076).await;
    exec(&pool, M077).await;
}

/// Estado justo antes de la compra por presentación (migración 075): 074 ya aplicada.
const BEFORE_075: i64 = 74;

/// Tablas que 075 no puede tocar y su número de columnas.
const UNTOUCHED_BY_075: [&str; 6] = [
    "product_variants",
    "sale_items",
    "inventory_movements",
    "supplier_purchases",
    "supplier_purchase_items",
    "product_presentations",
];

async fn column_counts(pool: &PgPool, tables: &[&str]) -> Vec<i64> {
    let mut counts = Vec::new();
    for table in tables {
        counts.push(
            sqlx::query_scalar(
                "SELECT COUNT(*) FROM information_schema.columns WHERE table_name = $1",
            )
            .bind(table)
            .fetch_one(pool)
            .await
            .unwrap(),
        );
    }
    counts
}

#[sqlx::test(migrations = false)]
async fn purchase_by_presentation_migration_is_additive_and_keeps_every_row(pool: PgPool) {
    migrate_to(&pool, BEFORE_075).await;
    seed(&pool).await;
    exec(
        &pool,
        "INSERT INTO product_presentations (variant_id, name, kind, units, barcode, price)
             SELECT id, 'Caja x12', 'caja', 12, 'CAJA-12', 66000 FROM product_variants
             WHERE barcode = '7700000000012';
         INSERT INTO product_presentations (variant_id, name, kind, units, price, for_sale)
             SELECT id, 'Paquete x4', 'paquete', 4, 22000, FALSE FROM product_variants
             WHERE barcode = '7700000000012';
         INSERT INTO suppliers (name) VALUES ('Dulces del Norte');
         INSERT INTO supplier_purchases
             (supplier_id, purchased_on, payment_status, total, idempotency_key, status,
              voided_at, void_reason)
             SELECT id, '2026-11-01', 'paid', 120000, gen_random_uuid(), 'confirmed', NULL, NULL
             FROM suppliers WHERE name = 'Dulces del Norte';
         INSERT INTO supplier_purchases
             (supplier_id, purchased_on, payment_status, total, idempotency_key, status,
              voided_at, void_reason)
             SELECT id, '2026-11-02', 'paid', 50000, gen_random_uuid(), 'voided', NOW(), 'error'
             FROM suppliers WHERE name = 'Dulces del Norte';
         INSERT INTO supplier_purchase_items
             (purchase_id, variant_id, product_name, quantity, unit_cost, line_total,
              cost_before, cost_after)
             SELECT p.id, v.id, 'Gomitas', 40, 3000, 120000, 3000, 3000
             FROM supplier_purchases p, product_variants v
             WHERE p.status = 'confirmed' AND v.barcode = '7700000000012';
         INSERT INTO supplier_purchase_items
             (purchase_id, variant_id, product_name, quantity, unit_cost, line_total,
              cost_before, cost_after)
             SELECT p.id, v.id, 'Gomitas', 10, 5000, 50000, 3000, 3000
             FROM supplier_purchases p, product_variants v
             WHERE p.status = 'voided' AND v.barcode = '7700000000012';",
    )
    .await;
    let before = snapshot(&pool).await;
    let tracked = [
        "product_presentations",
        "sale_presentation_lines",
        "suppliers",
        "supplier_purchases",
        "supplier_purchase_items",
    ];
    let mut tracked_before = Vec::new();
    for table in tracked {
        tracked_before.push(rows(&pool, table).await);
    }
    let columns_before = column_counts(&pool, &UNTOUCHED_BY_075).await;
    assert_eq!(tracked_before[0].len(), 2);
    assert_eq!(tracked_before[3].len(), 2);
    assert_eq!(tracked_before[4].len(), 2);

    // Solo hasta la 081: la 082 (venta fraccionada) sí agrega columnas a estas tablas.
    migrate_to(&pool, 81).await;

    // Nada de lo que había cambia: ni filas ni valores ni forma de las tablas existentes.
    assert_preserved(&pool, &before).await;
    for (table, old_rows) in tracked.iter().zip(&tracked_before) {
        let new_rows = rows(&pool, table).await;
        assert_eq!(new_rows, *old_rows, "{table}");
    }
    assert_eq!(column_counts(&pool, &UNTOUCHED_BY_075).await, columns_before);
    // La tabla nueva existe, está vacía (las compras viejas se ven como hoy) y exige datos válidos.
    assert!(rows(&pool, "supplier_purchase_item_packs").await.is_empty());
    let applied_075: bool =
        sqlx::query_scalar("SELECT success FROM _sqlx_migrations WHERE version = 75")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(applied_075);
    let insert = |packs: i32, units_each: i32, pack_cost: i64, line_total: i64| {
        format!(
            "INSERT INTO supplier_purchase_item_packs
                 (purchase_item_id, presentation_id, presentation_name, packs, units_each,
                  pack_cost, line_total)
             SELECT i.id, p.id, p.name, {packs}, {units_each}, {pack_cost}, {line_total}
             FROM supplier_purchase_items i, product_presentations p
             WHERE i.quantity = 40 AND p.name = 'Caja x12'"
        )
    };
    for refused in [
        insert(0, 12, 100, 0),
        insert(1, 1, 100, 100),
        insert(1, 12, -1, 0),
        insert(100_001, 12, 100, 100),
    ] {
        assert!(sqlx::raw_sql(&refused).execute(&pool).await.is_err(), "{refused}");
    }
    exec(&pool, &insert(3, 12, 1_000_000, 3_000_000)).await;
    // Una misma presentación no puede repetirse en la línea.
    assert!(sqlx::raw_sql(&insert(1, 12, 1, 1)).execute(&pool).await.is_err());
    // Sin ON DELETE CASCADE: no se puede borrar una línea ni una presentación con detalle.
    assert!(
        sqlx::raw_sql("DELETE FROM supplier_purchase_items WHERE quantity = 40")
            .execute(&pool)
            .await
            .is_err()
    );
    assert!(
        sqlx::raw_sql("DELETE FROM product_presentations WHERE name = 'Caja x12'")
            .execute(&pool)
            .await
            .is_err()
    );
    // Reintentar las migraciones no falla ni cambia nada.
    let packs_after = rows(&pool, "supplier_purchase_item_packs").await;
    ALL.run(&pool).await.unwrap();
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    assert_eq!(rows(&pool, "supplier_purchase_item_packs").await, packs_after);
}

#[sqlx::test(migrations = false)]
async fn purchase_by_presentation_migration_runs_on_a_base_without_purchases(pool: PgPool) {
    migrate_to(&pool, BEFORE_075).await;
    seed(&pool).await;
    let before = snapshot(&pool).await;
    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert!(rows(&pool, "supplier_purchase_item_packs").await.is_empty());
}

// ───────────────────────── 078 y 079 (viaje: integridad e idempotencia) ─────────────────────────

/// Estado justo antes de la 078: la 077 ya está aplicada.
const BEFORE_078: i64 = 77;

const M078: &str = include_str!("../migrations/078_viaje_integridad.sql");
const M079: &str = include_str!("../migrations/079_visitas_identidad_estable.sql");

/// Una base de la 077 con tres jornadas de un mismo celular que repiten la misma llegada a una tienda
/// (con ids de visita distintos, como hacía el celular), más una visita distinta.
async fn seed_duplicate_visits(pool: &PgPool) {
    exec(
        pool,
        "INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256)
             VALUES ('movil-w1', 'exp-1', 'shift-1', 'w1', 'CashFlow-POS', 'a'),
                    ('movil-w1', 'exp-2', 'shift-2', 'w1', 'CashFlow-POS', 'b'),
                    ('movil-w1', 'exp-3', 'shift-3', 'w1', 'CashFlow-POS', 'c');
         INSERT INTO workday_visits (device_id, visit_id, export_id, worker_id, customer_id, customer_name, arrived_at, departed_at, outcome, no_sale_reason, notes)
             VALUES ('movil-w1', 'visit-shift-1-1', 'exp-1', 'w1', NULL, 'La Esquina', '2026-12-09T14:00:00Z', NULL, 'no_sale', NULL, NULL),
                    ('movil-w1', 'visit-shift-2-1', 'exp-2', 'w1', NULL, 'La Esquina', '2026-12-09T14:00:00Z', '2026-12-09T14:20:00Z', 'no_sale', 'closed', 'Cerrado'),
                    ('movil-w1', 'visit-shift-3-1', 'exp-3', 'w1', NULL, 'La Esquina', '2026-12-09T14:00:00Z', '2026-12-09T14:25:00Z', 'no_sale', 'closed', 'Cerrado otra vez'),
                    ('movil-w1', 'visit-shift-3-2', 'exp-3', 'w1', NULL, 'La Esquina', '2026-12-09T18:00:00Z', NULL, 'no_sale', NULL, NULL),
                    ('movil-w2', 'visit-x-1', 'exp-1', 'w2', NULL, 'La Esquina', '2026-12-09T14:00:00Z', NULL, 'no_sale', NULL, NULL);",
    )
    .await;
}

#[sqlx::test(migrations = false)]
async fn migration_079_dedupes_visits_keeping_the_oldest_and_never_touching_sales(pool: PgPool) {
    migrate_to(&pool, BEFORE_078).await;
    seed(&pool).await;
    // El INSERT de las importaciones de prueba necesita las filas de `workday_sales_imports` del otro celular.
    exec(&pool, "INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256)
                 VALUES ('movil-w2', 'exp-1', 'shift-9', 'w2', 'CashFlow-POS', 'z')").await;
    seed_duplicate_visits(&pool).await;
    let before = snapshot(&pool).await;
    assert_eq!(rows(&pool, "workday_visits").await.len(), 5);

    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await; // ventas, stock, pagos, deudas: intactos
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    assert!(ALL.iter().any(|m| m.version == 78) && ALL.iter().any(|m| m.version == 79));

    // De las tres copias se conserva la más antigua (primera jornada) con los datos que le faltaban.
    let kept: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT device_id, visit_id, departed_at::TEXT, notes FROM workday_visits ORDER BY device_id, arrived_at, visit_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(kept.len(), 3, "{kept:?}");
    assert_eq!(kept[0].1, "visit-shift-1-1", "la más antigua");
    assert!(kept[0].2.as_deref().unwrap().starts_with("2026-12-09 14:25:00"), "toma la salida más tardía: {kept:?}");
    assert_eq!(kept[0].3.as_deref(), Some("Cerrado"), "completa lo que le faltaba, sin pisar lo que tenía");
    assert_eq!(kept[1].1, "visit-shift-3-2", "una visita distinta no se toca");
    assert_eq!(kept[2].0, "movil-w2", "otro celular no se mezcla");
    let no_sale: Option<String> = sqlx::query_scalar("SELECT no_sale_reason FROM workday_visits WHERE visit_id = 'visit-shift-1-1'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(no_sale.as_deref(), Some("closed"));

    // Re-ejecutable: aplicarla otra vez no cambia nada ni falla.
    let sorted = |mut list: Vec<Value>| {
        list.sort_by_key(Value::to_string);
        list
    };
    let after = sorted(rows(&pool, "workday_visits").await);
    exec(&pool, M078).await;
    exec(&pool, M079).await;
    assert_eq!(sorted(rows(&pool, "workday_visits").await), after);
    ALL.run(&pool).await.unwrap();
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);

    // La restricción ya está activa; el CHECK de `drive_sync_files` admite `unreadable`; la tabla de rechazos existe.
    assert!(sqlx::raw_sql(
        "INSERT INTO workday_visits (device_id, visit_id, export_id, worker_id, customer_name, arrived_at, outcome)
         VALUES ('movil-w1', 'otra', 'exp-1', 'w1', 'La Esquina', '2026-12-09T14:00:00Z', 'no_sale')"
    )
    .execute(&pool)
    .await
    .is_err());
    exec(&pool, "INSERT INTO drive_sync_files (relative_path, sha256, state) VALUES ('jornadas/v/relay_m_x.json', 'abc', 'unreadable')").await;
    assert!(sqlx::raw_sql("INSERT INTO drive_sync_files (relative_path, sha256, state) VALUES ('a', 'b', 'otro')").execute(&pool).await.is_err());
    assert_eq!(rows(&pool, "delivery_result_rejections").await.len(), 0);
    let seq: i64 = sqlx::query_scalar("SELECT snapshot_seq FROM drive_sync_settings WHERE id = 1").fetch_one(&pool).await.unwrap();
    assert_eq!(seq, 0);
}

#[sqlx::test(migrations = false)]
async fn migrations_078_and_079_run_on_an_empty_077_database(pool: PgPool) {
    migrate_to(&pool, BEFORE_078).await;
    let before = snapshot(&pool).await;
    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    exec(&pool, M078).await;
    exec(&pool, M079).await;
}

// ───────────────────────── 081 (proveedor ↔ producto) ─────────────────────────

/// Quita de cada fila las columnas que agregó la 082 (el resto debe quedar idéntico).
fn without_082(rows: Vec<Value>) -> Vec<Value> {
    const ADDED_BY_082: [&str; 5] = [
        "fractional",
        "stock_milli",
        "quantity_milli",
        "stock_before_milli",
        "stock_after_milli",
    ];
    rows.into_iter()
        .map(|mut row| {
            if let Some(object) = row.as_object_mut() {
                for column in ADDED_BY_082 {
                    object.remove(column);
                }
            }
            row
        })
        .collect()
}

/// Estado justo antes de la 081: la 080 ya está aplicada.
const BEFORE_081: i64 = 80;
const M081: &str = include_str!("../migrations/081_proveedor_productos.sql");

/// Dos proveedores con historial: uno con compras confirmadas (una en bonificación y una
/// anulada de otro producto) y otro solo con una compra anulada. Un vínculo previo con datos.
async fn seed_supplier_history(pool: &PgPool) {
    exec(
        pool,
        "INSERT INTO suppliers (name) VALUES ('Dulces del Norte'), ('Solo anulada');
         INSERT INTO products (category_id, name)
             SELECT id, 'Chocolates' FROM categories WHERE name = 'Dulces';
         INSERT INTO products (category_id, name)
             SELECT id, 'Galletas' FROM categories WHERE name = 'Dulces';
         INSERT INTO product_variants (product_id, attributes, barcode, price, cost, stock)
             SELECT id, '{}', '7700000000100', 3000, 1000, 5 FROM products WHERE name = 'Chocolates';
         INSERT INTO product_variants (product_id, attributes, barcode, price, cost, stock)
             SELECT id, '{}', '7700000000111', 2000, 800, 5 FROM products WHERE name = 'Galletas';
         -- compra confirmada vieja y compra confirmada nueva de las gomitas, más bonificación
         INSERT INTO supplier_purchases
             (supplier_id, purchased_on, payment_status, total, idempotency_key, status)
             SELECT id, '2026-10-01', 'paid', 120000, gen_random_uuid(), 'confirmed'
             FROM suppliers WHERE name = 'Dulces del Norte';
         INSERT INTO supplier_purchases
             (supplier_id, purchased_on, payment_status, total, idempotency_key, status)
             SELECT id, '2026-11-01', 'paid', 150000, gen_random_uuid(), 'confirmed'
             FROM suppliers WHERE name = 'Dulces del Norte';
         INSERT INTO supplier_purchases
             (supplier_id, purchased_on, payment_status, total, idempotency_key, status,
              voided_at, void_reason)
             SELECT id, '2026-11-02', 'paid', 50000, gen_random_uuid(), 'voided', NOW(), 'error'
             FROM suppliers WHERE name = 'Solo anulada';
         INSERT INTO supplier_purchase_items
             (purchase_id, variant_id, product_name, quantity, unit_cost, line_total,
              cost_before, cost_after)
             SELECT p.id, v.id, 'Gomitas', 40, 3000, 120000, 3000, 3000
             FROM supplier_purchases p, product_variants v
             WHERE p.purchased_on = '2026-10-01' AND v.barcode = '7700000000012';
         INSERT INTO supplier_purchase_items
             (purchase_id, variant_id, product_name, quantity, unit_cost, line_total,
              cost_before, cost_after)
             SELECT p.id, v.id, 'Gomitas', 30, 5000, 150000, 3000, 3600
             FROM supplier_purchases p, product_variants v
             WHERE p.purchased_on = '2026-11-01' AND v.barcode = '7700000000012';
         INSERT INTO supplier_purchase_items
             (purchase_id, variant_id, product_name, quantity, unit_cost, line_total,
              cost_before, cost_after)
             SELECT p.id, v.id, 'Chocolates', 10, 0, 0, 1000, 1000
             FROM supplier_purchases p, product_variants v
             WHERE p.purchased_on = '2026-11-01' AND v.barcode = '7700000000100';
         INSERT INTO supplier_purchase_items
             (purchase_id, variant_id, product_name, quantity, unit_cost, line_total,
              cost_before, cost_after)
             SELECT p.id, v.id, 'Galletas', 10, 800, 8000, 800, 800
             FROM supplier_purchases p, product_variants v
             WHERE p.status = 'voided' AND v.barcode = '7700000000111';
         -- vínculo que ya existía, con datos propios: NO se debe tocar
         INSERT INTO supplier_variants (supplier_id, variant_id, supplier_sku, last_cost, is_preferred)
             SELECT s.id, v.id, 'REF-9', 777, TRUE
             FROM suppliers s, product_variants v
             WHERE s.name = 'Dulces del Norte' AND v.barcode = '7700000000012';",
    )
    .await;
}

async fn links(pool: &PgPool) -> Vec<(String, String, Option<i64>, Option<String>, bool)> {
    sqlx::query_as(
        "SELECT s.name, v.barcode, sv.last_cost, sv.supplier_sku, sv.is_preferred
         FROM supplier_variants sv
         JOIN suppliers s ON s.id = sv.supplier_id
         JOIN product_variants v ON v.id = sv.variant_id
         ORDER BY s.name, v.barcode",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = false)]
async fn migration_081_links_only_what_confirmed_purchases_bought_and_changes_no_purchase(pool: PgPool) {
    migrate_to(&pool, BEFORE_081).await;
    seed(&pool).await;
    seed_supplier_history(&pool).await;
    let purchases_before = (
        rows(&pool, "supplier_purchases").await,
        rows(&pool, "supplier_purchase_items").await,
        rows(&pool, "inventory_movements").await,
        rows(&pool, "product_variants").await,
    );
    let before = snapshot(&pool).await;
    assert_eq!(links(&pool).await.len(), 1);

    ALL.run(&pool).await.unwrap();

    assert_preserved(&pool, &before).await;
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    // Compras, líneas, movimientos y productos: idénticos (081 no toca el historial).
    assert_eq!(rows(&pool, "supplier_purchases").await, purchases_before.0);
    assert_eq!(rows(&pool, "supplier_purchase_items").await, purchases_before.1);
    // La 082 agrega columnas `*_milli` y `fractional`: lo demás queda idéntico.
    assert_eq!(
        without_082(rows(&pool, "inventory_movements").await),
        without_082(purchases_before.2.clone())
    );
    assert_eq!(
        without_082(rows(&pool, "product_variants").await),
        without_082(purchases_before.3.clone())
    );

    assert_eq!(
        links(&pool).await,
        vec![
            // el vínculo previo conserva su costo, su referencia y su «preferido»
            ("Dulces del Norte".into(), "7700000000012".into(), Some(777), Some("REF-9".into()), true),
            // la bonificación vincula, pero sin costo habitual
            ("Dulces del Norte".into(), "7700000000100".into(), None, None, false),
        ],
        "la compra anulada no vincula y el vínculo previo no se pisa"
    );

    // Re-ejecutar la 081 no duplica ni cambia nada.
    exec(&pool, M081).await;
    assert_eq!(links(&pool).await.len(), 2);
}

#[sqlx::test(migrations = false)]
async fn migration_081_takes_the_cost_of_the_latest_confirmed_purchase_for_new_links(pool: PgPool) {
    migrate_to(&pool, BEFORE_081).await;
    seed(&pool).await;
    seed_supplier_history(&pool).await;
    exec(&pool, "DELETE FROM supplier_variants;").await;
    exec(&pool, M081).await;
    let linked = links(&pool).await;
    let gomitas = linked.iter().find(|row| row.1 == "7700000000012").unwrap();
    assert_eq!(gomitas.2, Some(5000), "costo por unidad de la última compra confirmada");
    assert!(!gomitas.4);
}

#[sqlx::test(migrations = false)]
async fn migration_081_runs_on_a_database_without_purchases_or_suppliers(pool: PgPool) {
    migrate_to(&pool, BEFORE_081).await;
    seed(&pool).await;
    let before = snapshot(&pool).await;
    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert!(links(&pool).await.is_empty());
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
}

// ───────────────────────── 082 (venta fraccionada: casilla «Caja» y columnas *_milli) ─────────────────────────

/// Estado justo antes de la 082: la 081 ya está aplicada.
const BEFORE_082: i64 = 81;
const M082: &str = include_str!("../migrations/082_venta_fraccionada.sql");

/// Una base de la 081 con ventas, movimientos, informes de devolución y un conteo físico en curso.
async fn seed_082(pool: &PgPool) {
    seed(pool).await;
    seed_mobile(pool).await;
    exec(
        pool,
        // `seed` busca la categoría «Ropa», que la 054 ya borró a esta altura: la «Camiseta» (con
        // existencias negativas) no llega a existir. La 082 necesita esa variante, así que se
        // crea aquí sin tocar la siembra compartida.
        "INSERT INTO categories (name)
             SELECT 'Ropa' WHERE NOT EXISTS (SELECT 1 FROM categories WHERE name = 'Ropa');
         INSERT INTO products (category_id, name)
             SELECT c.id, 'Camiseta' FROM categories c
             WHERE c.name = 'Ropa' AND NOT EXISTS (SELECT 1 FROM products WHERE name = 'Camiseta');
         INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
             SELECT p.id, '{\"talla\":\"M\"}', '7700000000029', 2800, -3, TRUE
             FROM products p
             WHERE p.name = 'Camiseta'
               AND NOT EXISTS (SELECT 1 FROM product_variants WHERE barcode = '7700000000029');
         INSERT INTO stocktakes (notes) VALUES ('conteo viejo');
         INSERT INTO stocktake_lines
             (stocktake_id, variant_id, expected_stock, counted_stock, stock_at_count)
             SELECT st.id, v.id, 40, 38, 40 FROM stocktakes st, product_variants v
             WHERE v.barcode = '7700000000012';
         INSERT INTO stocktake_lines (stocktake_id, variant_id, expected_stock, stock_at_count)
             SELECT st.id, v.id, -3, -3 FROM stocktakes st, product_variants v
             WHERE v.barcode = '7700000000029';",
    )
    .await;
}

async fn assert_082_backfill(pool: &PgPool) {
    // Variantes: stock_milli = stock × 1000 y ninguna es «Caja».
    let variants: Vec<(String, i32, i64, bool)> = sqlx::query_as(
        "SELECT barcode, stock, stock_milli, fractional FROM product_variants
         WHERE barcode IN ('7700000000012', '7700000000029') ORDER BY barcode",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(
        variants,
        vec![
            ("7700000000012".to_string(), 40, 40_000, false),
            ("7700000000029".to_string(), -3, -3_000, false),
        ]
    );
    let wrong: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM product_variants WHERE stock_milli <> stock::BIGINT * 1000 OR fractional",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(wrong, 0);

    // Movimientos y líneas de venta.
    let movement: (i64, i64, i64) = sqlx::query_as(
        "SELECT quantity_milli, stock_before_milli, stock_after_milli FROM inventory_movements",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(movement, (2_000, 42_000, 40_000));
    let item: i64 = sqlx::query_scalar("SELECT quantity_milli FROM sale_items")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(item, 2_000);

    // Informes de devolución del vendedor: cantidad × 1000; lo que era NULL sigue NULL.
    let reports: Vec<(i64, Option<i64>, Option<i64>)> = sqlx::query_as(
        "SELECT quantity_milli, accepted_qty_milli, sold_qty_milli FROM seller_return_report_items",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(reports.len(), 2);
    assert!(reports.iter().all(|row| *row == (3_000, None, None)));

    // Conteo físico: contado NULL sigue NULL.
    let lines: Vec<(i64, Option<i64>, i64)> = sqlx::query_as(
        "SELECT expected_stock_milli, counted_stock_milli, stock_at_count_milli
         FROM stocktake_lines ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(lines, vec![(40_000, Some(38_000), 40_000), (-3_000, None, -3_000)]);
}

#[sqlx::test(migrations = false)]
async fn migration_082_keeps_every_row_and_backfills_milli_without_loss(pool: PgPool) {
    migrate_to(&pool, BEFORE_082).await;
    seed_082(&pool).await;
    let before = snapshot(&pool).await;
    let extra_tables = ["seller_return_report_items", "stocktake_lines", "sale_returns"];
    let mut extra_before = Vec::new();
    for table in extra_tables {
        extra_before.push(rows(&pool, table).await);
    }
    assert_eq!(extra_before[0].len(), 2);
    assert_eq!(extra_before[1].len(), 2);

    ALL.run(&pool).await.unwrap();

    // Nada de lo que había cambia (ni `updated_at`): solo aparecen columnas nuevas.
    assert_preserved(&pool, &before).await;
    for (table, old_rows) in extra_tables.iter().zip(&extra_before) {
        let new_rows = rows(&pool, table).await;
        assert_eq!(new_rows.len(), old_rows.len(), "filas de {table}");
        for (old, new) in old_rows.iter().zip(&new_rows) {
            for (column, value) in old.as_object().unwrap() {
                assert_eq!(new.get(column), Some(value), "{table}.{column}");
            }
        }
    }
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    assert!(ALL.iter().any(|m| m.version == 82));
    assert_082_backfill(&pool).await;

    // Reabrir la app no aplica nada; ejecutar el archivo otra vez no falla ni cambia datos.
    let variants_after = rows(&pool, "product_variants").await;
    let movements_after = rows(&pool, "inventory_movements").await;
    ALL.run(&pool).await.unwrap();
    exec(&pool, M082).await;
    assert_eq!(rows(&pool, "product_variants").await, variants_after);
    assert_eq!(rows(&pool, "inventory_movements").await, movements_after);
    assert_082_backfill(&pool).await;
}

#[sqlx::test(migrations = false)]
async fn migration_082_runs_on_an_empty_database(pool: PgPool) {
    migrate_to(&pool, BEFORE_082).await;
    let before = snapshot(&pool).await;
    ALL.run(&pool).await.unwrap();
    assert_preserved(&pool, &before).await;
    assert_eq!(applied(&pool).await, ALL.iter().count() as i64);
    exec(&pool, M082).await;
}

#[sqlx::test(migrations = false)]
async fn after_082_old_writers_keep_working_and_the_triggers_keep_both_columns_in_step(pool: PgPool) {
    migrate_to(&pool, BEFORE_082).await;
    seed(&pool).await;
    ALL.run(&pool).await.unwrap();

    // Escritor viejo: solo la columna entera → la milésima = × 1000.
    exec(
        &pool,
        "INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, tax, subtotal)
             SELECT s.id, v.id, 4, 5500, 0, 22000 FROM sales s, product_variants v
             WHERE v.barcode = '7700000000012';
         INSERT INTO inventory_movements (variant_id, movement_type, quantity, stock_before, stock_after)
             SELECT id, 'manual_in', 5, 40, 45 FROM product_variants WHERE barcode = '7700000000012';
         UPDATE product_variants SET stock = 45 WHERE barcode = '7700000000012';",
    )
    .await;
    let variant: (i32, i64) = sqlx::query_as(
        "SELECT stock, stock_milli FROM product_variants WHERE barcode = '7700000000012'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(variant, (45, 45_000));
    let legacy_item: (i32, i64) = sqlx::query_as(
        "SELECT quantity, quantity_milli FROM sale_items WHERE quantity = 4",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(legacy_item, (4, 4_000));
    let legacy_movement: (i64, i64, i64) = sqlx::query_as(
        "SELECT quantity_milli, stock_before_milli, stock_after_milli
         FROM inventory_movements WHERE quantity = 5",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(legacy_movement, (5_000, 40_000, 45_000));

    // Escritor nuevo: solo la milésima → la entera se deriva (techo en cantidades, piso en existencias).
    exec(
        &pool,
        "INSERT INTO sale_items (sale_id, variant_id, quantity_milli, unit_price, tax, subtotal)
             SELECT s.id, v.id, 500, 5500, 0, 2750 FROM sales s, product_variants v
             WHERE v.barcode = '7700000000012';
         INSERT INTO inventory_movements
             (variant_id, movement_type, quantity_milli, stock_before_milli, stock_after_milli)
             SELECT id, 'manual_out', 500, 45000, 44500 FROM product_variants
             WHERE barcode = '7700000000012';",
    )
    .await;
    let new_item: (i32, i64) = sqlx::query_as(
        "SELECT quantity, quantity_milli FROM sale_items WHERE quantity_milli = 500",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(new_item, (1, 500));
    let new_movement: (i32, i32, i32) = sqlx::query_as(
        "SELECT quantity, stock_before, stock_after FROM inventory_movements WHERE quantity_milli = 500",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(new_movement, (1, 45, 44));

    // Cambiar la entera de una línea existente también actualiza la milésima.
    exec(&pool, "UPDATE sale_items SET quantity = 6 WHERE quantity = 4").await;
    let updated: i64 = sqlx::query_scalar("SELECT quantity_milli FROM sale_items WHERE quantity = 6")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(updated, 6_000);

    // Restricciones: cantidad en cero y decimales sin «Caja» se rechazan.
    for bad in [
        "INSERT INTO sale_items (sale_id, variant_id, quantity_milli, unit_price, tax, subtotal)
             SELECT s.id, v.id, 0, 1, 0, 0 FROM sales s, product_variants v LIMIT 1",
        "UPDATE product_variants SET stock_milli = 1500 WHERE barcode = '7700000000012'",
    ] {
        assert!(sqlx::raw_sql(bad).execute(&pool).await.is_err(), "{bad}");
    }
    // Con la casilla encendida el decimal sí entra, y la entera es el piso.
    exec(
        &pool,
        "UPDATE product_variants SET fractional = TRUE WHERE barcode = '7700000000012';
         UPDATE product_variants SET stock_milli = 1500 WHERE barcode = '7700000000012';",
    )
    .await;
    let caja: (i32, i64, bool) = sqlx::query_as(
        "SELECT stock, stock_milli, fractional FROM product_variants WHERE barcode = '7700000000012'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(caja, (1, 1_500, true));

    // La regla de existencias negativas (048) sigue viva sobre la milésima.
    exec(&pool, "UPDATE product_variants SET fractional = TRUE, allow_negative = FALSE WHERE barcode = '7700000000012'").await;
    assert!(
        sqlx::raw_sql("UPDATE product_variants SET stock_milli = -500 WHERE barcode = '7700000000012'")
            .execute(&pool)
            .await
            .is_err()
    );
}
