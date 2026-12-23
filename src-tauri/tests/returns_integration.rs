//! Devoluciones de venta (migración 063): dinero, stock, idempotencia y anulación.
//! Cada prueba usa #[sqlx::test]: base temporal con ./migrations.

use std::sync::atomic::{AtomicU32, Ordering};

use chrono::{NaiveDate, Utc};
use pos_lib::modules::auth::gate::{authorize, NOT_AUTHENTICATED};
use pos_lib::modules::returns::{
    devoluciones_del_periodo,
    dto::{CreateReturnDto, ReturnFilterDto, ReturnItemDto, VoidReturnDto},
    models::{ReturnDestination, ReturnReason},
    service,
};
use pos_lib::modules::sales::{
    dto::{CreateSaleDto, CreateSaleItemDto, CreateSalePaymentDto, VoidSaleDto},
    models::{PaymentMethod, SaleDetail, SaleStatus},
    service as sales_service,
};
use sqlx::PgPool;
use uuid::Uuid;

static SEQ: AtomicU32 = AtomicU32::new(1);

async fn seed_variant(pool: &PgPool, price: i64, stock: i32) -> i32 {
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id")
            .bind(format!("ret-cat-{n}"))
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 =
        sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category_id)
            .bind(format!("ret-prod-{n}"))
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, stock, allow_negative)
         VALUES ($1, '{}'::jsonb, $2, $3, FALSE) RETURNING id",
    )
    .bind(product_id)
    .bind(price)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn settings(pool: &PgPool, bps: i32, decimals: i16) {
    sqlx::query("UPDATE app_settings SET tax_rate_bps = $1, currency_decimals = $2 WHERE id = 1")
        .bind(bps)
        .bind(decimals)
        .execute(pool)
        .await
        .unwrap();
}

async fn stock_of(pool: &PgPool, variant_id: i32) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Venta en efectivo: `(variante, cantidad, descuento de línea)` y descuento global.
async fn sell(
    pool: &PgPool,
    lines: &[(i32, i32, i64)],
    prices: &[i64],
    global_discount: i64,
) -> SaleDetail {
    let gross: i64 = lines
        .iter()
        .zip(prices)
        .map(|((_, quantity, discount), price)| price * i64::from(*quantity) - discount)
        .sum();
    sales_service::create_sale(
        pool,
        CreateSaleDto {
            customer_id: None,
            items: lines
                .iter()
                .map(|(variant_id, quantity, discount)| CreateSaleItemDto {
                    variant_id: *variant_id,
                    quantity: *quantity,
                    discount: (*discount > 0).then_some(*discount),
                })
                .collect(),
            payments: vec![CreateSalePaymentDto {
                method: PaymentMethod::Cash,
                amount: gross - global_discount,
            }],
            discount: (global_discount > 0).then_some(global_discount),
            cash_received: None,
            notes: None,
            courtesy_reason: None,
            created_by: Some("ret-test".to_string()),
            idempotency_key: None,
        },
    )
    .await
    .unwrap()
}

fn today() -> NaiveDate {
    Utc::now().date_naive()
}

fn ret(sale_id: i32, items: Vec<(i32, i32, ReturnDestination)>) -> CreateReturnDto {
    CreateReturnDto {
        idempotency_key: Uuid::new_v4(),
        sale_id,
        route_id: None,
        deliverer_id: None,
        deliverer_name: None,
        return_date: today(),
        reason_code: ReturnReason::Damaged,
        reason_note: None,
        items: items
            .into_iter()
            .map(|(sale_item_id, quantity, destination)| ReturnItemDto {
                sale_item_id,
                quantity,
                quantity_milli: None,
                destination,
            })
            .collect(),
        created_by: Some("ret-op".to_string()),
    }
}

async fn new_driver(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO delivery_drivers (name) VALUES ($1) RETURNING id")
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn new_route(pool: &PgPool, name: &str, driver: Option<i32>) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO delivery_routes (weekday, name, driver_id) VALUES (2, $1, $2) RETURNING id",
    )
    .bind(name)
    .bind(driver)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn error_text<T>(result: Result<T, pos_lib::errors::app_error::AppError>) -> String {
    match result {
        Ok(_) => panic!("se esperaba un error"),
        Err(error) => error.to_string(),
    }
}

use ReturnDestination::{Restock, Waste};

