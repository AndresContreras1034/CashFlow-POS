//! P7: el respaldo previo a migrar usa el MISMO camino que el servicio (dump, lectura completa, cifrado
//! opcional, renombrado) y deja rastro en la auditoría, también cuando se omite.
//!
//! Base propia, creada y borrada por la prueba (apunta `DATABASE_URL` a ella): único test del binario.

use pos_lib::db::pre_migration::backup_if_pending;
use sqlx::{postgres::PgPoolOptions, Connection, PgConnection};

#[tokio::test]
async fn pending_migrations_get_a_verified_backup_and_an_audit_trail() {
    let _ = dotenvy::dotenv();
    let master_url = std::env::var("DATABASE_URL").expect("DATABASE_URL es obligatoria para este ensayo");
    let database = format!("cf_pre_{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() % 0xffff_ffff);
    let mut url = url::Url::parse(&master_url).unwrap();
    url.set_path(&format!("/{database}"));
    let live_url = url.to_string();
    let dir = std::env::temp_dir().join(format!("cashflow-premig-{database}"));
    std::fs::create_dir_all(&dir).unwrap();

    let mut admin = PgConnection::connect(&master_url).await.unwrap();
    sqlx::query(&format!("CREATE DATABASE \"{database}\"")).execute(&mut admin).await.unwrap();
    std::env::set_var("DATABASE_URL", &live_url);
    let pool = PgPoolOptions::new().max_connections(2).connect(&live_url).await.unwrap();
    let migrator = sqlx::migrate!("./migrations");
    migrator.run(&pool).await.unwrap();
    sqlx::query("UPDATE backup_settings SET encrypt_enabled = FALSE, local_dir = $1 WHERE id = 1")
        .bind(dir.to_string_lossy().into_owned())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO customers (name) VALUES ('Tienda previa a migrar')").execute(&pool).await.unwrap();

    // Todo aplicado: no hay nada que respaldar.
    assert!(backup_if_pending(&pool, &migrator).await.unwrap().is_none());

    // Simula una migración pendiente: la última deja de figurar como aplicada.
    let last: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations").fetch_one(&pool).await.unwrap();
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version = $1").bind(last).execute(&pool).await.unwrap();

    let file = backup_if_pending(&pool, &migrator).await.unwrap().expect("hay una migración pendiente: se respalda");
    assert!(file.is_file());
    let name = file.file_name().unwrap().to_string_lossy().into_owned();
    assert!(name.starts_with("cashflow_premigracion_v") && name.ends_with(".dump"), "{name}");
    assert!(std::fs::metadata(&file).unwrap().len() > 0);
    let created: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE module = 'backup' AND action = 'pre_migration' AND outcome = 'success'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(created, 1, "el respaldo previo queda en la auditoría");

    // Omitirlo con la variable de entorno es posible, pero deja rastro de que se omitió.
    std::env::set_var("CASHFLOW_SKIP_PREMIGRATION_BACKUP", "1");
    assert!(backup_if_pending(&pool, &migrator).await.unwrap().is_none());
    std::env::remove_var("CASHFLOW_SKIP_PREMIGRATION_BACKUP");
    let skipped: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE module = 'backup' AND action = 'pre_migration_skipped'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(skipped, 1, "omitir el respaldo previo queda en la auditoría");

    pool.close().await;
    sqlx::query(&format!("DROP DATABASE IF EXISTS \"{database}\" WITH (FORCE)")).execute(&mut admin).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}
