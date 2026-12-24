//! R7: comparativo semanal; las ventas de cada semana deben ser las mismas de los KPIs.

use chrono::NaiveDate;
use pos_lib::modules::reports::dto::DateRange;
use pos_lib::modules::reports::repository::fetch_sales_kpis_direct;
use pos_lib::modules::reports::weekly::weekly_comparison;
use sqlx::PgPool;

const TZ: &str = "America/Bogota";

fn d(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

/// Venta completada `total` ese día, con `credit` sin cobrar.
async fn sale(pool: &PgPool, day: &str, total: i64, paid: i64) {
    let id: i32 = sqlx::query_scalar(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics)
         VALUES ($1, 0, 0, $1, 'completed', 't', ($2::DATE + TIME '12:00') AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1), TRUE) RETURNING id",
    )
    .bind(total)
    .bind(day)
    .fetch_one(pool)
    .await
    .unwrap();
    if paid > 0 {
        sqlx::query("INSERT INTO sale_payments (sale_id, method, amount) VALUES ($1, 'cash', $2)").bind(id).bind(paid).execute(pool).await.unwrap();
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn weeks_year_ago_and_partial_current_week(pool: PgPool) {
    // Hoy: miércoles 2026-12-23. Semana en curso: lunes 21. Semana anterior: lunes 14. Hace un año: 2025-12-22 (lunes, −364 días).
    sale(&pool, "2026-12-21", 1_000, 1_000).await; // lunes
    sale(&pool, "2026-12-22", 2_000, 500).await; // martes (fiado 1.500)
    sale(&pool, "2026-12-23", 3_000, 3_000).await; // miércoles
    sale(&pool, "2026-12-14", 1_500, 1_500).await; // lunes anterior
    sale(&pool, "2026-12-16", 1_500, 1_500).await; // miércoles anterior
    sale(&pool, "2026-12-17", 9_999, 9_999).await; // jueves anterior: NO cuenta (hoy es miércoles)
    sale(&pool, "2025-12-22", 2_400, 2_400).await; // lunes hace un año
    sale(&pool, "2025-12-24", 600, 600).await; // miércoles hace un año

    let report = weekly_comparison(&pool, Some(d("2026-12-23"))).await.unwrap();
    assert_eq!(report.weeks.len(), 8);
    let current = report.weeks.last().unwrap();
    assert_eq!((current.week_start, current.days), (d("2026-12-21"), 3));
    assert_eq!((current.current.sales, current.current.tickets, current.current.credit), (6_000, 3, 1_500));
    // Semana anterior con los mismos 3 días: 1.500 + 1.500 = 3.000 (el jueves no entra).
    assert_eq!(report.previous_week.sales, 3_000);
    assert_eq!(report.vs_last_week_bps, Some(10_000)); // +100 %
    // Hace un año: lunes 2025-12-22 y miércoles 2025-12-24 = 3.000.
    assert_eq!(report.previous_year.sales, 3_000);
    assert_eq!(report.vs_year_ago_bps, Some(10_000));
    // Las semanas completas anteriores sí traen los 7 días.
    let before = &report.weeks[report.weeks.len() - 2];
    assert_eq!((before.week_start, before.days, before.current.sales), (d("2026-12-14"), 7, 1_500 + 1_500 + 9_999));

    // Tabla de 7 días: el jueves y los siguientes aún no llegan.
    assert_eq!(report.days.len(), 7);
    assert_eq!(report.days[0].this_week.unwrap().sales, 1_000);
    assert_eq!(report.days[0].year_ago.sales, 2_400);
    assert_eq!(report.days[3].this_week, None);
    assert_eq!(report.days[3].last_week.sales, 9_999);

    // Cuadra con los KPIs de siempre para la misma semana.
    let range = DateRange { from: d("2026-12-21"), to: d("2026-12-23") };
    assert_eq!(fetch_sales_kpis_direct(&pool, &range, TZ, 0).await.unwrap().gross_sales, current.current.sales);
    let range = DateRange { from: d("2026-12-14"), to: d("2026-12-20") };
    assert_eq!(fetch_sales_kpis_direct(&pool, &range, TZ, 0).await.unwrap().gross_sales, before.current.sales);

    // Sin historia: la variación es «—», nunca 100 %.
    let empty = weekly_comparison(&pool, Some(d("2024-06-05"))).await.unwrap();
    assert_eq!((empty.vs_last_week_bps, empty.vs_year_ago_bps), (None, None));
}