#[sqlx::test(migrations = "./migrations")]
async fn r01_devolucion_parcial_repone_stock_y_no_toca_la_venta(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 10_000, 10).await;
    let sale = sell(&pool, &[(variant, 3, 0)], &[10_000], 0).await;
    assert_eq!(stock_of(&pool, variant).await, 7);
    let before = sqlx::query_as::<_, (i64, i64, i64, i64, String)>(
        "SELECT subtotal, tax, discount, total, status::TEXT FROM sales WHERE id = $1",
    )
    .bind(sale.sale.id)
    .fetch_one(&pool)
    .await
    .unwrap();

    let created = service::create_return(
        &pool,
        ret(sale.sale.id, vec![(sale.items[0].id, 1, Restock)]),
    )
    .await
    .unwrap();
    assert_eq!(created.header.total_units, 1);
    // 1 de 3 sobre 30.000 (COP, sin decimales): 10.000 exactos.
    assert_eq!(created.header.total_value, 10_000);
    assert_eq!(created.header.status, "confirmed");
    assert_eq!(stock_of(&pool, variant).await, 8);

    // La venta queda idéntica.
    let after = sqlx::query_as::<_, (i64, i64, i64, i64, String)>(
        "SELECT subtotal, tax, discount, total, status::TEXT FROM sales WHERE id = $1",
    )
    .bind(sale.sale.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(before, after);

    // Movimiento de inventario con referencia a la venta y a la devolución.
    let (kind, quantity, sale_ref, notes): (String, i32, Option<i32>, Option<String>) =
        sqlx::query_as(
            "SELECT movement_type::TEXT, quantity, sale_id, notes FROM inventory_movements
             WHERE movement_type = 'sale_return' ORDER BY id DESC LIMIT 1",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        (kind.as_str(), quantity, sale_ref),
        ("sale_return", 1, Some(sale.sale.id))
    );
    assert!(notes
        .unwrap()
        .contains(&format!("Devolución #{}", created.header.id)));

    // Auditoría.
    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'return_create' AND entity_id = $1",
    )
    .bind(created.header.id.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn r02_varias_devoluciones_suman_exactamente_la_venta_con_descuentos_e_iva(pool: PgPool) {
    for decimals in [0_i16, 2] {
        settings(&pool, 1900, decimals).await;
        let a = seed_variant(&pool, 3_333, 50).await;
        let b = seed_variant(&pool, 1_250, 50).await;
        // Línea con descuento propio + descuento global que no divide parejo.
        let sale = sell(&pool, &[(a, 3, 101), (b, 7, 0)], &[3_333, 1_250], 777).await;
        let (item_a, item_b) = (sale.items[0].id, sale.items[1].id);

        let mut value = 0;
        let mut tax = 0;
        for (qa, qb) in [(1, 2), (1, 0), (0, 4), (1, 1)] {
            let mut lines = Vec::new();
            if qa > 0 {
                lines.push((item_a, qa, Restock));
            }
            if qb > 0 {
                lines.push((item_b, qb, Waste));
            }
            let created = service::create_return(&pool, ret(sale.sale.id, lines))
                .await
                .unwrap();
            value += created.header.total_value;
            tax += created.header.total_tax;
        }
        // Todo devuelto: coincide con el total y el IVA cobrados (cero deriva).
        assert_eq!(value, sale.sale.total, "valor, decimales {decimals}");
        assert_eq!(tax, sale.sale.tax, "IVA, decimales {decimals}");
        // Y ya no queda nada por devolver.
        let message = error_text(
            service::create_return(&pool, ret(sale.sale.id, vec![(item_a, 1, Restock)])).await,
        )
        .await;
        assert!(
            message.contains("No se puede devolver más de lo vendido"),
            "{message}"
        );
        // El stock repuesto es solo el de destino «vuelve al stock» (3 de A).
        assert_eq!(stock_of(&pool, a).await, 50);
        assert_eq!(stock_of(&pool, b).await, 43);
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn r03_validaciones_estrictas(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 10).await;
    let other = seed_variant(&pool, 5_000, 10).await;
    let sale = sell(&pool, &[(variant, 2, 0)], &[5_000], 0).await;
    let other_sale = sell(&pool, &[(other, 1, 0)], &[5_000], 0).await;
    let item = sale.items[0].id;

    for quantity in [0, -1] {
        let message = error_text(
            service::create_return(&pool, ret(sale.sale.id, vec![(item, quantity, Restock)])).await,
        )
        .await;
        assert!(message.contains("mayor a cero"), "{message}");
    }
    let message = error_text(service::create_return(&pool, ret(sale.sale.id, vec![])).await).await;
    assert!(message.contains("al menos un producto"));
    let message = error_text(
        service::create_return(&pool, ret(sale.sale.id, vec![(item, 3, Restock)])).await,
    )
    .await;
    assert!(
        message.contains("Disponible para devolver: 2, solicitado: 3"),
        "{message}"
    );
    let message = error_text(
        service::create_return(
            &pool,
            ret(sale.sale.id, vec![(item, 1, Restock), (item, 1, Waste)]),
        )
        .await,
    )
    .await;
    assert!(message.contains("repetido"));
    let message = error_text(
        service::create_return(
            &pool,
            ret(sale.sale.id, vec![(other_sale.items[0].id, 1, Restock)]),
        )
        .await,
    )
    .await;
    assert!(message.contains("no pertenece"));
    let message =
        error_text(service::create_return(&pool, ret(999_999, vec![(item, 1, Restock)])).await)
            .await;
    assert!(message.contains("no existe"));

    // «Otro» exige nota.
    let mut dto = ret(sale.sale.id, vec![(item, 1, Restock)]);
    dto.reason_code = ReturnReason::Other;
    assert!(error_text(service::create_return(&pool, dto).await)
        .await
        .contains("Otro"));
    // Fechas imposibles.
    let mut dto = ret(sale.sale.id, vec![(item, 1, Restock)]);
    dto.return_date = today() + chrono::Days::new(10);
    assert!(error_text(service::create_return(&pool, dto).await)
        .await
        .contains("fecha"));
    let mut dto = ret(sale.sale.id, vec![(item, 1, Restock)]);
    dto.return_date = today() - chrono::Days::new(30);
    assert!(error_text(service::create_return(&pool, dto).await)
        .await
        .contains("fecha"));

    // Nada de lo rechazado dejó rastro.
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 0);
    assert_eq!(stock_of(&pool, variant).await, 8);
}

#[sqlx::test(migrations = "./migrations")]
async fn r04_idempotencia_misma_clave_no_duplica(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 10).await;
    let sale = sell(&pool, &[(variant, 4, 0)], &[5_000], 0).await;
    let dto = ret(sale.sale.id, vec![(sale.items[0].id, 2, Restock)]);
    let key = dto.idempotency_key;
    let first = service::create_return(&pool, dto.clone()).await.unwrap();
    let second = service::create_return(&pool, dto.clone()).await.unwrap();
    assert_eq!(first.header.id, second.header.id);
    assert_eq!(stock_of(&pool, variant).await, 8); // 10 - 4 + 2, una sola vez
    let rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns WHERE idempotency_key = $1")
            .bind(key)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(rows, 1);

    // Dos envíos simultáneos con la misma clave: una sola devolución.
    let concurrent = ret(sale.sale.id, vec![(sale.items[0].id, 1, Restock)]);
    let (a, b) = tokio::join!(
        service::create_return(&pool, concurrent.clone()),
        service::create_return(&pool, concurrent.clone())
    );
    assert_eq!(a.unwrap().header.id, b.unwrap().header.id);
    assert_eq!(stock_of(&pool, variant).await, 9);
}

