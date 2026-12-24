use chrono::{Duration, Utc};
use pos_lib::modules::backup::{repository, retention};
use uuid::Uuid;

#[sqlx::test(migrations = "./migrations")]
async fn rotation_ignores_a_manipulated_file_path(pool: sqlx::PgPool) {
    let root = std::env::temp_dir().join(format!("cashflow_rotation_{}", Uuid::new_v4()));
    let backup_dir = root.join("backups");
    let outside_dir = root.join("outside");
    std::fs::create_dir_all(&backup_dir).unwrap();
    std::fs::create_dir_all(&outside_dir).unwrap();

    sqlx::query(
        "UPDATE backup_settings
         SET keep_daily = 1, keep_weekly = 0, keep_monthly = 0
         WHERE id = 1",
    )
    .execute(&pool)
    .await
    .unwrap();

    let now = Utc::now();
    let old_name = "cashflow_2026-10-15_100000.dump";
    let latest_name = "cashflow_2026-10-15_110000.dump";
    let old_managed_file = backup_dir.join(old_name);
    let old_external_file = outside_dir.join(old_name);
    let latest_file = backup_dir.join(latest_name);
    std::fs::write(&old_managed_file, b"managed").unwrap();
    std::fs::write(&old_external_file, b"outside").unwrap();
    std::fs::write(&latest_file, b"latest").unwrap();

    for (started_at, name, file_path) in [
        (
            now - Duration::hours(2),
            old_name,
            old_external_file.as_path(),
        ),
        (now - Duration::hours(1), latest_name, latest_file.as_path()),
    ] {
        sqlx::query(
            "INSERT INTO backup_history
                (kind, status, started_at, duration_ms, file_name, file_path,
                 size_bytes, sha256, pg_server_version, last_migration, created_by)
             VALUES ('manual', 'success', $1, 0, $2, $3, 1, repeat('a', 64),
                     'PostgreSQL 18', 34, 'test')",
        )
        .bind(started_at)
        .bind(name)
        .bind(file_path.to_string_lossy().into_owned())
        .execute(&pool)
        .await
        .unwrap();
    }

    let settings = repository::get_settings(&pool).await.unwrap().unwrap();
    let removed = retention::apply(&pool, &settings, &backup_dir)
        .await
        .unwrap();

    assert_eq!(removed, 1);
    assert!(!old_managed_file.exists());
    assert!(old_external_file.exists());
    assert!(latest_file.exists());

    let _ = std::fs::remove_dir_all(&root);
}

/// P5: la última copia probada restaurando sobrevive a la rotación aunque la política la dejaría fuera;
/// una copia «probada» cuyo archivo ya no existe no protege nada (no hay qué proteger).
#[sqlx::test(migrations = "./migrations")]
async fn rotation_keeps_the_last_restore_tested_backup(pool: sqlx::PgPool) {
    let root = std::env::temp_dir().join(format!("cashflow_rotation_{}", Uuid::new_v4()));
    let dir = root.join("backups");
    std::fs::create_dir_all(&dir).unwrap();
    sqlx::query("UPDATE backup_settings SET keep_daily = 1, keep_weekly = 0, keep_monthly = 0 WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();

    let now = Utc::now();
    let mut ids = Vec::new();
    // (horas atrás, nombre, ¿existe el archivo?)
    for (hours, name, exists) in [
        (72, "cashflow_2026-10-12_100000.dump", true), // probada, archivo presente
        (60, "cashflow_2026-10-13_100000.dump", true), // sin probar
        (48, "cashflow_2026-10-14_100000.dump", false), // «probada» pero el archivo ya no está
        (1, "cashflow_2026-10-15_100000.dump", true),  // la más nueva, sin probar
    ] {
        let path = dir.join(name);
        if exists {
            std::fs::write(&path, b"x").unwrap();
        }
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO backup_history
                (kind, status, started_at, duration_ms, file_name, file_path,
                 size_bytes, sha256, pg_server_version, last_migration, created_by)
             VALUES ('manual', 'success', $1, 0, $2, $3, 1, repeat('a', 64), 'PostgreSQL 18', 34, 'test')
             RETURNING id",
        )
        .bind(now - Duration::hours(hours))
        .bind(name)
        .bind(path.to_string_lossy().into_owned())
        .fetch_one(&pool)
        .await
        .unwrap();
        ids.push(id);
    }
    repository::mark_verified(&pool, ids[0]).await.unwrap();
    repository::mark_verified(&pool, ids[2]).await.unwrap();

    let settings = repository::get_settings(&pool).await.unwrap().unwrap();
    let removed = retention::apply(&pool, &settings, &dir).await.unwrap();
    // Se borran la 2.ª (sin probar) y la 3.ª (su «prueba» no cuenta sin archivo); sobreviven la probada y la más nueva.
    assert_eq!(removed, 2);
    assert!(dir.join("cashflow_2026-10-12_100000.dump").exists(), "la última copia probada con archivo presente se conserva");
    assert!(!dir.join("cashflow_2026-10-13_100000.dump").exists());
    assert!(dir.join("cashflow_2026-10-15_100000.dump").exists(), "la más nueva se conserva");
    let _ = std::fs::remove_dir_all(&root);
}
