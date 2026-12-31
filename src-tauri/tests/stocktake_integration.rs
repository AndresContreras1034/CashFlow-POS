use pos_lib::modules::{
    inventory::{
        dto::{StockOutDto, StockOutMilliDto},
        models::MovementType,
        repository as inventory_repository,
    },
    stocktake::{dto::CreateStocktakeDto, service as stocktake_service},
};
use sqlx::PgPool;

async fn seed_variant(pool: &PgPool, stock: i32) -> i32 {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('stocktake test') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'product') RETURNING id",
    )
    .bind(category_id)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, stock)
         VALUES ($1, '{}'::jsonb, 10000, $2) RETURNING id",
    )
    .bind(product_id)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn start(pool: &PgPool) -> i32 {
    stocktake_service::start_stocktake(
        pool,
        CreateStocktakeDto {
            category_id: None,
            notes: None,
            created_by: None,
        },
    )
    .await
    .unwrap()
    .id
}

#[sqlx::test(migrations = "./migrations")]
async fn applying_count_keeps_a_sale_made_after_the_count(pool: PgPool) {
    let variant_id = seed_variant(&pool, 10).await;
    let stocktake_id = start(&pool).await;

    stocktake_service::set_count(&pool, stocktake_id, variant_id, Some(8))
        .await
        .unwrap();

    let mut tx = pool.begin().await.unwrap();
    inventory_repository::apply_stock_out(
        &mut tx,
        StockOutDto {
            variant_id,
            quantity: 3,
            unit_cost: None,
            reason: None,
            notes: None,
            created_by: Some("cashier".into()),
            sale_id: None,
            idempotency_key: None,
        },
        MovementType::Sale,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    stocktake_service::apply_stocktake(&pool, stocktake_id, None)
        .await
        .unwrap();

    let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stock, 5);
}

#[sqlx::test(migrations = "./migrations")]
async fn concurrent_scan_increments_are_atomic(pool: PgPool) {
    let variant_id = seed_variant(&pool, 10).await;
    let stocktake_id = start(&pool).await;

    let (first, second) = tokio::join!(
        stocktake_service::increment_count(&pool, stocktake_id, variant_id),
        stocktake_service::increment_count(&pool, stocktake_id, variant_id),
    );
    // Cuál termina primero no está garantizado; lo que importa es que ninguno pise al otro.
    let mut counts = [first.unwrap(), second.unwrap()];
    counts.sort_unstable();
    assert_eq!(counts, [1, 2]);
}

// ───────────────────────── F-4: conteo físico en milésimas ─────────────────────────

