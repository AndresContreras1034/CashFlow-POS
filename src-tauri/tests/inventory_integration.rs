use pos_lib::modules::inventory::{
    dto::{
        CreateVariantDto, KardexFilterDto, NullableField, StockAdjustmentMilliDto,
        StockEntryDto, StockEntryMilliDto, StockOutDto, StockOutMilliDto, UpdateVariantDto,
    },
    models::{MovementReason, ProductVariant, StockStatus},
    repository, service,
};
use serde_json::json;
use sqlx::PgPool;

async fn seed_product(pool: &PgPool) -> i32 {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'p') RETURNING id")
        .bind(category_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn create_dto(product_id: i32, price: i64, cost: Option<i64>) -> CreateVariantDto {
    CreateVariantDto {
        product_id,
        attributes: json!({}),
        sku: None,
        barcode: None,
        price,
        cost,
        stock: None,
        stock_min: None,
        allow_negative: None,
        fractional: None,
        stock_milli: None,
    }
}

fn update_dto(price: Option<i64>, cost: Option<i64>) -> UpdateVariantDto {
    UpdateVariantDto {
        attributes: None,
        sku: NullableField::Absent,
        barcode: NullableField::Absent,
        price,
        cost,
        stock_min: None,
        allow_negative: None,
        is_active: None,
        fractional: None,
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn n01_precio_entero_en_cop_se_acepta(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    service::create_variant(&pool, create_dto(product_id, 4_500_000, Some(2_000_000)))
        .await
        .expect("precio válido");
}

#[sqlx::test(migrations = "./migrations")]
async fn n02_precio_con_fraccion_se_rechaza_al_crear(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let message = service::create_variant(&pool, create_dto(product_id, 4_500_050, None))
        .await
        .expect_err("fracción en COP")
        .to_string();
    assert!(message.contains("fracciones"), "{message}");
}

#[sqlx::test(migrations = "./migrations")]
async fn n03_costo_con_fraccion_se_rechaza_al_crear(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let message = service::create_variant(&pool, create_dto(product_id, 4_500_000, Some(150)))
        .await
        .expect_err("costo con fracción")
        .to_string();
    assert!(message.contains("fracciones"), "{message}");
}

#[sqlx::test(migrations = "./migrations")]
async fn n04_precio_con_fraccion_se_rechaza_al_editar(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 1_000_000, None))
        .await
        .unwrap();
    let message = service::update_variant(&pool, variant.id, update_dto(Some(1_000_001), None))
        .await
        .expect_err("fracción al editar")
        .to_string();
    assert!(message.contains("fracciones"), "{message}");
}

#[sqlx::test(migrations = "./migrations")]
async fn n05_con_dos_decimales_se_aceptan_centavos(pool: PgPool) {
    sqlx::query("UPDATE app_settings SET currency = 'USD', currency_decimals = 2 WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();
    let product_id = seed_product(&pool).await;
    service::create_variant(&pool, create_dto(product_id, 1_999, Some(1_050)))
        .await
        .expect("centavos válidos en USD");
}

#[sqlx::test(migrations = "./migrations")]
async fn n06_editar_otros_campos_no_exige_precio(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 1_000_000, None))
        .await
        .unwrap();
    service::update_variant(&pool, variant.id, update_dto(None, None))
        .await
        .expect("sin precio ni costo no valida importes");
}

