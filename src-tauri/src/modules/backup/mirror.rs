//! Copia de cada backup en una segunda carpeta (nube sincronizada, USB o red).
//!
//! Corre después de un backup correcto, fuera del bloqueo de backup: no
//! retrasa ni hace fallar el backup local. La copia se verifica con el
//! SHA-256 del original y se conservan las últimas `KEEP` en esa carpeta.

use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;

use crate::errors::app_error::AppError;
use crate::modules::backup::{metadata, models::BackupRecord};

/// Copias que se conservan en la segunda carpeta.
pub const KEEP: usize = 10;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct MirrorStatus {
    pub mirror_dir: Option<String>,
    pub mirror_last_ok_at: Option<DateTime<Utc>>,
    pub mirror_last_error: Option<String>,
}

pub async fn status(pool: &PgPool) -> Result<MirrorStatus, sqlx::Error> {
    sqlx::query_as(
        "SELECT mirror_dir, mirror_last_ok_at, mirror_last_error FROM backup_settings WHERE id = 1",
    )
    .fetch_one(pool)
    .await
}

/// Comprueba que la carpeta sirva (ruta completa, se puede crear y escribir)
/// y la guarda. `None` desactiva la copia.
pub async fn set_dir(pool: &PgPool, dir: Option<String>) -> Result<MirrorStatus, AppError> {
    let dir = dir.map(|d| d.trim().to_string()).filter(|d| !d.is_empty());
    if let Some(dir) = &dir {
        let path = Path::new(dir);
        if !path.is_absolute() {
            return Err(AppError::validation(
                "La carpeta de copia debe ser una ruta completa (ej: D:\\Copias o la carpeta de OneDrive)",
            ));
        }
        tokio::fs::create_dir_all(path).await.map_err(|e| {
            AppError::Validation(format!("No se pudo usar la carpeta de copia: {e}"))
        })?;
        let probe = path.join(".cashflow-prueba-escritura");
        tokio::fs::write(&probe, b"ok").await.map_err(|e| {
            AppError::Validation(format!("No se puede escribir en la carpeta de copia: {e}"))
        })?;
        let _ = tokio::fs::remove_file(&probe).await;
    }
    sqlx::query(
        "UPDATE backup_settings
         SET mirror_dir = $1, mirror_last_ok_at = NULL, mirror_last_error = NULL
         WHERE id = 1",
    )
    .bind(&dir)
    .execute(pool)
    .await?;
    Ok(status(pool).await?)
}

/// Nombres de backup que gestiona la app (`cashflow_*.dump` y `.dump.enc`).
fn is_backup_file(name: &str) -> bool {
    name.starts_with("cashflow_") && (name.ends_with(".dump") || name.ends_with(".dump.enc"))
}

/// Archivos a borrar para quedarse con los `keep` más recientes. El nombre
/// lleva la fecha (`cashflow_AAAA-MM-DD_HHMMSS`), así que el orden por nombre
/// es el orden por fecha.
pub fn files_to_prune(mut names: Vec<String>, keep: usize) -> Vec<String> {
    names.retain(|name| is_backup_file(name));
    names.sort();
    let excess = names.len().saturating_sub(keep);
    names.into_iter().take(excess).collect()
}

async fn copy_verified(
    source: &Path,
    target_dir: &Path,
    expected_sha: &str,
) -> Result<PathBuf, String> {
    let name = source
        .file_name()
        .ok_or_else(|| "El backup no tiene nombre de archivo".to_string())?;
    tokio::fs::create_dir_all(target_dir)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta de copia: {e}"))?;
    let target = target_dir.join(name);
    let partial = target_dir.join(format!("{}.copiando", name.to_string_lossy()));
    tokio::fs::copy(source, &partial)
        .await
        .map_err(|e| format!("No se pudo copiar el backup: {e}"))?;
    let copied_sha = match metadata::sha256_file(partial.clone()).await {
        Ok(sha) => sha,
        Err(error) => {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(error);
        }
    };
    if !copied_sha.eq_ignore_ascii_case(expected_sha) {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err("La copia no coincide con el original (SHA-256 distinto)".to_string());
    }
    tokio::fs::rename(&partial, &target)
        .await
        .map_err(|e| format!("No se pudo dejar la copia en su sitio: {e}"))?;
    Ok(target)
}

