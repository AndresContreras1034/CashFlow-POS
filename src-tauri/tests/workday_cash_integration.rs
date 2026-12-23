//! ADM-01: el cuadre de caja de la jornada (`cash`) se guarda por celular y turno,
//! sin duplicarse al reimportar, y se consulta por día y vendedor.

use chrono::NaiveDate;
use pos_lib::modules::sales::workday_import::{import_workday_sales, list_workday_cash};
use serde_json::{json, Value};
use sqlx::{Executor, PgPool};

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;
const SHIFT: &str = "shift-w1-20261209-1";

async fn seed(pool: &PgPool) {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu 80 g') RETURNING id",
    )
    .bind(category_id)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, $2, $3, 50)",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .execute(pool)
    .await
    .unwrap();
}

/// Una jornada de 1 venta con la caja dada. `export` cambia el export_id y la hora de envío.
fn workday(export: u32, exported_at: &str, shift: &str, cash: Value) -> Value {
    let total = PRICE * 2;
    json!({
        "schema_version": 1,
        "export_id": format!("exp-{shift}-{export}"),
        "exported_at": exported_at,
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": shift,
            "opened_at": "2026-12-09T09:00:00-05:00",
            "closed_at": "2026-12-09T09:01:00-05:00",
            "timezone": "America/Bogota",
            "start_location": null,
            "end_location": null,
            "breaks": []
        },
        "cash": cash,
        "customers_registered": [{
            "key": "local:store-1", "registered_at": "2026-12-09T09:00:00-05:00",
            "name": "Tienda La Esquina", "document_type": null, "document_number": null,
            "phone": null, "email": null, "address": "Calle 4", "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": "w1"
        }],
        "visits": [{
            "id": "visit-1", "sequence": 1, "planned_stop": null, "customer_key": "local:store-1",
            "customer_name": "Tienda La Esquina", "arrived_at": "2026-12-09T09:00:00-05:00",
            "departed_at": null, "checkin_method": "manual", "location": null,
            "outcome": "invoiced", "no_sale_reason": null, "notes": null
        }],
        "sales": [{
            "id": "sale-1", "invoice": "W1-1", "visit_id": "visit-1",
            "customer_key": "local:store-1", "created_at": "2026-12-09T09:00:00-05:00",
            "observations": null, "status": "completed", "subtotal": total, "discount": 0,
            "tax": 0, "total": total,
            "items": [{
                "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": 2,
                "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
            }],
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

fn cash(opening: i64, expected: i64, counted: i64, notes: Option<&str>) -> Value {
    json!({
        "opening_amount": opening, "closing_expected": expected,
        "closing_counted": counted, "notes": notes
    })
}

fn day(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, day).unwrap()
}

async fn rows(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM workday_cash")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_shortage_is_stored_and_shown_as_a_negative_difference(pool: PgPool) {
    seed(&pool).await;
    let file = workday(1, "2026-12-09T18:00:00-05:00", SHIFT, cash(100_000, 940_000, 460_000, Some("  faltó el cambio  ")));
    import_workday_sales(&pool, file).await.unwrap();

    let list = list_workday_cash(&pool, day(9), day(9)).await.unwrap();
    assert_eq!(list.len(), 1);
    let row = &list[0];
    assert_eq!(row.worker_id, "w1");
    assert_eq!(row.worker_name, "Andrés Rojas");
    assert_eq!(row.workday, day(9));
    assert_eq!(
        (row.opening_amount, row.closing_expected, row.closing_counted),
        (100_000, 940_000, 460_000)
    );
    assert_eq!(row.difference, -480_000, "faltante = contado − esperado");
    assert_eq!(row.notes.as_deref(), Some("faltó el cambio"));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_surplus_is_positive_and_an_exact_count_is_zero(pool: PgPool) {
    seed(&pool).await;
    import_workday_sales(&pool, workday(1, "2026-12-09T18:00:00-05:00", "shift-a", cash(0, 1_000, 1_500, None)))
        .await
        .unwrap();
    import_workday_sales(&pool, workday(1, "2026-12-09T18:05:00-05:00", "shift-b", cash(0, 2_000, 2_000, None)))
        .await
        .unwrap();
    let list = list_workday_cash(&pool, day(9), day(9)).await.unwrap();
    let by_shift = |shift: &str| list.iter().find(|r| r.shift_id == shift).unwrap().difference;
    assert_eq!(by_shift("shift-a"), 500);
    assert_eq!(by_shift("shift-b"), 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn importing_the_same_workday_again_does_not_duplicate_the_cash(pool: PgPool) {
    seed(&pool).await;
    let file = workday(1, "2026-12-09T18:00:00-05:00", SHIFT, cash(100, 900, 800, None));
    import_workday_sales(&pool, file.clone()).await.unwrap();
    let again = import_workday_sales(&pool, file).await.unwrap();
    assert!(again.replayed);
    assert_eq!(rows(&pool).await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_workday_without_cash_has_no_row_and_still_imports(pool: PgPool) {
    seed(&pool).await;
    let report = import_workday_sales(&pool, workday(1, "2026-12-09T18:00:00-05:00", SHIFT, Value::Null))
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1);
    assert_eq!(rows(&pool).await, 0);
    assert!(list_workday_cash(&pool, day(1), day(31)).await.unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn the_most_recent_export_of_a_shift_wins_and_an_older_one_never_overwrites(pool: PgPool) {
    seed(&pool).await;
    // Primero llega el envío de las 20:00 y después uno viejo de las 18:00 (lote retrasado).
    import_workday_sales(&pool, workday(2, "2026-12-09T20:00:00-05:00", SHIFT, cash(0, 1_000, 900, Some("final"))))
        .await
        .unwrap();
    import_workday_sales(&pool, workday(1, "2026-12-09T18:00:00-05:00", SHIFT, cash(0, 1_000, 100, Some("viejo"))))
        .await
        .unwrap();
    let list = list_workday_cash(&pool, day(9), day(9)).await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].closing_counted, 900);
    assert_eq!(list[0].notes.as_deref(), Some("final"));

    // Uno más nuevo SÍ corrige el valor.
    import_workday_sales(&pool, workday(3, "2026-12-09T21:00:00-05:00", SHIFT, cash(0, 1_000, 1_000, None)))
        .await
        .unwrap();
    let list = list_workday_cash(&pool, day(9), day(9)).await.unwrap();
    assert_eq!((list.len(), list[0].closing_counted, list[0].difference), (1, 1_000, 0));
}

#[sqlx::test(migrations = "./migrations")]
async fn the_range_filters_by_day_and_rejects_nonsense(pool: PgPool) {
    seed(&pool).await;
    import_workday_sales(&pool, workday(1, "2026-12-09T18:00:00-05:00", SHIFT, cash(0, 10, 10, None)))
        .await
        .unwrap();
    assert_eq!(list_workday_cash(&pool, day(9), day(9)).await.unwrap().len(), 1);
    assert!(list_workday_cash(&pool, day(10), day(20)).await.unwrap().is_empty());
    assert!(list_workday_cash(&pool, day(9), day(8)).await.is_err());
    // 400 días exactos todavía se admiten; 401 no.
    let limit = day(9) + chrono::Duration::days(400);
    assert!(list_workday_cash(&pool, day(9), limit).await.is_ok());
    assert!(list_workday_cash(&pool, day(9), limit.succ_opt().unwrap()).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn negative_amounts_are_rejected_before_anything_is_saved(pool: PgPool) {
    seed(&pool).await;
    let bad = workday(1, "2026-12-09T18:00:00-05:00", SHIFT, cash(0, 100, -1, None));
    assert!(import_workday_sales(&pool, bad).await.is_err());
    assert_eq!(rows(&pool).await, 0);
}

/// Jornadas recibidas ANTES de la migración: se rellenan con la última de cada turno y un
/// dato dañado se omite sin romper nada. Se vuelve a ejecutar el archivo de la migración.
#[sqlx::test(migrations = "./migrations")]
async fn old_workdays_are_backfilled_and_a_broken_one_is_skipped(pool: PgPool) {
    async fn legacy(pool: &PgPool, export: &str, shift: &str, payload: Value) {
        sqlx::query(
            "INSERT INTO workday_sales_imports
                 (device_id, export_id, shift_id, worker_id, source_application, payload_sha256,
                  signature_status, payload)
             VALUES ('movil-old', $1, $2, 'w9', 'CashFlow-POS', $1, 'unsigned', $3)",
        )
        .bind(export)
        .bind(shift)
        .bind(payload)
        .execute(pool)
        .await
        .unwrap();
    }
    let good = |counted: i64, exported_at: &str| {
        json!({
            "exported_at": exported_at,
            "shift": { "opened_at": "2026-12-05T08:00:00-05:00" },
            "cash": { "opening_amount": 0, "closing_expected": 5000, "closing_counted": counted, "notes": "ok" }
        })
    };
    legacy(&pool, "e1", "turno-viejo", good(4000, "2026-12-05T17:00:00-05:00")).await;
    legacy(&pool, "e2", "turno-viejo", good(4800, "2026-12-05T18:00:00-05:00")).await; // la última manda
    legacy(&pool, "e3", "sin-caja", json!({ "shift": { "opened_at": "2026-12-05T08:00:00-05:00" }, "cash": null })).await;
    legacy(
        &pool,
        "e4",
        "turno-roto",
        json!({
            "shift": { "opened_at": "no-es-fecha" },
            "cash": { "opening_amount": 0, "closing_expected": 1, "closing_counted": 1 }
        }),
    )
    .await;

    pool.execute(include_str!("../migrations/084_caja_por_jornada.sql"))
        .await
        .expect("la migración se puede volver a ejecutar sin errores");

    let list = list_workday_cash(&pool, day(5), day(5)).await.unwrap();
    assert_eq!(list.len(), 1, "solo el turno bueno; sin caja y roto se omiten");
    assert_eq!(list[0].shift_id, "turno-viejo");
    assert_eq!(list[0].closing_counted, 4800);
    assert_eq!(list[0].difference, -200);

    pool.execute(include_str!("../migrations/084_caja_por_jornada.sql"))
        .await
        .unwrap();
    assert_eq!(rows(&pool).await, 1, "volver a correrla no duplica");
}
