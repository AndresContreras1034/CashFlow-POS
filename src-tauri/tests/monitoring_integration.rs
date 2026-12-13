//! El informe de monitoreo sale con datos técnicos y sin datos personales.

use pos_lib::modules::monitoring::report;
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn report_has_counts_and_no_personal_data(pool: PgPool) {
    sqlx::query("INSERT INTO customers (name) VALUES ('Mariana Quintero Díaz')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO audit_events (category, module, action, outcome, actor, summary, error_message)
         VALUES ('error', 'sales', 'create_sale', 'failure', 'Mariana Quintero Díaz',
                 'Venta fallida para Mariana Quintero Díaz', 'Mariana Quintero Díaz sin cupo')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO backup_history (kind, status, started_at, duration_ms, error_message)
         VALUES ('scheduled', 'failed', NOW(), 10, 'disco lleno')",
    )
    .execute(&pool)
    .await
    .unwrap();

    let built = report::build(&pool, false).await.unwrap();
    assert_eq!(built.tipo, report::REPORT_TYPE);
    assert_eq!(built.errores_24h.get("sales"), Some(&1));
    assert!(built.backups.ultimo_exito.is_none());
    assert!(built.backups.ultimo_fallo.is_some());
    assert!(built.backups.horas_sin_backup.is_none());
    assert!(built.base.migracion.is_some());

    let json = serde_json::to_string(&built).unwrap();
    assert!(
        !json.contains("Mariana"),
        "datos personales en el informe: {json}"
    );
    assert!(
        !json.contains("disco lleno"),
        "texto de errores en el informe: {json}"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn monitoring_is_enabled_by_default_and_can_be_turned_off(pool: PgPool) {
    use pos_lib::modules::monitoring::sender;
    assert!(sender::is_enabled(&pool).await.unwrap());
    sqlx::query("UPDATE app_settings SET monitoring_enabled = FALSE WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();
    assert!(!sender::is_enabled(&pool).await.unwrap());
}
