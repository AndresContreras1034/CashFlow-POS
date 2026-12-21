//! Un celular nuevo aparece como trabajador y el viejo se elimina sin perder sus tiendas.

use pos_lib::modules::field_team::service::{delete_worker, list_workers, register_phone};
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn register_phone_and_replace_old_worker(pool: PgPool) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('w1', 'Andres Contreras')")
        .execute(&pool)
        .await
        .unwrap();
    let customer: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Tienda 1') RETURNING id")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, 'w1')")
        .bind(customer)
        .execute(&pool)
        .await
        .unwrap();

    assert!(register_phone(&pool, "V001", "Andres").await.unwrap());
    assert!(!register_phone(&pool, "v001", "Otro").await.unwrap());

    // Con tiendas hay que decir a quién pasan.
    assert!(delete_worker(&pool, "w1", None).await.is_err());
    let removal = delete_worker(&pool, "w1", Some("V001")).await.unwrap();
    assert!(removal.deleted);
    assert_eq!(removal.moved_stores, 1);

    let ids: Vec<String> = list_workers(&pool).await.unwrap().into_iter().map(|w| w.id).collect();
    assert_eq!(ids, vec!["V001".to_string()]);
    let owner: String = sqlx::query_scalar("SELECT worker_id FROM route_assignments WHERE customer_id = $1")
        .bind(customer)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(owner, "V001");
}
