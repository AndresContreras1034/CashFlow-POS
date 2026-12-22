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

async fn supplier(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO suppliers (name, payment_terms_days) VALUES ($1, 15) RETURNING id")
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn variant(pool: &PgPool, name: &str, stock: i32, cost: i64) -> i32 {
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
    }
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
    assert_eq!(old, now);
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
