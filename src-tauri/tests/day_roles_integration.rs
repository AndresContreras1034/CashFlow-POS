//! ROL-01/02 (PC): rol por día de la semana y su publicación (`rolePerDay` / `dayRoles`).

use chrono::NaiveDate;
use pos_lib::modules::agenda::{day_roles, publish, service};
use pos_lib::modules::deliveries::service as deliveries;
use pos_lib::modules::field_team::service::{self as field, SaveFieldWorkerDto};
use serde_json::{json, Value};
use sqlx::PgPool;

async fn worker(pool: &PgPool, id: &str) {
    field::save_worker(pool, SaveFieldWorkerDto { id: id.into(), name: format!("Trabajador {id}"), role: "Vendedor de ruta".into(), is_active: true })
        .await
        .unwrap();
}

async fn link(pool: &PgPool, worker_id: &str) -> i32 {
    let driver = deliveries::save_driver(
        pool,
        deliveries::SaveDriverDto { id: None, name: format!("Entregador {worker_id}"), phone: None, vehicle: None, notes: None, is_active: true },
    )
    .await
    .unwrap();
    service::link_driver(pool, driver.id, Some(worker_id.into())).await.unwrap();
    driver.id
}

async fn set(pool: &PgPool, worker_id: &str, day: i16, role: Option<&str>) -> Result<day_roles::DayRoleSaved, String> {
    day_roles::set_day_role(pool, worker_id, day, role, |_| 0).await.map_err(|e| e.to_string())
}

fn now() -> chrono::NaiveDateTime {
    "2026-12-22".parse::<NaiveDate>().unwrap().and_hms_opt(8, 0, 0).unwrap()
}

async fn doc(pool: &PgPool, opts: &publish::PublishOpts, id: &str) -> (Vec<u8>, String, Value) {
    let outs = publish::outputs_full(pool, now(), false, opts).await.unwrap();
    let out = outs.into_iter().find(|o| o.target == format!("agenda:{id}")).unwrap();
    let value = serde_json::from_slice(&out.bytes).unwrap();
    (out.bytes, out.hash, value)
}

#[sqlx::test(migrations = "./migrations")]
async fn roles_are_validated_idempotent_and_audited(pool: PgPool) {
    worker(&pool, "ana").await;
    // Sin vínculo: vendedor sí; entregador o ambos no.
    assert_eq!(set(&pool, "ana", 1, Some("seller")).await.unwrap().role, Some("seller"));
    assert!(set(&pool, "ana", 2, Some("deliverer")).await.unwrap_err().contains("Vincúlalo primero"));
    assert!(set(&pool, "ana", 2, Some("both")).await.unwrap_err().contains("Vincúlalo primero"));
    assert!(set(&pool, "ana", 0, Some("seller")).await.is_err());
    assert!(set(&pool, "ana", 8, Some("seller")).await.is_err());
    assert!(set(&pool, "ana", 1, Some("jefe")).await.unwrap_err().contains("vendedor, entregador o ambos"));
    assert!(set(&pool, "nadie", 1, Some("seller")).await.unwrap_err().contains("no existe"));

    link(&pool, "ana").await;
    set(&pool, "ana", 2, Some("deliverer")).await.unwrap();
    set(&pool, "ana", 2, Some("deliverer")).await.unwrap(); // idempotente
    set(&pool, "ana", 3, Some("both")).await.unwrap();
    let rows = day_roles::list(&pool, "ana").await.unwrap();
    assert_eq!(rows.iter().map(|(d, r)| (*d, *r)).collect::<Vec<_>>(), [(1, "seller"), (2, "deliverer"), (3, "both")]);
    // La vista de la agenda lo trae.
    let view = service::get_agenda(&pool, Some("ana".into()), None, "2026-12-21".parse().unwrap()).await.unwrap();
    assert_eq!(view.day_roles.len(), 3);
    // «Como siempre» borra la fila.
    set(&pool, "ana", 3, None).await.unwrap();
    assert_eq!(day_roles::list(&pool, "ana").await.unwrap().len(), 2);
    let audited: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'agenda.day_role'").fetch_one(&pool).await.unwrap();
    assert_eq!(audited, 5, "un evento por cambio guardado");
}

#[sqlx::test(migrations = "./migrations")]
async fn a_seller_day_with_scheduled_deliveries_warns_but_saves(pool: PgPool) {
    worker(&pool, "ana").await;
    link(&pool, "ana").await;
    let saved = day_roles::set_day_role(&pool, "ana", 2, Some("seller"), |_| 3).await.unwrap();
    assert_eq!(saved.role, Some("seller"));
    assert!(saved.warning.unwrap().contains("3 entrega(s)"));
    assert!(day_roles::set_day_role(&pool, "ana", 4, Some("seller"), |_| 0).await.unwrap().warning.is_none());
}