#[sqlx::test(migrations = "./migrations")]
async fn optional_product_fields_can_be_cleared_with_null_or_empty_strings(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    sqlx::query(
        "UPDATE products SET description = 'description', brand = 'brand', image_url = 'image' WHERE id = $1",
    )
    .bind(product_id)
    .execute(&pool)
    .await
    .unwrap();

    let dto = serde_json::from_value(json!({
        "description": null,
        "brand": "",
        "image_url": ""
    }))
    .unwrap();
    service::update_product(&pool, product_id, dto)
        .await
        .unwrap();

    let fields: (Option<String>, Option<String>, Option<String>) =
        sqlx::query_as("SELECT description, brand, image_url FROM products WHERE id = $1")
            .bind(product_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(fields, (None, None, None));
}

#[sqlx::test(migrations = "./migrations")]
async fn optional_variant_codes_can_be_cleared(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(
        &pool,
        CreateVariantDto {
            product_id,
            attributes: json!({"color": "blue"}),
            sku: Some("SKU-1".into()),
            barcode: Some("BARCODE-1".into()),
            price: 1_000_000,
            cost: None,
            stock: None,
            stock_min: None,
            allow_negative: None,
            fractional: None,
            stock_milli: None,
        },
    )
    .await
    .unwrap();

    let dto = serde_json::from_value(json!({"sku": "", "barcode": null})).unwrap();
    let updated = service::update_variant(&pool, variant.id, dto)
        .await
        .unwrap();
    assert_eq!(updated.sku, None);
    let barcode: Option<String> =
        sqlx::query_scalar("SELECT barcode FROM product_variants WHERE id = $1")
            .bind(variant.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(barcode, None);
}

#[sqlx::test(migrations = "./migrations")]
async fn stock_entry_rejects_excessive_quantity_and_invalid_cost(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 1_000_000, None))
        .await
        .unwrap();

    for (quantity, unit_cost) in [(1_000_001, None), (1, Some(-100)), (1, Some(150))] {
        let result = service::register_stock_entry(
            &pool,
            StockEntryDto {
                variant_id: variant.id,
                quantity,
                unit_cost,
                notes: None,
                created_by: None,
                idempotency_key: None,
            },
        )
        .await;
        assert!(result.is_err());
    }

    let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stock, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn stock_entry_accepts_cent_precision_when_currency_has_two_decimals(pool: PgPool) {
    sqlx::query("UPDATE app_settings SET currency_decimals = 2 WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 10_000, None))
        .await
        .unwrap();

    service::register_stock_entry(
        &pool,
        StockEntryDto {
            variant_id: variant.id,
            quantity: 1,
            unit_cost: Some(105),
            notes: None,
            created_by: None,
            idempotency_key: None,
        },
    )
    .await
    .expect("cent-based cost is valid with two currency decimals");
}

#[sqlx::test(migrations = "./migrations")]
async fn stock_entry_overflow_is_rejected_without_changing_stock(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 1_000_000, None))
        .await
        .unwrap();
    sqlx::query("UPDATE product_variants SET stock = $1 WHERE id = $2")
        .bind(i32::MAX)
        .bind(variant.id)
        .execute(&pool)
        .await
        .unwrap();

    let result = service::register_stock_entry(
        &pool,
        StockEntryDto {
            variant_id: variant.id,
            quantity: 1,
            unit_cost: None,
            notes: None,
            created_by: None,
            idempotency_key: None,
        },
    )
    .await;
    assert!(result.is_err());

    let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stock, i32::MAX);
}

#[sqlx::test(migrations = "./migrations")]
async fn duplicate_variant_code_returns_a_friendly_conflict(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let first = service::create_variant(
        &pool,
        CreateVariantDto {
            product_id,
            attributes: json!({"color": "red"}),
            sku: Some("UNIQUE-SKU".into()),
            barcode: None,
            price: 1_000_000,
            cost: None,
            stock: None,
            stock_min: None,
            allow_negative: None,
            fractional: None,
            stock_milli: None,
        },
    )
    .await
    .unwrap();
    let second = service::create_variant(
        &pool,
        CreateVariantDto {
            product_id,
            attributes: json!({"color": "blue"}),
            sku: Some("SECOND-SKU".into()),
            barcode: None,
            price: 1_000_000,
            cost: None,
            stock: None,
            stock_min: None,
            allow_negative: None,
            fractional: None,
            stock_milli: None,
        },
    )
    .await
    .unwrap();
    let duplicate = service::update_variant(
        &pool,
        second.id,
        serde_json::from_value(json!({"sku": "UNIQUE-SKU"})).unwrap(),
    )
    .await
    .unwrap_err();

    assert_eq!(
        duplicate.to_string(),
        "Ya existe un registro con esos datos"
    );
    let sku: String = sqlx::query_scalar("SELECT sku FROM product_variants WHERE id = $1")
        .bind(first.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sku, "UNIQUE-SKU");
}