#[sqlx::test(migrations = "./migrations")]
async fn r05_merma_no_repone_stock_ni_registra_movimiento(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 10).await;
    let sale = sell(&pool, &[(variant, 2, 0)], &[5_000], 0).await;
    service::create_return(&pool, ret(sale.sale.id, vec![(sale.items[0].id, 2, Waste)]))
        .await
        .unwrap();
    assert_eq!(stock_of(&pool, variant).await, 8);
    let movements: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM inventory_movements WHERE movement_type = 'sale_return'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(movements, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn r06_anulacion_revierte_stock_y_libera_cantidad(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 4).await;
    let sale = sell(&pool, &[(variant, 4, 0)], &[5_000], 0).await;
    let item = sale.items[0].id;
    let created = service::create_return(&pool, ret(sale.sale.id, vec![(item, 3, Restock)]))
        .await
        .unwrap();
    assert_eq!(stock_of(&pool, variant).await, 3);

    // Sin motivo no se anula.
    let void = |reason: &str| VoidReturnDto {
        reason: reason.to_string(),
        performed_by: Some("ana".into()),
    };
    assert!(
        error_text(service::void_return(&pool, created.header.id, void("  ")).await)
            .await
            .contains("motivo")
    );

    // Si el stock repuesto ya se vendió, no se puede anular.
    let other_sale = sell(&pool, &[(variant, 3, 0)], &[5_000], 0).await;
    assert_eq!(stock_of(&pool, variant).await, 0);
    let message =
        error_text(service::void_return(&pool, created.header.id, void("error")).await).await;
    assert!(message.contains("ya salió del stock"), "{message}");
    assert_eq!(stock_of(&pool, variant).await, 0);
    sales_service::void_sale(
        &pool,
        other_sale.sale.id,
        VoidSaleDto {
            target_status: SaleStatus::Cancelled,
            reason: "x".into(),
            performed_by: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(stock_of(&pool, variant).await, 3);

    let voided = service::void_return(&pool, created.header.id, void("Se registró por error"))
        .await
        .unwrap();
    assert_eq!(voided.header.status, "voided");
    assert_eq!(stock_of(&pool, variant).await, 0);
    // Anular dos veces se rechaza y no mueve stock.
    assert!(
        error_text(service::void_return(&pool, created.header.id, void("otra vez")).await)
            .await
            .contains("ya está anulada")
    );
    assert_eq!(stock_of(&pool, variant).await, 0);

    // La cantidad vuelve a estar disponible.
    let list = service::get_returnable_sale(&pool, sale.sale.id)
        .await
        .unwrap();
    assert_eq!(list.items[0].returned, 0);
    assert_eq!(list.items[0].available, 4);
    let audited: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'return_void'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(audited, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn r07_no_se_anula_la_venta_con_devoluciones_confirmadas(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 4).await;
    let sale = sell(&pool, &[(variant, 2, 0)], &[5_000], 0).await;
    let created = service::create_return(
        &pool,
        ret(sale.sale.id, vec![(sale.items[0].id, 1, Restock)]),
    )
    .await
    .unwrap();
    let void_sale = || {
        sales_service::void_sale(
            &pool,
            sale.sale.id,
            VoidSaleDto {
                target_status: SaleStatus::Cancelled,
                reason: "Error".into(),
                performed_by: None,
            },
        )
    };
    let message = error_text(void_sale().await).await;
    assert!(message.contains("devoluciones confirmadas"), "{message}");
    assert_eq!(stock_of(&pool, variant).await, 3);

    service::void_return(
        &pool,
        created.header.id,
        VoidReturnDto {
            reason: "Revertida".into(),
            performed_by: None,
        },
    )
    .await
    .unwrap();
    void_sale().await.unwrap();
    assert_eq!(stock_of(&pool, variant).await, 4);

    // Una venta anulada ya no admite devoluciones.
    let message = error_text(
        service::create_return(
            &pool,
            ret(sale.sale.id, vec![(sale.items[0].id, 1, Restock)]),
        )
        .await,
    )
    .await;
    assert!(message.contains("anulada"), "{message}");
}

#[sqlx::test(migrations = "./migrations")]
async fn r08_ventas_antiguas_sin_semantica_bruta_se_rechazan(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 4).await;
    let sale = sell(&pool, &[(variant, 2, 0)], &[5_000], 0).await;
    sqlx::query("UPDATE sales SET gross_semantics = FALSE WHERE id = $1")
        .bind(sale.sale.id)
        .execute(&pool)
        .await
        .unwrap();
    let message = error_text(
        service::create_return(
            &pool,
            ret(sale.sale.id, vec![(sale.items[0].id, 1, Restock)]),
        )
        .await,
    )
    .await;
    assert!(message.contains("versión anterior"), "{message}");
    let info = service::get_returnable_sale(&pool, sale.sale.id)
        .await
        .unwrap();
    assert!(!info.returnable);
}

#[sqlx::test(migrations = "./migrations")]
async fn r09_devoluciones_del_periodo_solo_confirmadas_de_la_persona_y_el_rango(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 10_000, 100).await;
    let sale = sell(&pool, &[(variant, 30, 0)], &[10_000], 0).await;
    let item = sale.items[0].id;
    // La venta es de hace 10 días: así se admiten devoluciones con fechas pasadas.
    sqlx::query("UPDATE sales SET created_at = NOW() - INTERVAL '10 days' WHERE id = $1")
        .bind(sale.sale.id)
        .execute(&pool)
        .await
        .unwrap();
    let (ana, luis) = (new_driver(&pool, "Ana").await, new_driver(&pool, "Luis").await);
    let day = |offset: i64| today() - chrono::Days::new(offset as u64);

    let make = |person: Option<i32>, qty: i32, date: NaiveDate| {
        let mut dto = ret(sale.sale.id, vec![(item, qty, Restock)]);
        dto.deliverer_id = person;
        dto.deliverer_name = person.map(|_| "X".to_string());
        dto.return_date = date;
        dto
    };
    let a1 = service::create_return(&pool, make(Some(ana), 2, day(1)))
        .await
        .unwrap();
    service::create_return(&pool, make(Some(ana), 3, day(0)))
        .await
        .unwrap();
    service::create_return(&pool, make(Some(luis), 4, day(0)))
        .await
        .unwrap();
    service::create_return(&pool, make(None, 5, day(0)))
        .await
        .unwrap();
    // Fuera de rango (hace 2 días) y anulada: no cuentan.
    service::create_return(&pool, make(Some(ana), 1, day(2)))
        .await
        .unwrap();
    let to_void = service::create_return(&pool, make(Some(ana), 6, day(0)))
        .await
        .unwrap();
    service::void_return(
        &pool,
        to_void.header.id,
        VoidReturnDto {
            reason: "Error de captura".into(),
            performed_by: None,
        },
    )
    .await
    .unwrap();

    let total = devoluciones_del_periodo(&pool, ana, day(1), day(0))
        .await
        .unwrap();
    assert_eq!(total.return_count, 2);
    assert_eq!(total.total_units, 5);
    assert_eq!(total.total_value, 50_000);
    assert_eq!(total.total_value, a1.header.total_value + 30_000);
    assert_eq!(
        devoluciones_del_periodo(&pool, luis, day(1), day(0))
            .await
            .unwrap()
            .total_value,
        40_000
    );
    assert_eq!(
        devoluciones_del_periodo(&pool, 987_654, day(5), day(0))
            .await
            .unwrap()
            .return_count,
        0
    );
    // Rango invertido: error claro.
    assert!(devoluciones_del_periodo(&pool, ana, day(0), day(3))
        .await
        .is_err());

    // La lista filtra por entregador y totaliza solo confirmadas.
    let list = service::list_returns(
        &pool,
        ReturnFilterDto {
            deliverer_id: Some(ana),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(list.total, 4); // incluye la anulada
    assert_eq!(list.totals.count, 3);
    assert_eq!(list.totals.value, 60_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn r10_ruta_y_entregador_reales_se_guardan_y_los_inexistentes_se_rechazan(pool: PgPool) {
    // Migración 065: ruta y entregador tienen llave foránea (ya validada).
    let mut fks: Vec<(String, bool)> = sqlx::query_as(
        "SELECT a.attname::TEXT, c.convalidated FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
         WHERE c.conrelid = 'sale_returns'::regclass AND c.contype = 'f'",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    fks.sort();
    assert_eq!(
        fks,
        vec![
            ("deliverer_id".to_string(), true),
            ("route_id".to_string(), true),
            ("sale_id".to_string(), true)
        ]
    );

    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 10).await;
    let sale = sell(&pool, &[(variant, 6, 0)], &[5_000], 0).await;
    let item = sale.items[0].id;
    let driver = new_driver(&pool, "Carlos Ruta").await;
    let route = new_route(&pool, "Ruta del martes", Some(driver)).await;

    // Con ruta y entregador reales se guarda; el nombre sale del registro real.
    let mut ok = ret(sale.sale.id, vec![(item, 1, Restock)]);
    ok.route_id = Some(route);
    ok.deliverer_id = Some(driver);
    let saved = service::create_return(&pool, ok).await.unwrap();
    assert_eq!(saved.header.route_id, Some(route));
    assert_eq!(saved.header.deliverer_id, Some(driver));
    assert_eq!(saved.header.deliverer_name.as_deref(), Some("Carlos Ruta"));
    let by_route = service::list_returns(
        &pool,
        ReturnFilterDto { route_id: Some(route), ..Default::default() },
    )
    .await
    .unwrap();
    assert_eq!(by_route.total, 1);

    // Ids que no existen: se rechazan con mensaje claro y no queda nada guardado.
    let mut bad_route = ret(sale.sale.id, vec![(item, 1, Restock)]);
    bad_route.route_id = Some(424_242);
    let text = error_text(service::create_return(&pool, bad_route).await).await;
    assert!(text.contains("ruta"), "{text}");
    let mut bad_driver = ret(sale.sale.id, vec![(item, 1, Restock)]);
    bad_driver.deliverer_id = Some(424_242);
    let text = error_text(service::create_return(&pool, bad_driver).await).await;
    assert!(text.contains("entregador"), "{text}");
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
    // La base lo impide aunque se salte el servicio.
    assert!(sqlx::query("UPDATE sale_returns SET route_id = 424242").execute(&pool).await.is_err());
    assert!(sqlx::query("DELETE FROM delivery_routes WHERE id = $1")
        .bind(route)
        .execute(&pool)
        .await
        .is_err());

    // Las restricciones de la tabla protegen aunque se salte el servicio.
    let bad_reason = sqlx::query(
        "INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code,
             total_value, total_tax, total_units, created_by)
         VALUES ($1, $2, CURRENT_DATE, 'inventado', 0, 0, 1, 'x')",
    )
    .bind(Uuid::new_v4())
    .bind(sale.sale.id)
    .execute(&pool)
    .await;
    assert!(bad_reason.is_err());
    let bad_qty = sqlx::query(
        "INSERT INTO sale_return_items (return_id, sale_item_id, variant_id, quantity, destination, value, tax)
         SELECT id, $1, $2, 0, 'restock', 0, 0 FROM sale_returns LIMIT 1",
    )
    .bind(sale.items[0].id)
    .bind(variant)
    .execute(&pool)
    .await;
    assert!(bad_qty.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn r11_el_gate_exige_sesion_en_todos_los_comandos_de_devoluciones(_pool: PgPool) {
    for command in [
        "create_sale_return",
        "preview_sale_return",
        "void_sale_return",
        "get_sale_return",
        "get_returnable_sale",
        "list_sale_returns",
        "get_devoluciones_del_periodo",
    ] {
        assert_eq!(
            authorize(command, false, true),
            Err(NOT_AUTHENTICATED),
            "{command}"
        );
        assert_eq!(authorize(command, true, true), Ok(()), "{command}");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn r12_la_vista_previa_coincide_con_lo_guardado_y_no_escribe(pool: PgPool) {
    settings(&pool, 1900, 2).await;
    let variant = seed_variant(&pool, 3_333, 20).await;
    let sale = sell(&pool, &[(variant, 3, 50)], &[3_333], 99).await;
    let items = vec![ReturnItemDto {
        sale_item_id: sale.items[0].id,
        quantity: 2,
        quantity_milli: None,
        destination: Restock,
    }];
    let preview = service::preview_return(&pool, sale.sale.id, items)
        .await
        .unwrap();
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 0);
    assert_eq!(stock_of(&pool, variant).await, 17);
    let created = service::create_return(
        &pool,
        ret(sale.sale.id, vec![(sale.items[0].id, 2, Restock)]),
    )
    .await
    .unwrap();
    assert_eq!(preview.total_value, created.header.total_value);
    assert_eq!(preview.total_tax, created.header.total_tax);
}

/// B1: un entregador con el nombre más largo permitido (120) no rompe la devolución.
#[sqlx::test(migrations = "./migrations")]
async fn r13_un_entregador_con_nombre_de_120_caracteres_no_rompe_la_devolucion(pool: PgPool) {
    settings(&pool, 1900, 0).await;
    let variant = seed_variant(&pool, 5_000, 10).await;
    let sale = sell(&pool, &[(variant, 6, 0)], &[5_000], 0).await;
    let item = sale.items[0].id;
    let long_name = "N".repeat(120);
    let driver = new_driver(&pool, &long_name).await;
    let mut dto = ret(sale.sale.id, vec![(item, 1, Restock)]);
    dto.deliverer_id = Some(driver);
    let saved = service::create_return(&pool, dto).await.unwrap();
    assert_eq!(saved.header.deliverer_name.as_deref(), Some(long_name.as_str()));
}
