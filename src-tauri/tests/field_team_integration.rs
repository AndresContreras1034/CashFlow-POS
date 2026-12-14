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
    let path = format!("{}/tests/data/jornada-laura.json", env!("CARGO_MANIFEST_DIR"));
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

    service::assign_store(&pool, customer, Some("w1".into())).await.unwrap();
    service::assign_store(&pool, customer, Some("w2".into())).await.unwrap();
    assert_eq!(owner(pool.clone()).await.as_deref(), Some("w2"));
    assert!(service::assign_store(&pool, customer, Some("nadie".into()))
        .await
        .is_err());
    service::assign_store(&pool, customer, None).await.unwrap();
    assert_eq!(owner(pool.clone()).await, None);
}

#[sqlx::test(migrations = "./migrations")]
async fn absences_can_be_marked_and_removed(pool: PgPool) {
    service::save_worker(&pool, worker("w1", "Uno")).await.unwrap();
    let date = day("2026-12-10");
    for absent in [true, true] {
        service::set_absence(&pool, "w1", date, absent).await.unwrap();
    }
    let board = service::workday_board(&pool, date, date).await.unwrap();
    assert_eq!(board.absences.len(), 1);
    service::set_absence(&pool, "w1", date, false).await.unwrap();
    let board = service::workday_board(&pool, date, date).await.unwrap();
    assert!(board.absences.is_empty());
}
