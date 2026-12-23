//! Ensayo de extremo a extremo: respaldo con pg_dump, cambios posteriores y
//! restauración con el mismo código que usa la app (base temporal,
//! verificación, respaldo previo e intercambio).
//!
//! Usa una base propia, creada y borrada por la prueba, y apunta
//! `DATABASE_URL` a ella: por eso es el único test de este binario.
//! Necesita PostgreSQL con permiso para crear bases y pg_dump/pg_restore de
//! la misma versión mayor que el servidor (en CI: PostgreSQL 18).

use std::path::PathBuf;

use pos_lib::modules::backup::{models::BackupKind, restore, service};
use sqlx::{postgres::PgPoolOptions, Connection, PgConnection, PgPool};

fn database_url_for(master: &str, database: &str) -> String {
    let mut url = url::Url::parse(master).expect("DATABASE_URL válida");
    url.set_path(&format!("/{database}"));
    url.to_string()
}

async fn customer_names(pool: &PgPool) -> Vec<String> {
    sqlx::query_scalar("SELECT name FROM customers ORDER BY name")
        .fetch_all(pool)
        .await
        .unwrap()
}

async fn insert_customer(pool: &PgPool, name: &str) {
    sqlx::query("INSERT INTO customers (name) VALUES ($1)")
        .bind(name)
        .execute(pool)
        .await
        .unwrap();
}

/// Borra las bases cuyo nombre empieza por `prefix` (las de este ensayo, y
/// las que haya dejado una ejecución anterior interrumpida).
async fn drop_databases_like(admin: &mut PgConnection, prefix: &str) {
    let names: Vec<String> =
        sqlx::query_scalar("SELECT datname FROM pg_database WHERE starts_with(datname, $1)")
            .bind(prefix)
            .fetch_all(&mut *admin)
            .await
            .unwrap();
    for name in names {
        sqlx::query(&format!("DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)"))
            .execute(&mut *admin)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn backup_then_restore_brings_back_exactly_the_saved_data() {
    let _ = dotenvy::dotenv();
    let master_url =
        std::env::var("DATABASE_URL").expect("DATABASE_URL es obligatoria para este ensayo");
    let suffix = format!(
        "{:x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
            % 0xffff_ffff
    );
    // Máximo 26 caracteres: el nombre vivo lleva sufijos de bases temporales.
    let live = format!("cf_e2e_{suffix}");
    let live_url = database_url_for(&master_url, &live);
    let backup_dir: PathBuf = std::env::temp_dir().join(format!("cashflow-e2e-{suffix}"));
    std::fs::create_dir_all(&backup_dir).unwrap();

    let mut admin = PgConnection::connect(&master_url).await.unwrap();
    drop_databases_like(&mut admin, "cf_e2e_").await;
    sqlx::query(&format!("CREATE DATABASE \"{live}\""))
        .execute(&mut admin)
        .await
        .unwrap();
    // El código de backup y restauración lee la conexión de DATABASE_URL.
    std::env::set_var("DATABASE_URL", &live_url);

    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect(&live_url)
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();
    // Sin cifrado: el ensayo no depende del Administrador de credenciales.
    sqlx::query("UPDATE backup_settings SET encrypt_enabled = FALSE WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query("UPDATE drive_sync_settings SET snapshot_seq = 1000 WHERE id = 1").execute(&pool).await.unwrap();
    insert_customer(&pool, "Tienda antes del respaldo").await;
    let record = service::run_backup(&pool, &backup_dir, BackupKind::Manual, Some("ci".into()))
        .await
        .expect("el respaldo debe completarse");
    assert_eq!(record.status, "success");
    assert!(!record.encrypted);
    let file = PathBuf::from(record.file_path.expect("ruta del respaldo"));
    assert!(file.is_file());

    // Lo que pasa después del respaldo no debe sobrevivir a la restauración.
    insert_customer(&pool, "Tienda después del respaldo").await;
    // H-08: tras el respaldo el PC siguió publicando; restaurar NO debe bajar la marca del inventario.
    sqlx::query("UPDATE drive_sync_settings SET snapshot_seq = 9000000000000 WHERE id = 1").execute(&pool).await.unwrap();
    assert_eq!(customer_names(&pool).await.len(), 2);

    let inspection = restore::inspect(&pool, file.clone(), None).await.unwrap();
    let details = inspection.details.expect("detalles del respaldo");
    let backup_customers = details
        .backup_counts
        .iter()
        .find(|item| item.label == "Clientes")
        .map(|item| item.count);
    assert_eq!(backup_customers, Some(1));

    let outcome = restore::restore_without_restart(
        pool.clone(),
        backup_dir.clone(),
        file,
        None,
        Some("ci".into()),
    )
    .await
    .expect("la restauración debe completarse");
    pool.close().await;

    let pre_restore = outcome
        .pre_restore_file
        .as_deref()
        .expect("se hace un respaldo previo de los datos que se reemplazan");
    assert!(backup_dir.join(pre_restore).is_file() || PathBuf::from(pre_restore).is_file());

    let restored = PgPoolOptions::new()
        .max_connections(1)
        .connect(&live_url)
        .await
        .unwrap();
    assert_eq!(
        customer_names(&restored).await,
        vec!["Tienda antes del respaldo".to_string()]
    );
    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE module = 'backup' AND action = 'restore' AND outcome = 'success'",
    )
    .fetch_one(&restored)
    .await
    .unwrap();
    assert!(audited >= 1, "la restauración queda en la auditoría");
    let seq: i64 = sqlx::query_scalar("SELECT snapshot_seq FROM drive_sync_settings WHERE id = 1").fetch_one(&restored).await.unwrap();
    assert_eq!(seq, 9_000_000_000_000, "H-08: el snapshot_seq publicado no baja al restaurar");
    restored.close().await;

    // Limpieza: la base restaurada y la copia pre_restore que deja el intercambio.
    drop_databases_like(&mut admin, &live).await;
    admin.close().await.unwrap();
    let _ = std::fs::remove_dir_all(&backup_dir);
}
