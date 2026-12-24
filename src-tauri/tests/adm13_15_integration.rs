//! ADM-13 (reasignar tiendas en lote) y ADM-15 (inactivos con stock).

use pos_lib::modules::field_team::service::{self as field, SaveFieldWorkerDto};
use pos_lib::modules::inventory::inactive::list_inactive_stock;
use sqlx::PgPool;

async fn worker(pool: &PgPool, id: &str, active: bool) {
    field::save_worker(pool, SaveFieldWorkerDto { id: id.into(), name: format!("T {id}"), role: "Vendedor de ruta".into(), is_active: active })
        .await
        .unwrap();
}

async fn store(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name) VALUES ($1) RETURNING id").bind(name).fetch_one(pool).await.unwrap()
}

async fn owner(pool: &PgPool, store: i32) -> Option<String> {
    sqlx::query_scalar("SELECT worker_id FROM route_assignments WHERE customer_id = $1").bind(store).fetch_optional(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_batch_moves_many_stores_at_once_and_audits_it_once(pool: PgPool) {
    worker(&pool, "ana", true).await;
    worker(&pool, "beto", true).await;
    let (a, b, c) = (store(&pool, "A").await, store(&pool, "B").await, store(&pool, "C").await);
    field::assign_store(&pool, a, Some("ana".into())).await.unwrap();
    field::assign_store(&pool, b, Some("ana".into())).await.unwrap();
    // c sin encargado. Se repite `a` en la lista: cuenta una vez.
    let result = field::assign_stores_batch(&pool, vec![a, b, c, a], Some("beto".into())).await.unwrap();
    assert_eq!((result.moved, result.unchanged), (3, 0));
    for s in [a, b, c] {
        assert_eq!(owner(&pool, s).await.as_deref(), Some("beto"));
    }
    // Repetir el mismo lote no cambia nada ni audita de nuevo.
    let again = field::assign_stores_batch(&pool, vec![a, b], Some("beto".into())).await.unwrap();
    assert_eq!((again.moved, again.unchanged), (0, 2));
    let audits: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'route_store.assign_batch'").fetch_one(&pool).await.unwrap();
    assert_eq!(audits, 1);
    // Mezcla: una ya era de ana (se mueve) y otra ya era de ana → vuelve; contadores exactos.
    field::assign_store(&pool, c, Some("ana".into())).await.unwrap();
    let mixed = field::assign_stores_batch(&pool, vec![a, c], Some("beto".into())).await.unwrap();
    assert_eq!((mixed.moved, mixed.unchanged), (1, 1));
    // Dejar varias sin encargado.
    let cleared = field::assign_stores_batch(&pool, vec![a, b, c], None).await.unwrap();
    assert_eq!(cleared.moved, 3);
    assert!(owner(&pool, a).await.is_none());
}

#[sqlx::test(migrations = "./migrations")]
async fn a_batch_is_all_or_nothing(pool: PgPool) {
    worker(&pool, "ana", true).await;
    worker(&pool, "off", false).await;
    let (a, b) = (store(&pool, "A").await, store(&pool, "B").await);
    let inactive = store(&pool, "Inactiva").await;
    sqlx::query("UPDATE customers SET is_active = FALSE WHERE id = $1").bind(inactive).execute(&pool).await.unwrap();
    field::assign_store(&pool, a, Some("ana".into())).await.unwrap();

    let err = |r: Result<field::BatchAssignResult, pos_lib::errors::app_error::AppError>| r.unwrap_err().to_string();
    assert!(err(field::assign_stores_batch(&pool, vec![], Some("ana".into())).await).contains("al menos una"));
    assert!(err(field::assign_stores_batch(&pool, vec![a, 99_999], Some("ana".into())).await).contains("no se movió ninguna"));
    assert!(err(field::assign_stores_batch(&pool, vec![a, inactive], Some("ana".into())).await).contains("inactiva"));
    assert!(err(field::assign_stores_batch(&pool, vec![a, b], Some("nadie".into())).await).contains("no existe o está inactivo"));
    assert!(err(field::assign_stores_batch(&pool, vec![a, b], Some("off".into())).await).contains("inactivo"));
    // Nada cambió: a sigue de ana y b sin encargado.
    assert_eq!(owner(&pool, a).await.as_deref(), Some("ana"));
    assert!(owner(&pool, b).await.is_none());
    let audits: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'route_store.assign_batch'").fetch_one(&pool).await.unwrap();
    assert_eq!(audits, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_batch_keeps_agenda_visits_of_the_old_owner_out_of_the_new_publication(pool: PgPool) {
    use pos_lib::modules::agenda::{plan::AgendaItemInput, publish, service};
    worker(&pool, "ana", true).await;
    worker(&pool, "beto", true).await;
    let s = store(&pool, "Tienda Uno").await;
    field::assign_store(&pool, s, Some("ana".into())).await.unwrap();
    service::save_day(&pool, "ana", 1, vec![AgendaItemInput { id: None, kind: "visit".into(), store_id: Some(s), text: None, active: true }]).await.unwrap();
    field::assign_stores_batch(&pool, vec![s], Some("beto".into())).await.unwrap();
    let now = "2026-12-22".parse::<chrono::NaiveDate>().unwrap().and_hms_opt(8, 0, 0).unwrap();
    let outs = publish::outputs(&pool, now).await.unwrap();
    let ana: serde_json::Value = serde_json::from_slice(&outs.iter().find(|o| o.target == "agenda:ana").unwrap().bytes).unwrap();
    assert!(ana["weeks"]["1"].as_array().unwrap().is_empty(), "ana ya no ve una tienda que dejó de ser suya");
}

#[sqlx::test(migrations = "./migrations")]
async fn inactive_products_and_variants_with_stock_are_listed_with_exact_value(pool: PgPool) {
    let cat: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id").fetch_one(&pool).await.unwrap();
    let active: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Activo') RETURNING id").bind(cat).fetch_one(&pool).await.unwrap();
    let off: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name, is_active) VALUES ($1, 'Producto viejo', FALSE) RETURNING id").bind(cat).fetch_one(&pool).await.unwrap();
    let mk = |product: i32, attrs: &'static str, stock: i32, cost: i64, is_active: bool| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i32>("INSERT INTO product_variants (product_id, attributes, price, cost, stock, is_active) VALUES ($1, $2::jsonb, 9000, $3, $4, $5) RETURNING id")
                .bind(product).bind(attrs).bind(cost).bind(stock).bind(is_active).fetch_one(&pool).await.unwrap()
        }
    };
    mk(active, "{}", 50, 1000, true).await; // activa: no sale
    mk(active, r#"{"tam":"grande"}"#, 7, 2000, false).await; // variante inactiva: 7 × 2000
    mk(off, "{}", 3, 3333, true).await; // producto inactivo: 3 × 3333
    mk(off, r#"{"tam":"x"}"#, 0, 500, true).await; // sin stock: no sale
    mk(off, r#"{"tam":"y"}"#, -2, 400, true).await; // negativo: sale aparte

    let report = list_inactive_stock(&pool).await.unwrap();
    assert_eq!(report.rows.len(), 3);
    assert_eq!(report.rows[0].value, 14_000);
    assert_eq!((report.rows[0].inactive_level.as_str(), report.rows[0].variant_label.as_str()), ("variant", "grande"));
    assert_eq!(report.rows[1].value, 9_999);
    assert_eq!(report.rows[1].inactive_level, "product");
    assert_eq!(report.rows[2].value, -800);
    assert_eq!(report.totals.immobilized_value, 23_999, "solo lo positivo es capital inmovilizado");
    assert_eq!((report.totals.variants, report.totals.negative_variants), (3, 1));
}
