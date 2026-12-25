//! ADM-11 fase 2: «aplicado hasta N de M» por celular y el campo aditivo (apagado) del inventario.

use pos_lib::modules::sales::workday_import::{applied_progress, inventory_snapshot, snapshot_field_with};
use sqlx::PgPool;

async fn export(pool: &PgPool, device: &str, export_id: &str, worker: &str, rejected: &[&str]) {
    let rejected: Vec<serde_json::Value> = rejected.iter().map(|id| serde_json::json!({ "source_sale_id": id })).collect();
    sqlx::query(
        "INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256, result)
         VALUES ($1, $2, $2, $3, 'CashFlow-POS', repeat('a', 64), $4)",
    )
    .bind(device)
    .bind(export_id)
    .bind(worker)
    .bind(serde_json::json!({ "rejected": rejected }))
    .execute(pool)
    .await
    .unwrap();
}

async fn imported(pool: &PgPool, device: &str, export_id: &str, local: i64) {
    let sale: i32 = sqlx::query_scalar(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, gross_semantics)
         VALUES (1000, 0, 0, 1000, 'completed', 't', TRUE) RETURNING id",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice, source_local_id)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(device)
    .bind(format!("{device}-{local}"))
    .bind(export_id)
    .bind(sale)
    .bind(format!("F-{local}"))
    .bind(local)
    .execute(pool)
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn progress_per_phone_gaps_rejections_and_the_field_stays_off(pool: PgPool) {
    // d1: vendió 1..5; la 3 se rechazó; llegaron 1, 2, 4, 5.
    export(&pool, "d1", "e1", "w1", &["d1-3"]).await;
    for local in [1, 2, 4, 5] {
        imported(&pool, "d1", "e1", local).await;
    }
    // d2: todo entró sin huecos.
    export(&pool, "d2", "e2", "w2", &[]).await;
    for local in [1, 2, 3] {
        imported(&pool, "d2", "e2", local).await;
    }
    // d3: llegó la jornada de las ventas 3-4; falta la de la 1-2 (un hueco al inicio).
    export(&pool, "d3", "e3", "w3", &[]).await;
    for local in [3, 4] {
        imported(&pool, "d3", "e3", local).await;
    }

    let progress = applied_progress(&pool).await.unwrap();
    let by = |device: &str| progress.iter().find(|p| p.device_id == device).unwrap().clone();
    let d1 = by("d1");
    assert_eq!((d1.applied_through, d1.known_max, d1.not_applied), (2, 5, 1), "la rechazada corta el tramo; la 4 y la 5 sí están aplicadas");
    assert_eq!(d1.worker_id.as_deref(), Some("w1"));
    let d2 = by("d2");
    assert_eq!((d2.applied_through, d2.known_max, d2.not_applied), (3, 3, 0));
    let d3 = by("d3");
    assert_eq!((d3.applied_through, d3.known_max, d3.not_applied), (0, 4, 2), "faltan la 1 y la 2: no se afirma nada");

    // El inventario no trae el campo con la capacidad apagada (el archivo queda igual que siempre)…
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert!(snapshot.applied_through.is_none());
    assert!(!serde_json::to_string(&snapshot).unwrap().contains("applied_through"));
    // …y encendido trae el mapa por celular.
    let mut connection = pool.acquire().await.unwrap();
    assert!(snapshot_field_with(&mut connection, false).await.unwrap().is_none());
    let on = snapshot_field_with(&mut connection, true).await.unwrap().unwrap();
    assert_eq!((on["d1"], on["d2"], on["d3"]), (2, 3, 0));
}

/// ESC-03 (lado PC): `open_credit_sale_ids` lista solo los fiados con saldo y viaja únicamente con la capacidad.
#[sqlx::test(migrations = "./migrations")]
async fn open_credit_sale_ids_only_for_debts_with_balance(pool: PgPool) {
    use pos_lib::modules::sales::workday_import::open_credit_field_with;
    for (credit, sale, total, paid, status) in [
        ("c1", "d1-1", 5_000_i64, 0_i64, "active"),   // debe todo
        ("c2", "d1-2", 5_000, 2_000, "active"),        // abono parcial: sigue abierta
        ("c3", "d1-3", 5_000, 5_000, "active"),        // pagada: se puede archivar
        ("c4", "d1-4", 5_000, 0, "voided"),            // anulada: no debe nada
    ] {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO fiados (origin, device_id, source_credit_id, store_name, source_sale_id, credit_date, total, status, voided_at)
             VALUES ('movil', 'd1', $1, 'Tienda', $2, DATE '2026-12-20', $3, $4, CASE WHEN $4 = 'voided' THEN NOW() END) RETURNING id",
        )
        .bind(credit)
        .bind(sale)
        .bind(total)
        .bind(status)
        .fetch_one(&pool)
        .await
        .unwrap();
        if paid > 0 {
            sqlx::query("INSERT INTO fiado_payments (fiado_id, origin, amount, paid_at) VALUES ($1, 'pc', $2, NOW())")
                .bind(id)
                .bind(paid)
                .execute(&pool)
                .await
                .unwrap();
        }
    }
    let mut connection = pool.acquire().await.unwrap();
    assert!(open_credit_field_with(&mut connection, false).await.unwrap().is_none());
    let ids = open_credit_field_with(&mut connection, true).await.unwrap().unwrap();
    assert_eq!(ids, vec!["d1-1".to_string(), "d1-2".to_string()]);
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert!(snapshot.open_credit_sale_ids.is_none());
    assert!(!serde_json::to_string(&snapshot).unwrap().contains("open_credit_sale_ids"));
}
