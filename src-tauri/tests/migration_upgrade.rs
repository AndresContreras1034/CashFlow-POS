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

    ALL.run(&pool).await.unwrap();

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
