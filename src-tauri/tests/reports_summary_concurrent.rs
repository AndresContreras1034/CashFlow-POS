//! Varios reportes largos a la vez, con el resumen diario sin construir: no deben chocar.

use pos_lib::modules::reports::{dto::ReportFilter, service};
use serde_json::json;
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn long_reports_opened_at_once_do_not_collide(pool: PgPool) {
    sqlx::query(
        "INSERT INTO sales (subtotal, total, created_at)
         SELECT 1000, 1000, NOW() - (n || ' days')::INTERVAL FROM generate_series(1, 200) n",
    )
    .execute(&pool)
    .await
    .unwrap();
    let today = chrono::Local::now().date_naive();
    let filter = || -> ReportFilter {
        serde_json::from_value(json!({ "date_from": today - chrono::Duration::days(99), "date_to": today, "compare_previous": true })).unwrap()
    };
    let (a, b, c) = tokio::join!(
        service::get_dashboard_kpis(&pool, filter()),
        service::get_dashboard_kpis(&pool, filter()),
        service::get_top_products(&pool, filter()),
    );
    a.unwrap();
    b.unwrap();
    c.unwrap();
}