#[sqlx::test(migrations = "./migrations")]
async fn kardex_orders_equal_timestamps_by_id_and_paginates(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 1_000_000, None))
        .await
        .unwrap();
    let timestamp = chrono::DateTime::parse_from_rfc3339("2025-01-01T12:00:00Z")
        .unwrap()
        .with_timezone(&chrono::Utc);

    for quantity in 1..=3 {
        sqlx::query(
            "INSERT INTO inventory_movements
                 (variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, created_by, created_at)
             VALUES ($1, 'manual_in', $2, 0, $2, 0, 'test', $3)",
        )
        .bind(variant.id)
        .bind(quantity)
        .bind(timestamp)
        .execute(&pool)
        .await
        .unwrap();
    }

    let filter = KardexFilterDto {
        variant_id: Some(variant.id),
        product_id: None,
        movement_type: None,
        date_from: None,
        date_to: None,
        page: Some(1),
        page_size: Some(2),
    };
    let (rows, total) = repository::get_kardex(&pool, &filter).await.unwrap();

    assert_eq!(total, 3);
    assert_eq!(rows.len(), 2);
    assert!(rows[0].id > rows[1].id);
}

#[sqlx::test(migrations = "./migrations")]
async fn manual_entry_with_same_key_is_applied_once(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 1_000, None))
        .await
        .unwrap();
    let key = uuid::Uuid::new_v4();
    let entry = || StockEntryDto {
        variant_id: variant.id,
        quantity: 5,
        unit_cost: None,
        notes: None,
        created_by: None,
        idempotency_key: Some(key),
    };

    let first = service::register_manual_entry(&pool, entry()).await.unwrap();
    let replay = service::register_manual_entry(&pool, entry()).await.unwrap();
    assert_eq!(first.stock, 5);
    assert_eq!(replay.stock, 5, "el reenvío no debe sumar otra vez");

    let movements: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM inventory_movements WHERE idempotency_key = $1",
    )
    .bind(key)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(movements, 1);

    // Misma clave con otra cantidad: es un error, no una repetición.
    let mut other = entry();
    other.quantity = 9;
    assert!(service::register_manual_entry(&pool, other).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn manual_out_replay_succeeds_even_if_stock_no_longer_covers_it(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = service::create_variant(&pool, create_dto(product_id, 1_000, None))
        .await
        .unwrap();
    service::register_manual_entry(
        &pool,
        StockEntryDto {
            variant_id: variant.id,
            quantity: 3,
            unit_cost: None,
            notes: None,
            created_by: None,
            idempotency_key: None,
        },
    )
    .await
    .unwrap();
    sqlx::query("UPDATE product_variants SET allow_negative = FALSE WHERE id = $1")
        .bind(variant.id)
        .execute(&pool)
        .await
        .unwrap();

    let key = uuid::Uuid::new_v4();
    let out = || StockOutDto {
        variant_id: variant.id,
        quantity: 3,
        unit_cost: None,
        reason: Some(pos_lib::modules::inventory::models::MovementReason::Damaged),
        notes: None,
        created_by: None,
        sale_id: None,
        idempotency_key: Some(key),
    };
    let first = service::register_manual_out(&pool, out()).await.unwrap();
    assert_eq!(first.stock, 0);
    // Reintento: el stock ya es 0 y la salida original no cabe otra vez, pero
    // es la misma operación y debe resolverse sin error ni segunda resta.
    let replay = service::register_manual_out(&pool, out()).await.unwrap();
    assert_eq!(replay.stock, 0);
}

// ───────────────────────── F-3 / F-4: casilla «Caja» y existencias en milésimas ─────────────────────────

/// Variante nueva del producto; `fractional` marca la casilla «Caja»; `stock_milli` = stock inicial.
async fn variant_with(
    pool: &PgPool,
    product_id: i32,
    name: &str,
    fractional: bool,
    stock_milli: Option<i64>,
) -> ProductVariant {
    let mut dto = create_dto(product_id, 200_000, Some(120_000));
    dto.attributes = json!({ "tipo": name });
    dto.fractional = Some(fractional);
    dto.stock_milli = stock_milli;
    service::create_variant(pool, dto).await.unwrap()
}

fn entry_milli(variant_id: i32, quantity_milli: i64) -> StockEntryMilliDto {
    StockEntryMilliDto {
        variant_id,
        quantity_milli,
        unit_cost: None,
        notes: None,
        created_by: None,
        idempotency_key: None,
    }
}

fn out_milli(variant_id: i32, quantity_milli: i64) -> StockOutMilliDto {
    StockOutMilliDto {
        variant_id,
        quantity_milli,
        unit_cost: None,
        reason: Some(MovementReason::Damaged),
        notes: None,
        created_by: None,
        sale_id: None,
        idempotency_key: None,
    }
}

async fn movements_of(pool: &PgPool, variant_id: i32) -> Vec<(i32, i64, i64, i64, i32, i32)> {
    sqlx::query_as(
        "SELECT quantity, quantity_milli, stock_before_milli, stock_after_milli,
                stock_before, stock_after
         FROM inventory_movements WHERE variant_id = $1 ORDER BY id",
    )
    .bind(variant_id)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn f3_caja_se_crea_con_stock_decimal_y_deriva_el_entero(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let variant = variant_with(&pool, product_id, "caja", true, Some(2_500)).await;

    assert!(variant.fractional);
    assert_eq!(variant.stock_milli, 2_500);
    assert_eq!(variant.stock, 2, "la columna entera heredada es el piso");
    // Movimiento inicial: cantidad = techo, existencias = piso; la verdad es la milésima.
    assert_eq!(
        movements_of(&pool, variant.id).await,
        vec![(3, 2_500, 0, 2_500, 0, 2)]
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn f3_variante_normal_no_admite_stock_decimal_ni_cambia_con_enteros(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let message = service::create_variant(&pool, {
        let mut dto = create_dto(product_id, 200_000, None);
        dto.stock_milli = Some(2_500);
        dto
    })
    .await
    .expect_err("stock decimal sin «Caja»")
    .to_string();
    assert!(message.contains("Caja"), "{message}");

    // Sin la casilla todo sigue entero: el stock inicial entero deriva stock_milli = stock × 1000.
    let mut dto = create_dto(product_id, 200_000, None);
    dto.stock = Some(7);
    let variant = service::create_variant(&pool, dto).await.unwrap();
    assert!(!variant.fractional);
    assert_eq!((variant.stock, variant.stock_milli), (7, 7_000));
    assert_eq!(
        movements_of(&pool, variant.id).await,
        vec![(7, 7_000, 0, 7_000, 0, 7)]
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn f3_el_trigger_deja_pasar_al_escritor_viejo_en_variante_normal_y_lo_frena_en_caja(
    pool: PgPool,
) {
    let product_id = seed_product(&pool).await;
    let normal = variant_with(&pool, product_id, "normal", false, None).await;
    let caja = variant_with(&pool, product_id, "caja", true, Some(2_500)).await;

    // Escritor viejo (solo la columna entera) en una variante normal: stock_milli = stock × 1000.
    sqlx::query("UPDATE product_variants SET stock = 7 WHERE id = $1")
        .bind(normal.id)
        .execute(&pool)
        .await
        .unwrap();
    let milli: i64 = sqlx::query_scalar("SELECT stock_milli FROM product_variants WHERE id = $1")
        .bind(normal.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(milli, 7_000);

    // En una «Caja» el escritor viejo falla fuerte (no se equivoca en silencio).
    let refused = sqlx::query("UPDATE product_variants SET stock = 3 WHERE id = $1")
        .bind(caja.id)
        .execute(&pool)
        .await;
    assert!(refused.is_err());
    let milli: i64 = sqlx::query_scalar("SELECT stock_milli FROM product_variants WHERE id = $1")
        .bind(caja.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(milli, 2_500);

    // Una variante normal no puede quedar con decimales.
    let decimals = sqlx::query("UPDATE product_variants SET stock_milli = 1500 WHERE id = $1")
        .bind(normal.id)
        .execute(&pool)
        .await;
    assert!(decimals.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn f3_apagar_caja_solo_si_nunca_hubo_fracciones(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let limpia = variant_with(&pool, product_id, "limpia", true, Some(3_000)).await;
    let usada = variant_with(&pool, product_id, "usada", true, Some(3_000)).await;
    service::register_manual_out_milli(&pool, out_milli(usada.id, 500))
        .await
        .unwrap();

    let mut off = update_dto(None, None);
    off.fractional = Some(false);
    let updated = service::update_variant(&pool, limpia.id, off).await.unwrap();
    assert!(!updated.fractional);

    // La otra ya tiene stock y movimientos con fracciones: no se puede volver a enteros.
    let mut off = update_dto(None, None);
    off.fractional = Some(false);
    let message = service::update_variant(&pool, usada.id, off)
        .await
        .expect_err("tiene fracciones")
        .to_string();
    assert!(message.contains("no se puede volver a unidades enteras"), "{message}");
    assert!(service::get_variant(&pool, usada.id).await.unwrap().fractional);

    // El trigger protege también a quien escriba directo en la base.
    let direct = sqlx::query("UPDATE product_variants SET fractional = FALSE WHERE id = $1")
        .bind(usada.id)
        .execute(&pool)
        .await;
    assert!(direct.is_err());

    // Encenderla siempre se puede.
    let mut on = update_dto(None, None);
    on.fractional = Some(true);
    assert!(service::update_variant(&pool, limpia.id, on).await.unwrap().fractional);
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_entradas_y_salidas_fraccionarias_suman_exacto(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let caja = variant_with(&pool, product_id, "caja", true, None).await;

    // 0,1 + 0,2 en milésimas es exactamente 0,3 (en flotantes no lo sería).
    service::register_manual_entry_milli(&pool, entry_milli(caja.id, 100))
        .await
        .unwrap();
    let after = service::register_manual_entry_milli(&pool, entry_milli(caja.id, 200))
        .await
        .unwrap();
    assert_eq!(after.stock_milli, 300);
    assert_eq!(after.stock, 0);

    let after = service::register_manual_out_milli(&pool, out_milli(caja.id, 125))
        .await
        .unwrap();
    assert_eq!(after.stock_milli, 175);
    assert_eq!(
        movements_of(&pool, caja.id).await,
        vec![
            (1, 100, 0, 100, 0, 0),
            (1, 200, 100, 300, 0, 0),
            (1, 125, 300, 175, 0, 0),
        ]
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_sin_la_casilla_las_cantidades_con_decimales_se_rechazan(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let normal = variant_with(&pool, product_id, "normal", false, Some(5_000)).await;

    let message = service::register_manual_entry_milli(&pool, entry_milli(normal.id, 500))
        .await
        .expect_err("0,5 en variante normal")
        .to_string();
    assert!(message.contains("Caja"), "{message}");
    assert!(service::register_manual_out_milli(&pool, out_milli(normal.id, 1_500))
        .await
        .is_err());
    let adjust = StockAdjustmentMilliDto {
        variant_id: normal.id,
        actual_stock_milli: 2_500,
        reason: Some(MovementReason::Damaged),
        notes: None,
        created_by: None,
    };
    assert!(service::adjust_stock_milli(&pool, adjust).await.is_err());
    assert_eq!(service::get_variant(&pool, normal.id).await.unwrap().stock_milli, 5_000);

    // Enteros en milésimas siguen funcionando igual que el DTO entero de siempre.
    let after = service::register_manual_entry_milli(&pool, entry_milli(normal.id, 2_000))
        .await
        .unwrap();
    assert_eq!((after.stock, after.stock_milli), (7, 7_000));
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_stock_insuficiente_se_dice_con_decimales_y_respeta_allow_negative(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let caja = variant_with(&pool, product_id, "caja", true, Some(250)).await;
    let mut strict = update_dto(None, None);
    strict.allow_negative = Some(false);
    service::update_variant(&pool, caja.id, strict).await.unwrap();

    let message = service::register_manual_out_milli(&pool, out_milli(caja.id, 500))
        .await
        .expect_err("0,5 de 0,25")
        .to_string();
    assert!(message.contains("Disponible: 0,25, solicitado: 0,5"), "{message}");

    // Permitiendo negativo, la salida deja −0,25 (el entero heredado es el piso: −1).
    let mut lax = update_dto(None, None);
    lax.allow_negative = Some(true);
    service::update_variant(&pool, caja.id, lax).await.unwrap();
    let after = service::register_manual_out_milli(&pool, out_milli(caja.id, 500))
        .await
        .unwrap();
    assert_eq!((after.stock_milli, after.stock), (-250, -1));
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_ajuste_fraccionario_registra_la_diferencia_exacta(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let caja = variant_with(&pool, product_id, "caja", true, Some(2_500)).await;

    let adjusted = service::adjust_stock_milli(
        &pool,
        StockAdjustmentMilliDto {
            variant_id: caja.id,
            actual_stock_milli: 1_750,
            reason: Some(MovementReason::Damaged),
            notes: None,
            created_by: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(adjusted.stock_milli, 1_750);
    assert_eq!(
        movements_of(&pool, caja.id).await.last().copied(),
        Some((1, 750, 2_500, 1_750, 2, 1))
    );

    // El kardex expone las milésimas exactas.
    let filter = KardexFilterDto {
        variant_id: Some(caja.id),
        product_id: None,
        movement_type: Some("adjustment".into()),
        date_from: None,
        date_to: None,
        page: Some(1),
        page_size: Some(10),
    };
    let (rows, total) = repository::get_kardex(&pool, &filter).await.unwrap();
    assert_eq!(total, 1);
    assert_eq!(
        (rows[0].quantity_milli, rows[0].stock_before_milli, rows[0].stock_after_milli),
        (750, 2_500, 1_750)
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_reenvio_con_la_misma_clave_no_repite_la_entrada_fraccionaria(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let caja = variant_with(&pool, product_id, "caja", true, None).await;
    let key = uuid::Uuid::new_v4();
    let entry = |milli: i64| StockEntryMilliDto {
        idempotency_key: Some(key),
        ..entry_milli(caja.id, milli)
    };

    let first = service::register_manual_entry_milli(&pool, entry(250)).await.unwrap();
    let replay = service::register_manual_entry_milli(&pool, entry(250)).await.unwrap();
    assert_eq!((first.stock_milli, replay.stock_milli), (250, 250));
    // Misma clave con otra cantidad (aunque el techo sea igual) es un error, no una repetición.
    assert!(service::register_manual_entry_milli(&pool, entry(300)).await.is_err());
    assert_eq!(movements_of(&pool, caja.id).await.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_valor_y_alertas_de_stock_usan_las_milesimas(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    // Costo $1.200 (120.000 centésimas), precio $2.000.
    let caja = variant_with(&pool, product_id, "caja", true, Some(2_500)).await;
    let normal = variant_with(&pool, product_id, "normal", false, Some(3_000)).await;

    // 2,5 × 120.000 + 3 × 120.000 = 660.000; potencial 2,5 × 200.000 + 3 × 200.000 = 1.100.000.
    let value = service::get_inventory_value(&pool).await.unwrap();
    assert_eq!(value.value_at_cost, 660_000);
    assert_eq!(value.potential_sale_value, 1_100_000);

    // «Poco» = 0 < stock ≤ mínimo (en unidades): 0,5 con mínimo 1 es poco aunque el piso sea 0.
    let mut min = update_dto(None, None);
    min.stock_min = Some(1);
    service::update_variant(&pool, caja.id, min).await.unwrap();
    service::register_manual_out_milli(&pool, out_milli(caja.id, 2_000))
        .await
        .unwrap();
    let caja = service::get_variant(&pool, caja.id).await.unwrap();
    assert_eq!((caja.stock, caja.stock_milli), (0, 500));
    assert_eq!(caja.stock_status(), StockStatus::Low);

    let low = service::get_low_stock(&pool).await.unwrap();
    assert_eq!(low.len(), 1);
    assert_eq!((low[0].variant_id, low[0].stock_status.as_str(), low[0].stock_milli), (caja.id, "low", 500));
    let stats = service::get_product_stock_stats(&pool, vec![product_id]).await.unwrap();
    assert_eq!(stats[0].total_stock_milli, 3_500);
    assert_eq!(stats[0].low_variants, 1);
    assert_eq!(stats[0].out_variants, 0);
    let _ = normal;
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_el_filtro_de_estado_de_stock_de_productos_usa_las_milesimas(pool: PgPool) {
    use pos_lib::modules::inventory::dto::ProductFilterDto;
    let product_id = seed_product(&pool).await;
    let caja = variant_with(&pool, product_id, "caja", true, Some(500)).await;
    let mut min = update_dto(None, None);
    min.stock_min = Some(1);
    service::update_variant(&pool, caja.id, min).await.unwrap();

    let filter = |status: StockStatus| ProductFilterDto {
        category_id: None,
        search: None,
        is_active: None,
        variant_is_active: None,
        stock_status: Some(status),
        without_supplier: None,
        sort_by: None,
        sort_dir: None,
        page: None,
        page_size: None,
    };
    let low = repository::get_products(&pool, &filter(StockStatus::Low)).await.unwrap();
    let out = repository::get_products(&pool, &filter(StockStatus::OutOfStock)).await.unwrap();
    assert_eq!((low.1, out.1), (1, 0), "0,5 con mínimo 1 es «poco», no «agotado»");
}

#[sqlx::test(migrations = "./migrations")]
async fn f4_compras_y_entradas_enteras_siguen_igual_en_una_caja(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let caja = variant_with(&pool, product_id, "caja", true, Some(500)).await;

    // El DTO entero de siempre (cantidad × 1000) funciona también sobre una «Caja».
    let after = service::register_stock_entry(
        &pool,
        StockEntryDto {
            variant_id: caja.id,
            quantity: 2,
            unit_cost: None,
            notes: None,
            created_by: None,
            idempotency_key: None,
        },
    )
    .await
    .unwrap();
    assert_eq!((after.stock_milli, after.stock), (2_500, 2));
}

/// Seguridad (auditoría): un precio o costo absurdo se rechaza al crear y al editar; el tope exacto sí se acepta.
#[sqlx::test(migrations = "./migrations")]
async fn seg_precio_y_costo_tienen_tope(pool: PgPool) {
    let product_id = seed_product(&pool).await;
    let max = service::MAX_UNIT_MONEY;
    for (price, cost) in [(max + 100, None), (4_500_000, Some(max + 100)), (i64::MAX, None)] {
        let message = service::create_variant(&pool, create_dto(product_id, price, cost))
            .await
            .expect_err("fuera de tope")
            .to_string();
        assert!(message.contains("máximo"), "{message}");
    }
    let ok = service::create_variant(&pool, create_dto(product_id, max, Some(max))).await.expect("el tope exacto es válido");
    for update in [update_dto(Some(max + 100), None), update_dto(None, Some(max + 100))] {
        let message = service::update_variant(&pool, ok.id, update).await.expect_err("fuera de tope").to_string();
        assert!(message.contains("máximo"), "{message}");
    }
    let negative = service::create_variant(&pool, create_dto(product_id, -100, None)).await.expect_err("negativo").to_string();
    assert!(negative.contains("negativo"), "{negative}");
}
