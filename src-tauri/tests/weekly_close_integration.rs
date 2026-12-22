//! Cierre semanal: el panel de jornadas es la única fuente de la pantalla
//! (solo lectura). Estas pruebas fijan lo que ese panel entrega para una
//! semana lunes–domingo: lo recibido suma lo mismo que las ventas guardadas,
//! las ausencias y las jornadas pendientes se distinguen, y un cierre repetido
//! no se cuenta dos veces.

use chrono::NaiveDate;
use pos_lib::modules::field_team::service::{self, SaveFieldWorkerDto};
use pos_lib::modules::sales::workday_import::{import_workday_sales, list_pending_sales};
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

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
         VALUES ($1, '{}'::jsonb, $2, $3, 100)",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 1900 WHERE id = 1")
        .execute(pool)
        .await
        .unwrap();
}

/// Jornada de un vendedor en una fecha con una venta de `quantity` unidades.
/// Con otro código de barras la venta queda rechazada y por reintentar.
fn workday(worker: &str, date: &str, quantity: i64, barcode: &str) -> Value {
    let stamp = date.replace('-', "");
    let total = PRICE * quantity;
    let store = format!("local:store-{worker}");
    json!({
        "schema_version": 1,
        "export_id": format!("exp-shift-{worker}-{stamp}"),
        "exported_at": format!("{date}T18:00:00-05:00"),
        "source": { "application": "CashFlow-POS", "device_id": format!("movil-{worker}") },
        "worker": { "id": worker, "name": format!("Vendedor {worker}") },
        "route": null,
        "shift": {
            "id": format!("shift-{worker}-{stamp}"),
            "opened_at": format!("{date}T08:00:00-05:00"),
            "closed_at": format!("{date}T17:00:00-05:00"),
            "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [{
            "key": store, "registered_at": format!("{date}T08:00:00-05:00"),
            "name": format!("Tienda de {worker}"), "document_type": null, "document_number": null,
            "phone": null, "email": null, "address": "Calle 4", "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": worker
        }],
        "visits": [{
            "id": format!("visit-{worker}-{stamp}"), "sequence": 1, "planned_stop": null,
            "customer_key": store, "customer_name": format!("Tienda de {worker}"),
            "arrived_at": format!("{date}T09:00:00-05:00"), "departed_at": null,
            "checkin_method": "manual", "location": null, "outcome": "invoiced",
            "no_sale_reason": null, "notes": null
        }],
        "sales": [{
            "id": format!("sale-{worker}-{stamp}"), "invoice": format!("{worker}-{stamp}"),
            "visit_id": format!("visit-{worker}-{stamp}"), "customer_key": store,
            "created_at": format!("{date}T09:30:00-05:00"), "observations": null,
            "status": "completed", "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [{
                "barcode": barcode, "name": "Gomitas Trululu 80 g", "quantity": quantity,
                "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
            }],
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

fn completed_total(payload: &Value) -> i64 {
    payload["sales"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|sale| sale["status"] == "completed")
        .map(|sale| sale["total"].as_i64().unwrap())
        .sum()
}

async fn import_week(pool: &PgPool) {
    for file in [
        // Domingo de la semana anterior: no debe entrar en la semana pedida.
        workday("w1", "2026-12-06", 9, BARCODE),
        workday("w1", "2026-12-07", 1, BARCODE),
        workday("w1", "2026-12-08", 2, BARCODE),
        workday("w1", "2026-12-09", 3, BARCODE),
        workday("w2", "2026-12-07", 4, BARCODE),
        // Producto desconocido: la jornada llega pero queda por resolver.
        workday("w2", "2026-12-09", 5, "0000000000000"),
        // Lunes de la semana siguiente.
        workday("w1", "2026-12-14", 7, BARCODE),
    ] {
        import_workday_sales(pool, file).await.unwrap();
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn a_full_week_adds_up_to_what_was_imported(pool: PgPool) {
    seed(&pool).await;
    import_week(&pool).await;
    // Un cierre repetido (mismo archivo) no se cuenta dos veces.
    import_workday_sales(&pool, workday("w1", "2026-12-08", 2, BARCODE))
        .await
        .unwrap();

    let board = service::workday_board_summary(&pool, day("2026-12-07"), day("2026-12-13"))
        .await
        .unwrap();
    assert_eq!(board.workdays.len(), 5, "w1 lun-mar-mié y w2 lun-mié");

    let week_total: i64 = board
        .workdays
        .iter()
        .filter(|item| item.complete)
        .map(|item| completed_total(&item.payload))
        .sum();
    assert_eq!(week_total, PRICE * (1 + 2 + 3 + 4));

    let stored: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(s.total), 0)::BIGINT FROM sales s
         JOIN imported_workday_sales i ON i.sale_id = s.id
         WHERE s.created_at >= '2026-12-07T05:00:00Z' AND s.created_at < '2026-12-14T05:00:00Z'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(week_total, stored, "lo que suma la pantalla es lo guardado");
}

#[sqlx::test(migrations = "./migrations")]
async fn days_without_a_workday_and_neighbour_weeks_stay_out(pool: PgPool) {
    seed(&pool).await;
    import_week(&pool).await;
    let board = service::workday_board_summary(&pool, day("2026-12-07"), day("2026-12-13"))
        .await
        .unwrap();
    let dates: Vec<&str> = board
        .workdays
        .iter()
        .map(|item| &item.payload["shift"]["opened_at"].as_str().unwrap()[..10])
        .collect();
    assert!(!dates.contains(&"2026-12-06"), "el domingo anterior es otra semana");
    assert!(!dates.contains(&"2026-12-14"), "el lunes siguiente es otra semana");
    for empty in ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"] {
        assert!(!dates.contains(&empty), "{empty} no tiene jornada");
    }
    // Una semana sin nada: tablero vacío, no error.
    let none = service::workday_board_summary(&pool, day("2026-10-05"), day("2026-10-11"))
        .await
        .unwrap();
    assert!(none.workdays.is_empty() && none.absences.is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn absences_are_scoped_to_the_week_and_pending_workdays_are_flagged(pool: PgPool) {
    seed(&pool).await;
    import_week(&pool).await;
    for (worker, date) in [("w2", "2026-12-08"), ("w2", "2026-12-14"), ("w1", "2026-12-06")] {
        service::set_absence(&pool, worker, day(date), true)
            .await
            .unwrap();
    }
    let board = service::workday_board_summary(&pool, day("2026-12-07"), day("2026-12-13"))
        .await
        .unwrap();
    let absences: Vec<(String, String)> = board
        .absences
        .iter()
        .map(|item| (item.worker_id.clone(), item.day.to_string()))
        .collect();
    assert_eq!(absences, vec![("w2".into(), "2026-12-08".into())]);

    let pending: Vec<&Value> = board
        .workdays
        .iter()
        .filter(|item| !item.complete)
        .map(|item| &item.payload)
        .collect();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0]["worker"]["id"], "w2");
    assert_eq!(pending[0]["shift"]["opened_at"], "2026-12-09T08:00:00-05:00");
    // Y sigue apareciendo entre las ventas por resolver.
    let sales = list_pending_sales(&pool).await.unwrap();
    assert_eq!(sales.len(), 1);
    assert!(sales[0].retryable);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_closing_sent_twice_with_another_shift_id_is_counted_once(pool: PgPool) {
    seed(&pool).await;
    let first = workday("w1", "2026-12-08", 2, BARCODE);
    let mut again = first.clone();
    again["export_id"] = json!("exp-shift-w1-20261208-b");
    again["shift"]["id"] = json!("shift-w1-20261208-b");
    // Un cierre nuevo del mismo día trae otros identificadores de venta.
    again["sales"][0]["id"] = json!("sale-w1-b-20261208");
    again["sales"][0]["invoice"] = json!("w1-b-20261208");
    import_workday_sales(&pool, first).await.unwrap();
    import_workday_sales(&pool, again).await.unwrap();

    let board = service::workday_board_summary(&pool, day("2026-12-07"), day("2026-12-13"))
        .await
        .unwrap();
    let total: i64 = board
        .workdays
        .iter()
        .map(|item| completed_total(&item.payload))
        .sum();
    assert_eq!(total, PRICE * 2, "la misma venta no suma dos veces");
    let stored: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_worker_added_later_does_not_change_the_week_totals(pool: PgPool) {
    seed(&pool).await;
    import_week(&pool).await;
    let before = service::workday_board_summary(&pool, day("2026-12-07"), day("2026-12-13"))
        .await
        .unwrap();
    service::save_worker(
        &pool,
        SaveFieldWorkerDto {
            id: "w3".into(),
            name: "Sin jornadas".into(),
            role: "Vendedor de ruta".into(),
            is_active: true,
        },
    )
    .await
    .unwrap();
    let after = service::workday_board_summary(&pool, day("2026-12-07"), day("2026-12-13"))
        .await
        .unwrap();
    assert_eq!(before.workdays.len(), after.workdays.len());
}
