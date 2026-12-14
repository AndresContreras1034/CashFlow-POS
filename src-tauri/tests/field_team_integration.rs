//! Equipo de ruta: trabajadores, tiendas, ausencias y jornadas recibidas.

use chrono::NaiveDate;
use pos_lib::modules::field_team::service::{self, SaveFieldWorkerDto};
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::Value;
use sqlx::PgPool;

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

fn phone_workday() -> Value {
    let path = format!(
        "{}/tests/data/jornada-laura.json",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn worker(id: &str, name: &str) -> SaveFieldWorkerDto {
    SaveFieldWorkerDto {
        id: id.into(),
        name: name.into(),
        role: "Vendedor de ruta".into(),
        is_active: true,
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn importing_registers_the_worker_and_keeps_the_workday(pool: PgPool) {
    let file = phone_workday();
    let date = day(&file["shift"]["opened_at"].as_str().unwrap()[..10]);
    // Sin productos las ventas quedan pendientes de reintento.
    import_workday_sales(&pool, file.clone()).await.unwrap();

    let workers = service::list_workers(&pool).await.unwrap();
    assert_eq!(workers.len(), 1);
    assert_eq!(workers[0].id, file["worker"]["id"].as_str().unwrap());
    assert_eq!(workers[0].name, file["worker"]["name"].as_str().unwrap());

    let board = service::workday_board(&pool, date, date).await.unwrap();
    assert_eq!(board.workdays.len(), 1);
    assert_eq!(board.workdays[0].payload["shift"], file["shift"]);
    assert!(!board.workdays[0].complete);

    let other = service::workday_board(&pool, day("2000-01-01"), day("2000-01-02"))
        .await
        .unwrap();
    assert!(other.workdays.is_empty());
}

/// El panel trae resúmenes: lo que la pantalla suma tiene que ser idéntico al
/// de la jornada completa.
#[sqlx::test(migrations = "./migrations")]
async fn the_board_summary_keeps_what_the_screen_adds_up(pool: PgPool) {
    let file = phone_workday();
    import_workday_sales(&pool, file.clone()).await.unwrap();
    let date = day(&file["shift"]["opened_at"].as_str().unwrap()[..10]);

    let full = service::workday_board(&pool, date, date).await.unwrap();
    let summary = service::workday_board_summary(&pool, date, date)
        .await
        .unwrap();
    let (full, summary) = (&full.workdays[0].payload, &summary.workdays[0].payload);

    let pick = |payload: &Value, list: &str, keys: &[&str]| -> Vec<Vec<Value>> {
        payload[list]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| keys.iter().map(|key| item[*key].clone()).collect())
            .collect()
    };
    for (list, keys) in [
        (
            "sales",
            &["id", "visit_id", "customer_key", "status", "total"][..],
        ),
        (
            "visits",
            &[
                "id",
                "customer_name",
                "arrived_at",
                "departed_at",
                "outcome",
                "no_sale_reason",
            ][..],
        ),
        ("customers_registered", &["key"][..]),
    ] {
        assert!(!pick(full, list, keys).is_empty(), "{list}");
        assert_eq!(pick(summary, list, keys), pick(full, list, keys), "{list}");
    }
    for key in ["export_id", "worker", "shift", "source"] {
        assert_eq!(summary[key], full[key], "{key}");
    }
    assert!(!full["sales"][0]["items"].as_array().unwrap().is_empty());
    assert_eq!(summary["sales"][0]["items"], serde_json::json!([]));
    assert_eq!(summary["sales"][0]["payments"], serde_json::json!([]));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_renamed_worker_keeps_the_name_after_importing(pool: PgPool) {
    let file = phone_workday();
    let id = file["worker"]["id"].as_str().unwrap();
    service::save_worker(&pool, worker(id, "Nombre en el PC"))
        .await
        .unwrap();
    import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!(
        service::list_workers(&pool).await.unwrap()[0].name,
        "Nombre en el PC"
    );
    assert!(service::save_worker(&pool, worker(" ", "x")).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn stores_are_customers_assigned_to_one_worker(pool: PgPool) {
    let customer: i32 =
        sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Tienda') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
    for id in ["w1", "w2"] {
        service::save_worker(&pool, worker(id, id)).await.unwrap();
    }
    let owner = |pool: PgPool| async move {
        service::list_route_stores(&pool).await.unwrap()[0]
            .worker_id
            .clone()
    };

    service::assign_store(&pool, customer, Some("w1".into()))
        .await
        .unwrap();
    service::assign_store(&pool, customer, Some("w2".into()))
        .await
        .unwrap();
    assert_eq!(owner(pool.clone()).await.as_deref(), Some("w2"));
    assert!(service::assign_store(&pool, customer, Some("nadie".into()))
        .await
        .is_err());
    service::assign_store(&pool, customer, None).await.unwrap();
    assert_eq!(owner(pool.clone()).await, None);
}

#[sqlx::test(migrations = "./migrations")]
async fn absences_can_be_marked_and_removed(pool: PgPool) {
    service::save_worker(&pool, worker("w1", "Uno"))
        .await
        .unwrap();
    let date = day("2026-12-10");
    for absent in [true, true] {
        service::set_absence(&pool, "w1", date, absent)
            .await
            .unwrap();
    }
    let board = service::workday_board(&pool, date, date).await.unwrap();
    assert_eq!(board.absences.len(), 1);
    service::set_absence(&pool, "w1", date, false)
        .await
        .unwrap();
    let board = service::workday_board(&pool, date, date).await.unwrap();
    assert!(board.absences.is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn worker_sales_add_up_only_completed_imported_sales(pool: PgPool) {
    let category: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
    let product: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Dulce') RETURNING id",
    )
    .bind(category)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, '77', 1000, 100)",
    )
    .bind(product)
    .execute(&pool)
    .await
    .unwrap();
    let at = chrono::Utc::now().to_rfc3339();
    let opened = (chrono::Utc::now() - chrono::Duration::hours(2)).to_rfc3339();
    let sale = |id: &str| {
        serde_json::json!({
            "id": id, "invoice": id, "status": "completed", "created_at": at,
            "visit_id": null, "customer_key": null, "observations": null,
            "subtotal": 2000, "discount": 0, "tax": 0, "total": 2000,
            "items": [{"barcode": "77", "name": "Dulce", "quantity": 2, "unit_price": 1000,
                       "discount": 0, "tax": 0, "subtotal": 2000}],
            "payments": [{"method": "cash", "amount": 2000}]
        })
    };
    let file = serde_json::json!({
        "schema_version": 1, "export_id": "exp-1", "exported_at": at,
        "source": {"application": "CashFlow-POS", "device_id": "movil"},
        "worker": {"id": "w9", "name": "Nueve"},
        "route": null,
        "shift": {"id": "s1", "opened_at": opened, "closed_at": at, "timezone": "America/Bogota",
                  "start_location": null, "end_location": null, "breaks": []},
        "cash": null, "customers_registered": [], "visits": [],
        "sales": [sale("a"), sale("b")]
    });
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.imported.len(), 2, "{:?}", report.rejected);

    let rows = service::worker_sales(&pool, 12).await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (
            rows[0].worker_id.as_str(),
            rows[0].sales_count,
            rows[0].total
        ),
        ("w9", 2, 4000)
    );

    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), void_reason = 'x', voided_by = 'x' WHERE id = $1")
        .bind(report.imported[0].sale_id)
        .execute(&pool)
        .await
        .unwrap();
    let rows = service::worker_sales(&pool, 12).await.unwrap();
    assert_eq!((rows[0].sales_count, rows[0].total), (1, 2000));
}

/// Jornadas de antes de la migración 046: sin `payload` y con el ID por nombre.
#[sqlx::test(migrations = "./migrations")]
async fn reimporting_an_old_workday_restores_its_payload_and_worker_name(pool: PgPool) {
    let at = chrono::Utc::now().to_rfc3339();
    let opened = (chrono::Utc::now() - chrono::Duration::hours(2)).to_rfc3339();
    let file = |export: &str| {
        serde_json::json!({
            "schema_version": 1, "export_id": export, "exported_at": at,
            "source": {"application": "CashFlow-POS", "device_id": "movil"},
            "worker": {"id": "w9", "name": "Nueve"},
            "route": null,
            "shift": {"id": export, "opened_at": opened, "closed_at": at,
                      "timezone": "America/Bogota", "start_location": null,
                      "end_location": null, "breaks": []},
            "cash": null, "customers_registered": [], "visits": [], "sales": []
        })
    };
    let name = || async {
        sqlx::query_scalar::<_, String>("SELECT name FROM field_workers WHERE id = 'w9'")
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    import_workday_sales(&pool, file("viejo")).await.unwrap();
    for sql in [
        "UPDATE workday_sales_imports SET payload = NULL",
        "UPDATE field_workers SET name = id",
    ] {
        sqlx::query(sql).execute(&pool).await.unwrap();
    }

    let report = import_workday_sales(&pool, file("viejo")).await.unwrap();
    assert!(report.replayed);
    let stored: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM workday_sales_imports WHERE payload IS NOT NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stored, 1);
    assert_eq!(name().await, "Nueve");

    sqlx::query("UPDATE field_workers SET name = 'Puesto en el PC'")
        .execute(&pool)
        .await
        .unwrap();
    import_workday_sales(&pool, file("nuevo")).await.unwrap();
    assert_eq!(name().await, "Puesto en el PC");
}

#[sqlx::test(migrations = "./migrations")]
async fn workers_and_assignments_are_audited(pool: PgPool) {
    let customer: i32 =
        sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Tienda') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
    for name in ["Ana", "Ana", "Ana María"] {
        service::save_worker(&pool, worker("w1", name))
            .await
            .unwrap();
    }
    for target in [Some("w1"), Some("w1"), None, None] {
        service::assign_store(&pool, customer, target.map(String::from))
            .await
            .unwrap();
    }
    assert!(service::assign_store(&pool, customer, Some("nadie".into()))
        .await
        .is_err());

    let actions: Vec<String> = sqlx::query_scalar(
        "SELECT action FROM audit_events
         WHERE entity_type IN ('field_worker', 'route_store') ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        actions,
        [
            "field_worker.create",
            "field_worker.update",
            "route_store.assign",
            "route_store.unassign",
        ]
    );
}