/// Variante «Caja» con existencias exactas en milésimas (la columna entera la deriva el trigger).
async fn seed_caja(pool: &PgPool, stock_milli: i64) -> i32 {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('stocktake caja') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'queso') RETURNING id",
    )
    .bind(category_id)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, fractional, stock_milli)
         VALUES ($1, '{}'::jsonb, 10000, TRUE, $2) RETURNING id",
    )
    .bind(product_id)
    .bind(stock_milli)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn stock_milli_of(pool: &PgPool, variant_id: i32) -> i64 {
    sqlx::query_scalar("SELECT stock_milli FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_un_conteo_fraccionario_se_aplica_exacto_y_conserva_lo_vendido_durante_el_conteo(
    pool: PgPool,
) {
    let variant_id = seed_caja(&pool, 2_500).await;
    let stocktake_id = start(&pool).await;

    // Contó 1,75 cuando el sistema decía 2,5; mientras contaba se vendieron 0,25.
    stocktake_service::set_count_milli(&pool, stocktake_id, variant_id, Some(1_750))
        .await
        .unwrap();
    let mut tx = pool.begin().await.unwrap();
    inventory_repository::apply_stock_out_milli(
        &mut tx,
        StockOutMilliDto {
            variant_id,
            quantity_milli: 250,
            unit_cost: None,
            reason: None,
            notes: None,
            created_by: Some("cashier".into()),
            sale_id: None,
            idempotency_key: None,
        },
        MovementType::Sale,
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(stock_milli_of(&pool, variant_id).await, 2_250);

    stocktake_service::apply_stocktake(&pool, stocktake_id, None)
        .await
        .unwrap();

    // 2,25 (actual) + (1,75 contado − 2,5 al empezar) = 1,5.
    assert_eq!(stock_milli_of(&pool, variant_id).await, 1_500);
    let adjustment: (i64, i64, i64) = sqlx::query_as(
        "SELECT quantity_milli, stock_before_milli, stock_after_milli
         FROM inventory_movements
         WHERE variant_id = $1 AND movement_type = 'adjustment'",
    )
    .bind(variant_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(adjustment, (750, 2_250, 1_500));
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_el_conteo_con_decimales_de_una_variante_normal_se_rechaza(pool: PgPool) {
    let variant_id = seed_variant(&pool, 10).await;
    let stocktake_id = start(&pool).await;

    let message = stocktake_service::set_count_milli(&pool, stocktake_id, variant_id, Some(2_500))
        .await
        .expect_err("2,5 en variante normal")
        .to_string();
    assert!(message.contains("Caja"), "{message}");
    // Entero en milésimas y el método de siempre siguen valiendo.
    stocktake_service::set_count_milli(&pool, stocktake_id, variant_id, Some(8_000))
        .await
        .unwrap();
    stocktake_service::set_count(&pool, stocktake_id, variant_id, Some(9))
        .await
        .unwrap();
    assert!(
        stocktake_service::set_count_milli(&pool, stocktake_id, variant_id, Some(-1))
            .await
            .is_err()
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_escanear_suma_una_unidad_entera_a_un_conteo_fraccionario(pool: PgPool) {
    let variant_id = seed_caja(&pool, 4_000).await;
    let stocktake_id = start(&pool).await;

    stocktake_service::set_count_milli(&pool, stocktake_id, variant_id, Some(500))
        .await
        .unwrap();
    let counted = stocktake_service::increment_count(&pool, stocktake_id, variant_id)
        .await
        .unwrap();
    assert_eq!(counted, 1, "el entero devuelto es el piso de 1,5");
    let exact: i64 = sqlx::query_scalar(
        "SELECT counted_stock_milli FROM stocktake_lines
         WHERE stocktake_id = $1 AND variant_id = $2",
    )
    .bind(stocktake_id)
    .bind(variant_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(exact, 1_500);
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_la_revision_expone_la_diferencia_exacta(pool: PgPool) {
    let variant_id = seed_caja(&pool, 2_500).await;
    let stocktake_id = start(&pool).await;
    stocktake_service::set_count_milli(&pool, stocktake_id, variant_id, Some(3_750))
        .await
        .unwrap();

    let review = stocktake_service::get_review(&pool, stocktake_id)
        .await
        .unwrap();
    assert_eq!(review.summary.with_difference, 1);
    assert_eq!(review.summary.surplus_milli, 1_250);
    assert_eq!(review.summary.surplus_units, 1);
    assert_eq!(review.summary.shortage_milli, 0);
    assert_eq!(review.lines.len(), 1);
    let line = &review.lines[0];
    assert!(line.fractional);
    assert_eq!(
        (line.expected_stock_milli, line.current_stock_milli, line.counted_stock_milli),
        (2_500, 2_500, 3_750)
    );
    assert_eq!((line.difference_milli, line.difference), (1_250, 1));

    // Un conteo igual a lo que hay no es diferencia.
    stocktake_service::set_count_milli(&pool, stocktake_id, variant_id, Some(2_500))
        .await
        .unwrap();
    let review = stocktake_service::get_review(&pool, stocktake_id)
        .await
        .unwrap();
    assert_eq!((review.summary.matching, review.lines.len()), (1, 0));
}

#[sqlx::test(migrations = "./migrations")]
async fn goods_that_move_before_a_line_is_counted_are_not_applied_twice(pool: PgPool) {
    let variant_id = seed_variant(&pool, 100).await;
    let stocktake_id = start(&pool).await;
    sqlx::query("UPDATE product_variants SET stock = 150 WHERE id = $1")
        .bind(variant_id)
        .execute(&pool)
        .await
        .unwrap();
    stocktake_service::set_count(&pool, stocktake_id, variant_id, Some(150)).await.unwrap();
    stocktake_service::apply_stocktake(&pool, stocktake_id, None).await.unwrap();
    let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stock, 150);
}
