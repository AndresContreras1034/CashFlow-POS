//! Facturas de compra a proveedores: stock, costo, deuda, idempotencia y anulación.

use std::borrow::Cow;

use chrono::NaiveDate;
use pos_lib::modules::suppliers::supplier_purchases::{
    self as purchases, CreateSupplierPurchaseDto, PurchaseLineDto, PurchaseVariantSearchDto,
    SupplierPurchaseFilterDto, VoidSupplierPurchaseDto,
};
use sqlx::{migrate::Migrator, PgPool};
use uuid::Uuid;

static ALL: Migrator = sqlx::migrate!("./migrations");

fn day(text: &str) -> NaiveDate {
    NaiveDate::parse_from_str(text, "%Y-%m-%d").unwrap()
}

/// Proveedor SIN vínculos (U-02: la compra solo acepta productos vinculados).
async fn supplier_raw(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO suppliers (name, payment_terms_days) VALUES ($1, 15) RETURNING id")
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Proveedor ya vinculado a todos los productos creados hasta ahora (y `variant` vincula los
/// siguientes a todos los proveedores): las pruebas de stock/costo/deuda no se ocupan del vínculo.
async fn supplier(pool: &PgPool, name: &str) -> i32 {
    let id = supplier_raw(pool, name).await;
    sqlx::query(
        "INSERT INTO supplier_variants (supplier_id, variant_id) SELECT $1, id FROM product_variants",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
    id
}

async fn variant(pool: &PgPool, name: &str, stock: i32, cost: i64) -> i32 {
    let id = variant_raw(pool, name, stock, cost).await;
    sqlx::query(
        "INSERT INTO supplier_variants (supplier_id, variant_id) SELECT id, $1 FROM suppliers",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
    id
}

/// Producto SIN proveedores.
async fn variant_raw(pool: &PgPool, name: &str, stock: i32, cost: i64) -> i32 {
    let category_id: i32 = sqlx::query_scalar(
        "INSERT INTO categories (name) VALUES ($1) RETURNING id",
    )
    .bind(format!("cat-{name}"))
    .fetch_one(pool)
    .await
    .unwrap();
    let product_id: i32 =
        sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category_id)
            .bind(name)
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min)
         VALUES ($1, '{}'::jsonb, 900000, $2, $3, 1) RETURNING id",
    )
    .bind(product_id)
    .bind(cost)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn line(variant_id: i32, quantity: i32, unit_cost: i64) -> PurchaseLineDto {
    PurchaseLineDto {
        variant_id,
        quantity,
        unit_cost,
        presentation_id: None,
    }
}

fn pack_line(variant_id: i32, packs: i32, pack_cost: i64, presentation_id: i32) -> PurchaseLineDto {
    PurchaseLineDto {
        presentation_id: Some(presentation_id),
        ..line(variant_id, packs, pack_cost)
    }
}

/// Presentación de compra (no se vende: sin código propio).
async fn presentation(pool: &PgPool, variant_id: i32, name: &str, units: i32) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO product_presentations (variant_id, name, kind, units, price, for_sale)
         VALUES ($1, $2, 'caja', $3, 1000, FALSE) RETURNING id",
    )
    .bind(variant_id)
    .bind(name)
    .bind(units)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn pending(mut request: CreateSupplierPurchaseDto) -> CreateSupplierPurchaseDto {
    request.payment_status = "pending".to_string();
    request
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(pool)
        .await
        .unwrap()
}

fn dto(supplier_id: i32, lines: Vec<PurchaseLineDto>) -> CreateSupplierPurchaseDto {
    CreateSupplierPurchaseDto {
        idempotency_key: Uuid::new_v4(),
        supplier_id,
        invoice_number: None,
        purchased_on: day("2026-12-01"),
        payment_status: "paid".to_string(),
        due_on: None,
        notes: None,
        lines,
        created_by: Some("test".to_string()),
    }
}

async fn stock_and_cost(pool: &PgPool, variant_id: i32) -> (i32, i64) {
    sqlx::query_as("SELECT stock, cost FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn movements(pool: &PgPool, variant_id: i32) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM inventory_movements WHERE variant_id = $1")
        .bind(variant_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn void_dto(reason: &str) -> VoidSupplierPurchaseDto {
    VoidSupplierPurchaseDto {
        reason: reason.to_string(),
        voided_by: Some("test".to_string()),
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn confirming_adds_stock_costs_movements_and_audit_in_one_go(pool: PgPool) {
    let sup = supplier(&pool, "Dulces del Norte").await;
    let gomitas = variant(&pool, "Gomitas", 10, 100_000).await;
    let chocolates = variant(&pool, "Chocolates", 0, 0).await;

    let mut request = dto(
        sup,
        vec![line(gomitas, 10, 200_000), line(chocolates, 3, 150_050)],
    );
    request.invoice_number = Some("  F-100 ".to_string());
    // 150 050 con 0 decimales no es válido: debe rechazarse y no tocar nada.
    assert!(purchases::create_supplier_purchase(&pool, request.clone())
        .await
        .is_err());
    assert_eq!(stock_and_cost(&pool, gomitas).await, (10, 100_000));

    request.lines[1].unit_cost = 150_000;
    let detail = purchases::create_supplier_purchase(&pool, request)
        .await
        .unwrap();
    assert!(!detail.already_registered);
    assert_eq!(detail.purchase.total, 10 * 200_000 + 3 * 150_000);
    assert_eq!(detail.purchase.invoice_number.as_deref(), Some("F-100"));
    assert_eq!(detail.items.len(), 2);

    // Promedio ponderado: (10·100 000 + 10·200 000) / 20 = 150 000.
    assert_eq!(stock_and_cost(&pool, gomitas).await, (20, 150_000));
    // Sin costo previo, el costo de la compra manda.
    assert_eq!(stock_and_cost(&pool, chocolates).await, (3, 150_000));

    let linked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM inventory_movements
         WHERE purchase_id = $1 AND movement_type::text = 'purchase'",
    )
    .bind(detail.purchase.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(linked, 2);
    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'supplier_purchase_create'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 1);
    // Pagada: no hay deuda.
    assert!(detail.purchase.debt_id.is_none());
}

#[sqlx::test(migrations = "./migrations")]
async fn confirming_twice_with_the_same_key_does_not_duplicate_stock(pool: PgPool) {
    let sup = supplier(&pool, "Norte").await;
    let item = variant(&pool, "Paletas", 5, 100_000).await;
    let request = dto(sup, vec![line(item, 4, 100_000)]);

    let first = purchases::create_supplier_purchase(&pool, request.clone())
        .await
        .unwrap();
    let second = purchases::create_supplier_purchase(&pool, request.clone())
        .await
        .unwrap();
    assert!(!first.already_registered);
    assert!(second.already_registered);
    assert_eq!(first.purchase.id, second.purchase.id);
    assert_eq!(stock_and_cost(&pool, item).await.0, 9);
    assert_eq!(movements(&pool, item).await, 1);

    // También en paralelo.
    let item2 = variant(&pool, "Caramelos", 0, 0).await;
    let request = dto(sup, vec![line(item2, 6, 50_000)]);
    let (a, b) = tokio::join!(
        purchases::create_supplier_purchase(&pool, request.clone()),
        purchases::create_supplier_purchase(&pool, request.clone()),
    );
    assert!(a.is_ok() && b.is_ok());
    assert_eq!(stock_and_cost(&pool, item2).await.0, 6);
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_requests_change_nothing(pool: PgPool) {
    let sup = supplier(&pool, "Norte").await;
    let ok = variant(&pool, "Activo", 2, 100_000).await;
    let off = variant(&pool, "Descontinuado", 2, 100_000).await;
    sqlx::query("UPDATE product_variants SET is_active = FALSE WHERE id = $1")
        .bind(off)
        .execute(&pool)
        .await
        .unwrap();

    let bad: Vec<CreateSupplierPurchaseDto> = vec![
        dto(sup, vec![]),
        dto(sup, vec![line(ok, 0, 100_000)]),
        dto(sup, vec![line(ok, -3, 100_000)]),
        dto(sup, vec![line(ok, 1, -100)]),
        dto(sup, vec![line(ok, 1, 100_000), line(ok, 2, 100_000)]),
        // El primero es válido y el segundo está desactivado: nada debe quedar a medias.
        dto(sup, vec![line(ok, 5, 100_000), line(off, 1, 100_000)]),
        dto(sup, vec![line(999_999, 1, 100_000)]),
        dto(9_999, vec![line(ok, 1, 100_000)]),
        {
            let mut d = dto(sup, vec![line(ok, 1, 100_000)]);
            d.purchased_on = day("2999-01-01");
            d
        },
        {
            let mut d = dto(sup, vec![line(ok, 1, 100_000)]);
            d.payment_status = "regalada".into();
            d
        },
        {
            let mut d = dto(sup, vec![line(ok, 1, 0)]);
            d.payment_status = "pending".into();
            d
        },
    ];
    for request in bad {
        assert!(purchases::create_supplier_purchase(&pool, request)
            .await
            .is_err());
    }
    assert_eq!(stock_and_cost(&pool, ok).await, (2, 100_000));
    assert_eq!(stock_and_cost(&pool, off).await, (2, 100_000));
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM supplier_purchases")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 0);

    // Proveedor inactivo.
    sqlx::query("UPDATE suppliers SET is_active = FALSE WHERE id = $1")
        .bind(sup)
        .execute(&pool)
        .await
        .unwrap();
    assert!(
        purchases::create_supplier_purchase(&pool, dto(sup, vec![line(ok, 1, 100_000)]))
            .await
            .is_err()
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn the_same_invoice_cannot_be_registered_twice_but_can_after_voiding(pool: PgPool) {
    let sup = supplier(&pool, "Norte").await;
    let item = variant(&pool, "Chicles", 0, 0).await;
    let mut first = dto(sup, vec![line(item, 2, 100_000)]);
    first.invoice_number = Some("A-1".into());
    let created = purchases::create_supplier_purchase(&pool, first)
        .await
        .unwrap();

    let mut again = dto(sup, vec![line(item, 2, 100_000)]);
    again.invoice_number = Some("a-1".into());
    assert!(purchases::create_supplier_purchase(&pool, again.clone())
        .await
        .is_err());

    purchases::void_supplier_purchase(&pool, created.purchase.id, void_dto("Error de captura"))
        .await
        .unwrap();
    again.idempotency_key = Uuid::new_v4();
    assert!(purchases::create_supplier_purchase(&pool, again).await.is_ok());
}

#[sqlx::test(migrations = "./migrations")]
async fn pending_purchase_creates_a_payable_and_free_lines_keep_the_cost(pool: PgPool) {
    let sup = supplier(&pool, "Norte").await;
    let paid = variant(&pool, "Bombones", 4, 300_000).await;
    let free = variant(&pool, "Obsequio", 4, 300_000).await;
    let mut request = dto(sup, vec![line(paid, 2, 400_000), line(free, 6, 0)]);
    request.payment_status = "pending".into();
    request.invoice_number = Some("P-7".into());
    let detail = purchases::create_supplier_purchase(&pool, request)
        .await
        .unwrap();

    assert_eq!(detail.purchase.total, 800_000);
    // Costo promedio: (4·300 000 + 2·400 000)/6 = 333 333,33 → 333 300 (a la moneda).
    let (stock, cost) = stock_and_cost(&pool, paid).await;
    assert_eq!(stock, 6);
    assert!(cost > 300_000 && cost < 400_000);
    // Línea gratis: entra el stock, el costo no cambia.
    assert_eq!(stock_and_cost(&pool, free).await, (10, 300_000));

    let debt_id = detail.purchase.debt_id.expect("debe existir la deuda");
    let (creditor, amount, due, doc): (String, i64, Option<NaiveDate>, Option<String>) =
        sqlx::query_as(
            "SELECT creditor_name, original_amount, due_on, document_ref FROM debts WHERE id = $1",
        )
        .bind(debt_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(creditor, "Norte");
    assert_eq!(amount, 800_000);
    assert_eq!(due, Some(day("2026-12-16"))); // plazo del proveedor: 15 días
    assert_eq!(doc.as_deref(), Some("P-7"));
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_reverts_stock_cost_and_debt_once(pool: PgPool) {
    let sup = supplier(&pool, "Norte").await;
    let item = variant(&pool, "Turrón", 5, 100_000).await;
    let mut request = dto(sup, vec![line(item, 5, 300_000)]);
    request.payment_status = "pending".into();
    let created = purchases::create_supplier_purchase(&pool, request)
        .await
        .unwrap();
    assert_eq!(stock_and_cost(&pool, item).await, (10, 200_000));

    assert!(
        purchases::void_supplier_purchase(&pool, created.purchase.id, void_dto("  "))
            .await
            .is_err()
    );
    let voided =
        purchases::void_supplier_purchase(&pool, created.purchase.id, void_dto("Factura repetida"))
            .await
            .unwrap();
    assert_eq!(voided.purchase.status, "voided");
    assert_eq!(stock_and_cost(&pool, item).await, (5, 100_000));
    let debt_voided: bool =
        sqlx::query_scalar("SELECT voided_at IS NOT NULL FROM debts WHERE id = $1")
            .bind(created.purchase.debt_id.unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(debt_voided);

    // Segunda anulación: error y nada cambia.
    assert!(
        purchases::void_supplier_purchase(&pool, created.purchase.id, void_dto("otra vez"))
            .await
            .is_err()
    );
    assert_eq!(stock_and_cost(&pool, item).await.0, 5);
    assert_eq!(movements(&pool, item).await, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_is_blocked_when_it_would_leave_negative_stock(pool: PgPool) {
    let sup = supplier(&pool, "Norte").await;
    let a = variant(&pool, "A", 0, 0).await;
    let b = variant(&pool, "B", 0, 0).await;
    let created = purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![line(a, 10, 100_000), line(b, 10, 100_000)]),
    )
    .await
    .unwrap();
    // Se vendieron 4 de B.
    sqlx::query("UPDATE product_variants SET stock = stock - 4 WHERE id = $1")
        .bind(b)
        .execute(&pool)
        .await
        .unwrap();

    let error =
        purchases::void_supplier_purchase(&pool, created.purchase.id, void_dto("Me equivoqué"))
            .await
            .unwrap_err()
            .to_string();
    assert!(error.contains("B"), "{error}");
    // Nada se movió, ni siquiera A.
    assert_eq!(stock_and_cost(&pool, a).await.0, 10);
    assert_eq!(stock_and_cost(&pool, b).await.0, 6);
    let status: String = sqlx::query_scalar("SELECT status FROM supplier_purchases WHERE id = $1")
        .bind(created.purchase.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "confirmed");
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_is_blocked_when_the_debt_has_payments(pool: PgPool) {
    let sup = supplier(&pool, "Norte").await;
    let item = variant(&pool, "Gelatinas", 0, 0).await;
    let mut request = dto(sup, vec![line(item, 2, 500_000)]);
    request.payment_status = "pending".into();
    let created = purchases::create_supplier_purchase(&pool, request)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO debt_payments (debt_id, amount, paid_on, method, idempotency_key)
         VALUES ($1, 100000, '2026-12-02', 'cash', gen_random_uuid())",
    )
    .bind(created.purchase.debt_id.unwrap())
    .execute(&pool)
    .await
    .unwrap();

    assert!(
        purchases::void_supplier_purchase(&pool, created.purchase.id, void_dto("Prueba"))
            .await
            .is_err()
    );
    assert_eq!(stock_and_cost(&pool, item).await.0, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn decimal_currency_keeps_cents_and_history_filters_by_supplier(pool: PgPool) {
    sqlx::query("UPDATE app_settings SET currency_decimals = 2 WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();
    let one = supplier(&pool, "Uno").await;
    let two = supplier(&pool, "Dos").await;
    let item = variant(&pool, "Piruletas", 0, 0).await;

    let created = purchases::create_supplier_purchase(&pool, dto(one, vec![line(item, 3, 1_250)]))
        .await
        .unwrap();
    assert_eq!(created.purchase.total, 3_750);
    purchases::create_supplier_purchase(&pool, dto(two, vec![line(item, 1, 1_000)]))
        .await
        .unwrap();

    let all = purchases::list_supplier_purchases(&pool, SupplierPurchaseFilterDto::default())
        .await
        .unwrap();
    assert_eq!(all.total, 2);
    let only_one = purchases::list_supplier_purchases(
        &pool,
        SupplierPurchaseFilterDto {
            supplier_id: Some(one),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(only_one.total, 1);
    assert_eq!(only_one.data[0].supplier_name, "Uno");
    assert_eq!(only_one.data[0].line_count, 1);
    assert!(purchases::list_supplier_purchases(
        &pool,
        SupplierPurchaseFilterDto {
            status: Some("otro".into()),
            ..Default::default()
        },
    )
    .await
    .is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn variant_search_finds_active_products_and_treats_wildcards_literally(pool: PgPool) {
    let item = variant(&pool, "Gomitas ácidas", 3, 100_000).await;
    let hidden = variant(&pool, "Gomitas viejas", 3, 100_000).await;
    sqlx::query("UPDATE product_variants SET is_active = FALSE WHERE id = $1")
        .bind(hidden)
        .execute(&pool)
        .await
        .unwrap();
    let search = |query: &str| PurchaseVariantSearchDto {
        query: query.to_string(),
        limit: None,
        supplier_id: None,
    };
    let found = purchases::search_purchase_variants(&pool, search("gomit"))
        .await
        .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].variant_id, item);
    assert!(purchases::search_purchase_variants(&pool, search("%"))
        .await
        .unwrap()
        .is_empty());
    assert!(purchases::search_purchase_variants(&pool, search("  "))
        .await
        .unwrap()
        .is_empty());
}

/// 061 pertenece a otro agente y puede no estar en esta rama: se prueba desde 060.
#[sqlx::test(migrations = false)]
async fn migration_062_is_additive_and_keeps_existing_data(pool: PgPool) {
    let before = Migrator {
        migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 60).cloned().collect()),
        ..Migrator::DEFAULT
    };
    before.run(&pool).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO suppliers (name) VALUES ('Antiguo');
         INSERT INTO categories (name) VALUES ('Dulces');
         INSERT INTO products (category_id, name) SELECT id, 'Gomitas' FROM categories WHERE name = 'Dulces';
         INSERT INTO product_variants (product_id, attributes, price, cost, stock)
             SELECT id, '{}', 5500, 3000, 40 FROM products WHERE name = 'Gomitas';",
    )
    .execute(&pool)
    .await
    .unwrap();
    let snapshot = |table: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, serde_json::Value>(&format!(
                "SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb) FROM {table} t"
            ))
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };
    let old = [
        snapshot("suppliers").await,
        snapshot("products").await,
        snapshot("product_variants").await,
    ];

    ALL.run(&pool).await.unwrap();

    let now = [
        snapshot("suppliers").await,
        snapshot("products").await,
        snapshot("product_variants").await,
    ];
    // La 082 (venta fraccionada) agrega `fractional` y `stock_milli` a las variantes: se quitan de
    // lo nuevo para comprobar que TODO lo anterior quedó idéntico (la 062 no cambia nada).
    let without_082 = |mut table: serde_json::Value| {
        for row in table.as_array_mut().into_iter().flatten() {
            if let Some(object) = row.as_object_mut() {
                object.remove("fractional");
                object.remove("stock_milli");
            }
        }
        table
    };
    assert_eq!(old, now.map(without_082));
    let tables: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.tables
         WHERE table_name IN ('supplier_purchases', 'supplier_purchase_items')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(tables, 2);
    let applied: bool =
        sqlx::query_scalar("SELECT success FROM _sqlx_migrations WHERE version = 62")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(applied);
}

// ---------------------------------------------------------------------------
// Compra por cajas (migración 075): el stock siempre en unidades, dinero exacto.
// ---------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn three_boxes_of_twelve_add_36_units_with_an_exact_total_and_debt(pool: PgPool) {
    let sup = supplier(&pool, "Dulces del Norte").await;
    let gomitas = variant(&pool, "Gomitas", 0, 0).await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;

    // Caja a 10.000,00 (1.000.000 centésimas): 3 cajas = 30.000,00 exactos.
    let detail = purchases::create_supplier_purchase(
        &pool,
        pending(dto(sup, vec![pack_line(gomitas, 3, 1_000_000, caja)])),
    )
    .await
    .unwrap();

    assert_eq!(detail.purchase.total, 3_000_000);
    assert_eq!(detail.items.len(), 1);
    let item = &detail.items[0];
    assert_eq!(item.quantity, 36, "el stock entra en unidades");
    assert_eq!(item.line_total, 3_000_000);
    // 1.000.000 / 12 = 83.333,3 → un solo redondeo a 83.300 (moneda sin decimales).
    assert_eq!(item.unit_cost, 83_300);
    assert_eq!(item.loose_units, 0);
    assert_eq!(item.packs.len(), 1);
    assert_eq!(item.packs[0].packs, 3);
    assert_eq!(item.packs[0].units_each, 12);
    assert_eq!(item.packs[0].pack_cost, 1_000_000);
    assert_eq!(item.packs[0].line_total, 3_000_000);
    assert_eq!(item.packs[0].presentation_name, "Caja x12");

    assert_eq!(stock_and_cost(&pool, gomitas).await, (36, 83_300));
    // Un solo movimiento, de 36 unidades, enlazado a la compra.
    let moves: Vec<(i32, Option<i32>)> = sqlx::query_as(
        "SELECT quantity, purchase_id FROM inventory_movements WHERE variant_id = $1",
    )
    .bind(gomitas)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(moves, vec![(36, Some(detail.purchase.id))]);
    // La deuda con el proveedor es exactamente lo que dice la factura.
    let debt: (i64, String) = sqlx::query_as(
        "SELECT original_amount, creditor_name FROM debts WHERE id = $1",
    )
    .bind(detail.purchase.debt_id.unwrap())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(debt, (3_000_000, "Dulces del Norte".to_string()));
    let sum: i64 = sqlx::query_scalar(
        "SELECT SUM(line_total)::BIGINT FROM supplier_purchase_items WHERE purchase_id = $1",
    )
    .bind(detail.purchase.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(sum, detail.purchase.total);
    // El vínculo guarda el costo por unidad, no el de la caja.
    let last: i64 = sqlx::query_scalar(
        "SELECT last_cost FROM supplier_variants WHERE supplier_id = $1 AND variant_id = $2",
    )
    .bind(sup)
    .bind(gomitas)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(last, 83_300);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_presentation_always_has_units_and_the_client_cannot_send_them(pool: PgPool) {
    let gomitas = variant(&pool, "Gomitas", 0, 0).await;
    // Caja sin unidades (0, 1 o negativas) es imposible en la base.
    for units in [0, 1, -3] {
        let refused = sqlx::query(
            "INSERT INTO product_presentations (variant_id, name, kind, units, price, for_sale)
             VALUES ($1, $2, 'caja', $3, 1000, FALSE)",
        )
        .bind(gomitas)
        .bind(format!("Caja {units}"))
        .bind(units)
        .execute(&pool)
        .await;
        assert!(refused.is_err(), "units={units} debió rechazarse");
    }
    let without = sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, price, for_sale)
         VALUES ($1, 'Sin unidades', 'caja', 1000, FALSE)",
    )
    .bind(gomitas)
    .execute(&pool)
    .await;
    assert!(without.is_err());
    // Y el DTO de la línea ni siquiera tiene un campo de unidades: el JSON del cliente con
    // `units` o `units_each` se ignora y manda lo que dice la base.
    let sup = supplier(&pool, "Dulces").await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;
    let line: PurchaseLineDto = serde_json::from_value(serde_json::json!({
        "variant_id": gomitas, "quantity": 2, "unit_cost": 1_200_000,
        "presentation_id": caja, "units": 1, "units_each": 999
    }))
    .unwrap();
    let detail = purchases::create_supplier_purchase(&pool, dto(sup, vec![line]))
        .await
        .unwrap();
    assert_eq!(detail.items[0].quantity, 24);
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 24);
}

#[sqlx::test(migrations = "./migrations")]
async fn cost_per_box_and_cost_per_unit_give_the_same_stock_cost_and_total(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let by_box = variant(&pool, "Por caja", 0, 0).await;
    let by_unit = variant(&pool, "Por unidad", 0, 0).await;
    let caja = presentation(&pool, by_box, "Caja x12", 12).await;

    // 2 cajas a 12.000,00 la caja  ==  24 unidades a 1.000,00 la unidad.
    let boxes = purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![pack_line(by_box, 2, 1_200_000, caja)]),
    )
    .await
    .unwrap();
    let units = purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![line(by_unit, 24, 100_000)]),
    )
    .await
    .unwrap();
    assert_eq!(boxes.purchase.total, units.purchase.total);
    assert_eq!(boxes.items[0].quantity, units.items[0].quantity);
    assert_eq!(boxes.items[0].unit_cost, 100_000);
    assert_eq!(stock_and_cost(&pool, by_box).await, (24, 100_000));
    assert_eq!(
        stock_and_cost(&pool, by_box).await,
        stock_and_cost(&pool, by_unit).await
    );
    assert!(units.items[0].packs.is_empty(), "sin presentación no hay detalle de cajas");
    assert_eq!(units.items[0].loose_units, 24);

    // Caja en cero = bonificación: entra el stock y el costo no cambia.
    let free = purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![pack_line(by_box, 1, 0, caja)]),
    )
    .await
    .unwrap();
    assert_eq!(free.purchase.total, 0);
    assert_eq!(stock_and_cost(&pool, by_box).await, (36, 100_000));
}

#[sqlx::test(migrations = "./migrations")]
async fn units_boxes_and_half_boxes_of_one_variant_merge_into_one_line(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let gomitas = variant(&pool, "Gomitas", 0, 0).await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;
    let media = presentation(&pool, gomitas, "Media caja x6", 6).await;

    // 13 cajas + 1 media caja + 2 sueltas = 13·12 + 6 + 2 = 164 unidades.
    let lines = vec![
        line(gomitas, 2, 90_000),
        pack_line(gomitas, 13, 1_000_000, caja),
        pack_line(gomitas, 1, 520_000, media),
    ];
    let detail = purchases::create_supplier_purchase(&pool, dto(sup, lines))
        .await
        .unwrap();
    let expected_total = 13 * 1_000_000 + 520_000 + 2 * 90_000;
    assert_eq!(detail.purchase.total, expected_total);
    assert_eq!(detail.items.len(), 1, "una fila por variante");
    let item = &detail.items[0];
    assert_eq!(item.quantity, 164);
    assert_eq!(item.line_total, expected_total);
    assert_eq!(item.packs.len(), 2);
    assert_eq!(item.loose_units, 2);
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 164);
    assert_eq!(movements(&pool, gomitas).await, 1);
    // Costo = total / unidades con un solo redondeo: 13.700.000 / 164 = 83.536,6 → 83.500.
    assert_eq!(stock_and_cost(&pool, gomitas).await.1, 83_500);
    assert_eq!(count(&pool, "supplier_purchase_item_packs").await, 2);
    // El detalle persistido se lee igual con get_supplier_purchase.
    let again = purchases::get_supplier_purchase(&pool, detail.purchase.id)
        .await
        .unwrap();
    assert_eq!(again.items[0].packs.len(), 2);
    assert_eq!(again.items[0].loose_units, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn rounding_happens_once_and_the_debt_stays_exact(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let gomitas = variant(&pool, "Gomitas", 10, 5_000_000).await;
    let caja = presentation(&pool, gomitas, "Caja x3", 3).await;

    // 7 cajas ×3 a 100.000,00 (10.000.000 centésimas): 700.000,00 exactos y 21 unidades.
    let detail = purchases::create_supplier_purchase(
        &pool,
        pending(dto(sup, vec![pack_line(gomitas, 7, 10_000_000, caja)])),
    )
    .await
    .unwrap();
    assert_eq!(detail.purchase.total, 70_000_000);
    let debt: i64 = sqlx::query_scalar("SELECT original_amount FROM debts WHERE id = $1")
        .bind(detail.purchase.debt_id.unwrap())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(debt, 70_000_000);
    assert_eq!(detail.items[0].line_total, 70_000_000);
    // Costo unitario de la línea: 70.000.000 / 21 = 3.333.333,3 → 3.333.300.
    assert_eq!(detail.items[0].unit_cost, 3_333_300);
    // Promedio sobre el TOTAL: (10 · 5.000.000 + 70.000.000) / 31 = 3.870.967,7 → 3.871.000.
    assert_eq!(stock_and_cost(&pool, gomitas).await, (31, 3_871_000));
    assert_eq!(detail.items[0].cost_before, 5_000_000);
    assert_eq!(detail.items[0].cost_after, 3_871_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_a_box_purchase_reverts_stock_cost_and_debt_by_units(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let gomitas = variant(&pool, "Gomitas", 6, 90_000).await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;

    let detail = purchases::create_supplier_purchase(
        &pool,
        pending(dto(sup, vec![pack_line(gomitas, 3, 1_200_000, caja)])),
    )
    .await
    .unwrap();
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 42);
    let cost_after = stock_and_cost(&pool, gomitas).await.1;
    assert_ne!(cost_after, 90_000);

    // Renombrar y cambiar las unidades DESPUÉS de comprar no afecta la factura ni la anulación.
    sqlx::query("UPDATE product_presentations SET name = 'Renombrada', units = 6 WHERE id = $1")
        .bind(caja)
        .execute(&pool)
        .await
        .unwrap();
    let after_edit = purchases::get_supplier_purchase(&pool, detail.purchase.id)
        .await
        .unwrap();
    assert_eq!(after_edit.items[0].packs[0].presentation_name, "Caja x12");
    assert_eq!(after_edit.items[0].packs[0].units_each, 12);

    let voided = purchases::void_supplier_purchase(&pool, detail.purchase.id, void_dto("error"))
        .await
        .unwrap();
    assert_eq!(voided.purchase.status, "voided");
    assert_eq!(stock_and_cost(&pool, gomitas).await, (6, 90_000));
    let debt_voided: bool =
        sqlx::query_scalar("SELECT voided_at IS NOT NULL FROM debts WHERE id = $1")
            .bind(detail.purchase.debt_id.unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(debt_voided);
    // El detalle por cajas queda como historial.
    assert_eq!(count(&pool, "supplier_purchase_item_packs").await, 1);
    assert_eq!(voided.items[0].packs.len(), 1);
    // Salió el stock en una sola salida de 36 unidades ligada a la compra.
    let out: Vec<i32> = sqlx::query_scalar(
        "SELECT quantity FROM inventory_movements
         WHERE purchase_id = $1 AND movement_type::text <> 'purchase' ORDER BY id",
    )
    .bind(detail.purchase.id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(out.iter().map(|q| q.abs()).collect::<Vec<_>>(), vec![36]);
    // No se anula dos veces.
    assert!(
        purchases::void_supplier_purchase(&pool, detail.purchase.id, void_dto("otra"))
            .await
            .is_err()
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_is_blocked_when_part_of_the_boxes_was_already_sold(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let gomitas = variant(&pool, "Gomitas", 0, 0).await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;
    let detail = purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![pack_line(gomitas, 2, 1_200_000, caja)]),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE product_variants SET stock = 20 WHERE id = $1")
        .bind(gomitas)
        .execute(&pool)
        .await
        .unwrap();
    let error = purchases::void_supplier_purchase(&pool, detail.purchase.id, void_dto("x"))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("Gomitas"), "{error}");
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 20);
}

#[sqlx::test(migrations = "./migrations")]
async fn inactive_not_for_purchase_foreign_or_missing_presentations_are_rejected(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let gomitas = variant(&pool, "Gomitas", 5, 100_000).await;
    let chocolates = variant(&pool, "Chocolates", 5, 100_000).await;
    let ok = presentation(&pool, gomitas, "Caja x12", 12).await;
    let inactive = presentation(&pool, gomitas, "Vieja", 24).await;
    let only_sale = presentation(&pool, gomitas, "Solo venta", 6).await;
    let foreign = presentation(&pool, chocolates, "Caja choc", 10).await;
    sqlx::query("UPDATE product_presentations SET is_active = FALSE WHERE id = $1")
        .bind(inactive)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE product_presentations SET for_purchase = FALSE WHERE id = $1")
        .bind(only_sale)
        .execute(&pool)
        .await
        .unwrap();

    for bad in [inactive, only_sale, foreign, 987_654] {
        let result = purchases::create_supplier_purchase(
            &pool,
            // La primera línea es válida: nada puede quedar a medias.
            dto(
                sup,
                vec![line(chocolates, 1, 100_000), pack_line(gomitas, 1, 1_000_000, bad)],
            ),
        )
        .await;
        assert!(result.is_err(), "presentación {bad} debió rechazarse");
    }
    assert_eq!(stock_and_cost(&pool, gomitas).await, (5, 100_000));
    assert_eq!(stock_and_cost(&pool, chocolates).await, (5, 100_000));
    assert_eq!(count(&pool, "supplier_purchases").await, 0);
    assert_eq!(count(&pool, "supplier_purchase_items").await, 0);
    assert_eq!(count(&pool, "supplier_purchase_item_packs").await, 0);
    assert_eq!(count(&pool, "debts").await, 0);
    assert_eq!(movements(&pool, gomitas).await, 0);

    let message = purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![pack_line(gomitas, 1, 1_000_000, foreign)]),
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(message.contains("no pertenece"), "{message}");
    // La válida sí entra.
    purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![pack_line(gomitas, 1, 1_000_000, ok)]),
    )
    .await
    .unwrap();
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 17);
}

#[sqlx::test(migrations = "./migrations")]
async fn units_per_product_are_limited_after_converting_packs(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let gomitas = variant(&pool, "Gomitas", 0, 0).await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;
    // 10.000 cajas ×12 = 120.000 unidades > 100.000 por producto.
    let result = purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![pack_line(gomitas, 10_000, 100, caja)]),
    )
    .await;
    assert!(result.is_err());
    // Repetir la misma presentación se rechaza como el producto repetido de hoy.
    let repeated = purchases::create_supplier_purchase(
        &pool,
        dto(
            sup,
            vec![pack_line(gomitas, 1, 100, caja), pack_line(gomitas, 2, 100, caja)],
        ),
    )
    .await;
    assert!(repeated.is_err());
    assert_eq!(count(&pool, "supplier_purchases").await, 0);
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn resending_a_box_purchase_with_the_same_key_changes_nothing(pool: PgPool) {
    let sup = supplier(&pool, "Dulces").await;
    let gomitas = variant(&pool, "Gomitas", 0, 0).await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;
    let request = pending(dto(sup, vec![pack_line(gomitas, 3, 1_000_000, caja)]));

    let first = purchases::create_supplier_purchase(&pool, request.clone())
        .await
        .unwrap();
    assert!(!first.already_registered);
    let second = purchases::create_supplier_purchase(&pool, request.clone())
        .await
        .unwrap();
    assert!(second.already_registered);
    assert_eq!(second.purchase.id, first.purchase.id);
    assert_eq!(second.items[0].packs.len(), 1);
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 36);
    assert_eq!(movements(&pool, gomitas).await, 1);
    assert_eq!(count(&pool, "supplier_purchase_item_packs").await, 1);
    assert_eq!(count(&pool, "debts").await, 1);

    // Incluso si la presentación ya no se compra, el reenvío devuelve lo registrado.
    sqlx::query("UPDATE product_presentations SET is_active = FALSE WHERE id = $1")
        .bind(caja)
        .execute(&pool)
        .await
        .unwrap();
    let third = purchases::create_supplier_purchase(&pool, request).await.unwrap();
    assert!(third.already_registered);
    assert_eq!(stock_and_cost(&pool, gomitas).await.0, 36);
}

