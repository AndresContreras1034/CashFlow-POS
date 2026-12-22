//! La migración 061 solo agrega un índice de lectura: los reportes por categoría y por producto
//! deben dar exactamente los mismos totales antes y después de aplicarla.

use std::borrow::Cow;

use chrono::NaiveDate;
use pos_lib::modules::reports::{
    dto::{Granularity, RankBy, ReportFilter},
    service,
};
use sqlx::{migrate::Migrator, PgPool};

static ALL: Migrator = sqlx::migrate!("./migrations");

async fn migrate_to(pool: &PgPool, version: i64) {
    let migrator = Migrator {
        migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= version).cloned().collect()),
        ..Migrator::DEFAULT
    };
    migrator.run(pool).await.unwrap();
}

/// Ventas con todos los casos del prorrateo: una línea y varias, con y sin descuento, con y sin IVA,
/// líneas sin costo, cortesías y ventas anuladas.
async fn seed(pool: &PgPool) {
    sqlx::raw_sql(
        r#"
        INSERT INTO categories (name) SELECT 'cat ' || n FROM generate_series(1, 5) n;
        INSERT INTO products (category_id, name)
            SELECT (SELECT id FROM categories ORDER BY id OFFSET n % 5 LIMIT 1), 'Prod ' || n
            FROM generate_series(1, 40) n;
        INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
            SELECT p.id, '{}'::jsonb, '780' || lpad(p.id::text, 10, '0'), 1000 + p.id * 130, 10000
            FROM products p;
        INSERT INTO sales (subtotal, tax, discount, total, status, created_at, courtesy_reason,
                           voided_at, void_reason, voided_by)
            SELECT 0, 0, 0, CASE WHEN n % 97 = 0 THEN 0 ELSE 1 END,
                   CASE WHEN n % 53 = 0 THEN 'cancelled'::sale_status ELSE 'completed'::sale_status END,
                   TIMESTAMPTZ '2026-06-01 12:00:00+00' + (n % 200 || ' days')::interval + (n % 24 || ' hours')::interval,
                   CASE WHEN n % 97 = 0 THEN 'cortesia' END,
                   CASE WHEN n % 53 = 0 THEN NOW() END,
                   CASE WHEN n % 53 = 0 THEN 'prueba' END,
                   CASE WHEN n % 53 = 0 THEN 'prueba' END
            FROM generate_series(1, 2500) n;
        INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, subtotal, unit_cost, tax)
            SELECT s.id,
                   (SELECT id FROM product_variants ORDER BY id OFFSET (s.id * 7 + l * 11) % 40 LIMIT 1),
                   1 + (s.id + l) % 4, 1000 + l * 777, (1000 + l * 777) * (1 + (s.id + l) % 4),
                   CASE WHEN (s.id + l) % 9 = 0 THEN NULL ELSE 400 + l * 31 END, 0
            FROM sales s, generate_series(1, 4) l
            WHERE l <= 1 + s.id % 4;
        UPDATE sales s SET
            subtotal = t.sub,
            discount = CASE WHEN s.total = 0 THEN 0 WHEN s.id % 7 = 0 THEN 1234 ELSE 0 END,
            total = CASE WHEN s.total = 0 THEN 0 WHEN s.id % 7 = 0 THEN t.sub - 1234 ELSE t.sub END,
            tax = CASE WHEN s.total = 0 OR s.id % 3 = 0 THEN 0
                       ELSE ROUND((t.sub - CASE WHEN s.id % 7 = 0 THEN 1234 ELSE 0 END) * 19.0 / 119) END
        FROM (SELECT sale_id, SUM(subtotal) sub FROM sale_items GROUP BY sale_id) t
        WHERE t.sale_id = s.id;
        "#,
    )
    .execute(pool)
    .await
    .unwrap();
}

fn filter(from: &str, to: &str, rank_by: RankBy) -> ReportFilter {
    ReportFilter {
        date_from: NaiveDate::parse_from_str(from, "%Y-%m-%d").unwrap(),
        date_to: NaiveDate::parse_from_str(to, "%Y-%m-%d").unwrap(),
        granularity: Some(Granularity::Day),
        compare_previous: false,
        compare_year_over_year: false,
        category_id: None,
        limit: Some(100),
        rank_by: Some(rank_by),
    }
}

/// Todo lo que muestran los dos reportes, en formato comparable.
async fn snapshot(pool: &PgPool) -> serde_json::Value {
    let mut out = Vec::new();
    for (from, to) in [("2026-06-01", "2026-12-31"), ("2026-07-10", "2026-07-20"), ("2027-01-01", "2027-01-31")] {
        out.push(serde_json::to_value(service::get_sales_by_category(pool, filter(from, to, RankBy::Revenue)).await.unwrap()).unwrap());
        for rank in [RankBy::Units, RankBy::Revenue, RankBy::Profit] {
            out.push(serde_json::to_value(service::get_top_products(pool, filter(from, to, rank)).await.unwrap()).unwrap());
        }
        // Filtrado por una categoría (camino distinto de la consulta).
        let mut by_category = filter(from, to, RankBy::Revenue);
        by_category.category_id = sqlx::query_scalar("SELECT id FROM categories WHERE name = 'cat 2'").fetch_one(pool).await.unwrap();
        out.push(serde_json::to_value(service::get_top_products(pool, by_category).await.unwrap()).unwrap());
    }
    serde_json::Value::Array(out)
}

#[sqlx::test(migrations = false)]
async fn el_indice_de_la_061_no_cambia_ningun_total(pool: PgPool) {
    migrate_to(&pool, 60).await;
    seed(&pool).await;
    let before = snapshot(&pool).await;
    assert!(before[0].as_array().unwrap().len() == 5, "hay ventas que comparar");
    assert!(before[1].as_array().unwrap().len() > 10);

    let exists = |pool: &PgPool| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_sale_items_report_cover')")
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    assert!(!exists(&pool).await);
    migrate_to(&pool, 61).await;
    assert!(exists(&pool).await);
    assert_eq!(before, snapshot(&pool).await, "los reportes dan lo mismo con el índice");

    // Aplicar de nuevo no falla ni cambia nada (IF NOT EXISTS).
    migrate_to(&pool, 61).await;
    assert_eq!(before, snapshot(&pool).await);
}