async fn prune(target_dir: &Path) -> Result<usize, String> {
    let mut entries = tokio::fs::read_dir(target_dir)
        .await
        .map_err(|e| format!("No se pudo listar la carpeta de copia: {e}"))?;
    let mut names = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    let doomed = files_to_prune(names, KEEP);
    for name in &doomed {
        let _ = tokio::fs::remove_file(target_dir.join(name)).await;
    }
    Ok(doomed.len())
}

async fn record_result(pool: &PgPool, result: &Result<PathBuf, String>) {
    let query = match result {
        Ok(_) => sqlx::query(
            "UPDATE backup_settings SET mirror_last_ok_at = NOW(), mirror_last_error = NULL WHERE id = 1",
        ),
        Err(error) => sqlx::query("UPDATE backup_settings SET mirror_last_error = $1 WHERE id = 1")
            .bind(error.clone()),
    };
    if let Err(error) = query.execute(pool).await {
        tracing::warn!(error = %error, "No se pudo guardar el estado de la copia");
    }
}

/// Copia el backup recién hecho a la segunda carpeta, si está configurada.
pub async fn after_success(pool: &PgPool, record: &BackupRecord) {
    let Ok(current) = status(pool).await else {
        return;
    };
    let Some(dir) = current.mirror_dir else {
        return;
    };
    let (Some(path), Some(sha)) = (record.file_path.as_deref(), record.sha256.as_deref()) else {
        return;
    };
    let target_dir = PathBuf::from(&dir);
    let result = copy_verified(Path::new(path), &target_dir, sha).await;
    match &result {
        Ok(target) => {
            tracing::info!(copia = %target.display(), "Backup copiado a la segunda carpeta");
            match prune(&target_dir).await {
                Ok(0) => {}
                Ok(removed) => {
                    tracing::info!(removed, "Copias antiguas borradas de la segunda carpeta")
                }
                Err(error) => tracing::warn!(%error, "No se pudieron borrar copias antiguas"),
            }
        }
        Err(error) => {
            tracing::warn!(%error, carpeta = %dir, "No se pudo copiar el backup a la segunda carpeta")
        }
    }
    record_result(pool, &result).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_most_recent_backups_and_ignores_other_files() {
        let names = vec![
            "cashflow_2026-12-01_080000.dump.enc".to_string(),
            "cashflow_2026-12-03_080000.dump.enc".to_string(),
            "notas.txt".to_string(),
            "cashflow_2026-12-02_080000.dump".to_string(),
            "cashflow_2026-12-04_080000.dump.enc.copiando".to_string(),
        ];
        assert_eq!(
            files_to_prune(names.clone(), 2),
            vec!["cashflow_2026-12-01_080000.dump.enc".to_string()]
        );
        assert!(files_to_prune(names, 10).is_empty());
    }

    #[tokio::test]
    async fn copy_is_verified_and_atomic() {
        let base = std::env::temp_dir().join(format!("cashflow-mirror-{}", std::process::id()));
        let source_dir = base.join("origen");
        let target_dir = base.join("copia");
        std::fs::create_dir_all(&source_dir).unwrap();
        let source = source_dir.join("cashflow_2026-12-13_080000.dump.enc");
        std::fs::write(&source, b"contenido del backup").unwrap();
        let sha = metadata::sha256_file(source.clone()).await.unwrap();

        let copied = copy_verified(&source, &target_dir, &sha).await.unwrap();
        assert_eq!(std::fs::read(&copied).unwrap(), b"contenido del backup");

        // Con una huella que no coincide, no queda ni la copia ni el temporal.
        let other = source_dir.join("cashflow_2026-12-14_080000.dump.enc");
        std::fs::write(&other, b"otro").unwrap();
        assert!(copy_verified(&other, &target_dir, &sha).await.is_err());
        let left: Vec<_> = std::fs::read_dir(&target_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            left,
            vec!["cashflow_2026-12-13_080000.dump.enc".to_string()]
        );
        let _ = std::fs::remove_dir_all(&base);
    }
}