#[sqlx::test(migrations = "./migrations")]
async fn supplier_catalog_lists_linked_active_products_with_last_box_cost(pool: PgPool) {
    let sup = supplier_raw(&pool, "Dulces del Norte").await;
    let other = supplier_raw(&pool, "Otro").await;
    let gomitas = variant_raw(&pool, "Gomitas", 4, 100_000).await;
    let chocolates = variant_raw(&pool, "Chocolates", 0, 0).await;
    let inactive = variant_raw(&pool, "Inactivo", 1, 100_000).await;
    let unlinked = variant_raw(&pool, "Sin vínculo", 1, 100_000).await;
    let caja = presentation(&pool, gomitas, "Caja x12", 12).await;
    let media = presentation(&pool, gomitas, "Media x6", 6).await;
    let hidden = presentation(&pool, gomitas, "Solo venta", 24).await;
    sqlx::query("UPDATE product_presentations SET for_purchase = FALSE WHERE id = $1")
        .bind(hidden)
        .execute(&pool)
        .await
        .unwrap();

    // La compra EXIGE el vínculo: se vinculan a mano (los que se compran) y chocolates después.
    for (supplier_id, variant_id) in [(sup, gomitas), (sup, inactive), (other, gomitas)] {
        sqlx::query("INSERT INTO supplier_variants (supplier_id, variant_id) VALUES ($1, $2)")
            .bind(supplier_id)
            .bind(variant_id)
            .execute(&pool)
            .await
            .unwrap();
    }
    // Comprar actualiza el costo habitual de los productos con costo > 0.
    purchases::create_supplier_purchase(
        &pool,
        dto(sup, vec![pack_line(gomitas, 1, 1_000_000, caja), line(inactive, 1, 100_000)]),
    )
    .await
    .unwrap();
    // Una compra posterior más cara de la misma caja es la que cuenta como «último costo».
    let mut later = dto(sup, vec![pack_line(gomitas, 2, 1_100_000, caja)]);
    later.purchased_on = day("2026-12-05");
    purchases::create_supplier_purchase(&pool, later).await.unwrap();
    // Otro proveedor y una compra anulada no cuentan.
    purchases::create_supplier_purchase(
        &pool,
        dto(other, vec![pack_line(gomitas, 1, 900_000, caja)]),
    )
    .await
    .unwrap();
    let mut cancelled = dto(sup, vec![pack_line(gomitas, 1, 5_000_000, caja)]);
    cancelled.purchased_on = day("2026-12-10");
    let cancelled = purchases::create_supplier_purchase(&pool, cancelled).await.unwrap();
    purchases::void_supplier_purchase(&pool, cancelled.purchase.id, void_dto("x"))
        .await
        .unwrap();
    sqlx::query("UPDATE product_variants SET is_active = FALSE WHERE id = $1")
        .bind(inactive)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO supplier_variants (supplier_id, variant_id, last_cost) VALUES ($1, $2, 0)",
    )
    .bind(sup)
    .bind(chocolates)
    .execute(&pool)
    .await
    .unwrap();
    let _ = unlinked;

    let catalog = purchases::list_supplier_purchase_catalog(&pool, sup).await.unwrap();
    let ids: Vec<i32> = catalog.iter().map(|row| row.variant_id).collect();
    assert_eq!(ids.len(), 2, "solo vinculados y activos: {ids:?}");
    assert!(ids.contains(&gomitas) && ids.contains(&chocolates));
    let row = catalog.iter().find(|row| row.variant_id == gomitas).unwrap();
    assert_eq!(row.stock, 4 + 12 + 24 + 12); // la compra anulada ya no cuenta
    assert_eq!(row.packs.len(), 2, "sin la presentación que no se compra");
    let by_id = |id: i32| row.packs.iter().find(|pack| pack.presentation_id == id).unwrap();
    assert_eq!(by_id(caja).last_pack_cost, Some(1_100_000));
    assert_eq!(by_id(caja).units, 12);
    assert_eq!(by_id(media).last_pack_cost, None);
    let empty = catalog.iter().find(|row| row.variant_id == chocolates).unwrap();
    assert!(empty.packs.is_empty());
    assert!(purchases::list_supplier_purchase_catalog(&pool, 999_999).await.is_err());

    // La búsqueda de productos también ofrece las presentaciones de compra.
    let found = purchases::search_purchase_variants(
        &pool,
        PurchaseVariantSearchDto { query: "Gomitas".into(), limit: None, supplier_id: None },
    )
    .await
    .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].packs.len(), 2);
    assert_eq!(found[0].packs[0].units, 12, "de mayor a menor");
}