#[sqlx::test(migrations = "./migrations")]
async fn unlinking_the_driver_clears_delivery_days_but_keeps_seller_days(pool: PgPool) {
    worker(&pool, "ana").await;
    let driver = link(&pool, "ana").await;
    set(&pool, "ana", 1, Some("seller")).await.unwrap();
    set(&pool, "ana", 2, Some("deliverer")).await.unwrap();
    set(&pool, "ana", 3, Some("both")).await.unwrap();
    service::link_driver(&pool, driver, None).await.unwrap();
    let rows = day_roles::list(&pool, "ana").await.unwrap();
    assert_eq!(rows.iter().map(|(d, r)| (*d, *r)).collect::<Vec<_>>(), [(1, "seller")]);
}

#[sqlx::test(migrations = "./migrations")]
async fn deleting_the_worker_cascades(pool: PgPool) {
    worker(&pool, "ana").await;
    set(&pool, "ana", 1, Some("seller")).await.unwrap();
    sqlx::query("DELETE FROM field_workers WHERE id = 'ana'").execute(&pool).await.unwrap();
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM worker_day_roles").fetch_one(&pool).await.unwrap();
    assert_eq!(left, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn publication_is_unchanged_when_off_and_exact_when_on(pool: PgPool) {
    worker(&pool, "ana").await;
    link(&pool, "ana").await;
    let off = publish::PublishOpts { delivery_detail: false, role_per_day: false };
    let on = publish::PublishOpts { delivery_detail: false, role_per_day: true };
    let (without_rows, hash_without, _) = doc(&pool, &off, "ana").await;
    set(&pool, "ana", 1, Some("deliverer")).await.unwrap();
    set(&pool, "ana", 6, Some("seller")).await.unwrap();

    // Apagado: con filas guardadas el archivo es idéntico byte a byte al de antes.
    let (_, hash_off, value) = doc(&pool, &off, "ana").await;
    assert_eq!(hash_off, hash_without, "misma huella (updatedAt no cuenta)");
    assert!(value.get("dayRoles").is_none());
    assert!(value["capabilities"].get("rolePerDay").is_none());
    assert_eq!(value["role"], "deliverer", "como siempre: está vinculado");

    // Encendido: dayRoles exacto, capacidad declarada y `role` base «seller» (hay un día de vendedor).
    let (_, hash_a, value) = doc(&pool, &on, "ana").await;
    assert_eq!(value["dayRoles"], json!({ "1": "deliverer", "6": "seller" }));
    assert_eq!(value["capabilities"]["rolePerDay"], 1);
    assert_eq!(value["role"], "seller");
    let (_, hash_b, _) = doc(&pool, &on, "ana").await;
    assert_eq!(hash_a, hash_b, "huella estable");
    // Lo que publica `outputs` por defecto es el archivo con el rol por día y el detalle de entrega encendidos.
    let current = publish::PublishOpts { delivery_detail: true, role_per_day: true };
    let hash_current = doc(&pool, &current, "ana").await.1;
    assert_eq!(publish::outputs(&pool, now()).await.unwrap().iter().find(|o| o.target == "agenda:ana").unwrap().hash, hash_current);
    set(&pool, "ana", 6, Some("both")).await.unwrap();
    assert_ne!(hash_a, doc(&pool, &on, "ana").await.1, "dayRoles entra en la huella");

    // Encendido pero sin filas: idéntico salvo la capacidad.
    set(&pool, "ana", 1, None).await.unwrap();
    set(&pool, "ana", 6, None).await.unwrap();
    let (_, _, bare) = doc(&pool, &on, "ana").await;
    assert!(bare.get("dayRoles").is_none());
    assert_eq!(bare["role"], "deliverer");
    let mut stripped = bare.clone();
    stripped["capabilities"].as_object_mut().unwrap().remove("rolePerDay");
    stripped.as_object_mut().unwrap().remove("updatedAt");
    let mut original: Value = serde_json::from_slice(&without_rows).unwrap();
    original.as_object_mut().unwrap().remove("updatedAt");
    assert_eq!(stripped, original);
}

#[sqlx::test(migrations = "./migrations")]
async fn every_day_a_deliverer_publishes_deliverer_as_the_base_role(pool: PgPool) {
    worker(&pool, "ana").await;
    link(&pool, "ana").await;
    for day in 1..=7 {
        set(&pool, "ana", day, Some("deliverer")).await.unwrap();
    }
    let on = publish::PublishOpts { delivery_detail: false, role_per_day: true };
    let (_, _, value) = doc(&pool, &on, "ana").await;
    assert_eq!(value["role"], "deliverer");
    assert_eq!(value["dayRoles"].as_object().unwrap().len(), 7);
}
