//! P7: el respaldo previo a migrar usa el MISMO camino que el servicio (dump, lectura completa, cifrado
//! opcional, renombrado) y deja rastro en la auditoría, también cuando se omite.
//!
//! Base propia, creada y borrada por la prueba (apunta `DATABASE_URL` a ella): único test del binario.

use pos_lib::db::pre_migration::{backup_if_pending, register};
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
    // La versión que debe quedar anotada es la última que SIGUE aplicada (no `last - 1`: puede haber huecos
    // en la numeración, como el de la 101).
    let still_applied: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations").fetch_one(&pool).await.unwrap();

    let pre = backup_if_pending(&pool, &migrator).await.unwrap().expect("hay una migración pendiente: se respalda");
    let file = pre.path.clone();
    assert_eq!(pre.last_migration, still_applied, "queda anotada la versión que contiene el respaldo");
    assert!(file.is_file());
    let name = file.file_name().unwrap().to_string_lossy().into_owned();
    assert!(name.starts_with("cashflow_premigracion_v") && name.ends_with(".dump"), "{name}");
    assert!(std::fs::metadata(&file).unwrap().len() > 0);
    let created: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE module = 'backup' AND action = 'pre_migration' AND outcome = 'success'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(created, 1, "el respaldo previo queda en la auditoría");

    // Tras migrar, el respaldo entra al historial y se copia a la segunda carpeta (si hay).
    let mirror = dir.join("espejo");
    sqlx::query("UPDATE backup_settings SET mirror_dir = $1 WHERE id = 1").bind(mirror.to_string_lossy().into_owned()).execute(&pool).await.unwrap();
    std::fs::create_dir_all(&mirror).unwrap();
    register(&pool, &pre).await;
    let (kind, file_name, sha): (String, String, String) =
        sqlx::query_as("SELECT kind, file_name, sha256 FROM backup_history WHERE kind = 'pre_migration'").fetch_one(&pool).await.unwrap();
    assert_eq!((kind.as_str(), file_name.as_str()), ("pre_migration", name.as_str()));
    assert_eq!(sha, pre.sha256);
    assert!(mirror.join(&name).is_file(), "se copió a la segunda carpeta");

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
