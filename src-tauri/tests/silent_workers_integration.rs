//! ADM-22: celular sin señal desde hace N horas.

use pos_lib::modules::field_team::silent::list_silent;
use sqlx::PgPool;

async fn worker(pool: &PgPool, id: &str, name: &str, stores: i32) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ($1, $2)").bind(id).bind(name).execute(pool).await.unwrap();
    for n in 0..stores {
        let customer: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ($1) RETURNING id").bind(format!("{name}-{n}")).fetch_one(pool).await.unwrap();
        sqlx::query("INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, $2)").bind(customer).bind(id).execute(pool).await.unwrap();
    }
}

async fn signal(pool: &PgPool, worker: &str, hours_ago: i32) {
    sqlx::query(
        "INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256, created_at)
         VALUES ('dev-' || $1, 'exp-' || $1 || '-' || $2, 's-' || $1 || '-' || $2, $1, 'app', 'x', NOW() - make_interval(hours => $2))",
    )
    .bind(worker)
    .bind(hours_ago)
    .execute(pool)
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn only_route_workers_without_recent_signal_are_listed_oldest_first(pool: PgPool) {
    worker(&pool, "ana", "Ana", 2).await;
    worker(&pool, "beto", "Beto", 1).await;
    worker(&pool, "caro", "Caro", 1).await;
    worker(&pool, "dani", "Dani", 1).await;
    worker(&pool, "sin-ruta", "Sin ruta", 0).await;
    worker(&pool, "enfermo", "Enfermo", 1).await;
    sqlx::query("UPDATE field_workers SET is_active = FALSE WHERE id = 'dani'").execute(&pool).await.unwrap();

    signal(&pool, "ana", 100).await; // hace 100 h: avisa
    signal(&pool, "ana", 90).await; // la señal vale por la MÁS reciente (90 h)
    signal(&pool, "beto", 5).await; // reciente: no avisa
    // Caro nunca mandó nada: avisa primero. «Sin ruta» no tiene tiendas, Dani está inactivo.
    signal(&pool, "enfermo", 200).await;
    sqlx::query("INSERT INTO field_absences (worker_id, day) VALUES ('enfermo', (NOW() AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1))::DATE)")
        .execute(&pool)
        .await
        .unwrap();

    let silent = list_silent(&pool, 48).await.unwrap();
    assert_eq!(silent.iter().map(|w| w.worker_id.as_str()).collect::<Vec<_>>(), vec!["caro", "ana"]);
    assert_eq!(silent[0].last_signal_at, None);
    assert_eq!(silent[0].hours_silent, None);
    assert_eq!((silent[1].stores, silent[1].hours_silent), (2, Some(90)));

    // Un resultado de entrega también cuenta como señal.
    // (umbral más largo: a las 100 h ya no avisa nadie con señal de hace 90 h)
    assert_eq!(list_silent(&pool, 95).await.unwrap().iter().map(|w| w.worker_id.as_str()).collect::<Vec<_>>(), vec!["caro"]);
    // El rango se limita: 0 horas se trata como 1.
    assert!(list_silent(&pool, 0).await.unwrap().iter().any(|w| w.worker_id == "beto"));
}
