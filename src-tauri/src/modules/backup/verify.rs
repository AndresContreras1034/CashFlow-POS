//! Restauración de prueba: cada semana restaura el último backup en una base
//! temporal, comprueba que se lee y la borra. Un backup que nunca se restauró
//! no es una garantía.
//!
//! Reutiliza `restore::inspect`, que ya hace exactamente eso (base temporal
//! marcada para limpieza segura, `pg_restore`, conteo de filas y `DROP`).

use std::path::PathBuf;

use chrono::{DateTime, Duration, Utc};
use sqlx::PgPool;

use crate::errors::app_error::AppError;
use crate::modules::backup::{
    events, repository,
    secrets::{self, Secret},
    service,
};

/// Cada cuánto se repite una prueba que salió bien.
const EVERY_DAYS: i64 = 7;
/// Tras una prueba fallida se reintenta antes (el fallo se ve en el banner).
const RETRY_HOURS: i64 = 24;
/// Solo se prueban backups recientes (los de los últimos 60 días).
const MAX_AGE_HOURS: i32 = 24 * 60;

/// Resultado de la última prueba: (cuándo, si salió bien).
pub type LastCheck = Option<(DateTime<Utc>, bool)>;

/// ¿Toca hacer una prueba ahora?
pub fn is_due(last: LastCheck, now: DateTime<Utc>) -> bool {
    match last {
        None => true,
        Some((at, true)) => now - at >= Duration::days(EVERY_DAYS),
        Some((at, false)) => now - at >= Duration::hours(RETRY_HOURS),
    }
}

pub async fn last_check(pool: &PgPool) -> Result<Option<LastCheckRow>, sqlx::Error> {
    sqlx::query_as::<_, LastCheckRow>(
        "SELECT checked_at, ok, error_message FROM backup_restore_checks
         ORDER BY checked_at DESC, id DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
}

#[derive(Debug, sqlx::FromRow)]
pub struct LastCheckRow {
    pub checked_at: DateTime<Utc>,
    pub ok: bool,
    pub error_message: Option<String>,
}

async fn record(
    pool: &PgPool,
    backup_id: i32,
    file_name: Option<&str>,
    result: &Result<(), String>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO backup_restore_checks (backup_id, file_name, ok, error_message)
         VALUES ($1, $2, $3, $4)",
    )
    .bind(backup_id)
    .bind(file_name)
    .bind(result.is_ok())
    .bind(result.as_ref().err())
    .execute(pool)
    .await?;
    if result.is_ok() {
        repository::mark_verified(pool, backup_id).await?;
    }
    Ok(())
}

/// Hace la prueba si toca. Devuelve `true` si se hizo una (bien o mal).
/// Si hay un backup o restauración en curso, se omite sin registrar nada.
pub async fn run_if_due(pool: &PgPool) -> Result<bool, AppError> {
    if service::restart_pending() || service::is_running() {
        return Ok(false);
    }
    let last = last_check(pool).await.map_err(AppError::from)?;
    if !is_due(last.map(|row| (row.checked_at, row.ok)), Utc::now()) {
        return Ok(false);
    }
    let Some(backup) = repository::latest_success_within(pool, MAX_AGE_HOURS)
        .await
        .map_err(AppError::from)?
    else {
        return Ok(false); // Aún no hay backup que probar.
    };
    let Some(path) = backup.file_path.clone().map(PathBuf::from) else {
        return Ok(false);
    };

    let result = check_file(pool, path, backup.encrypted).await;
    let (skip, outcome) = match result {
        Ok(()) => (false, Ok(())),
        // Otro backup tomó el candado entre la comprobación y el uso: se omite.
        Err(message) if message.contains("en curso") => (true, Err(message)),
        Err(message) => (false, Err(message)),
    };
    if skip {
        return Ok(false);
    }

    match &outcome {
        Ok(()) => tracing::info!(file = ?backup.file_name, "Restauración de prueba correcta"),
        Err(message) => {
            tracing::error!(file = ?backup.file_name, error = %message, "Restauración de prueba FALLIDA")
        }
    }
    record(pool, backup.id, backup.file_name.as_deref(), &outcome)
        .await
        .map_err(AppError::from)?;
    events::restore_check(
        pool,
        backup.file_name.as_deref().unwrap_or(""),
        outcome.as_ref().err().map(String::as_str),
    )
    .await;
    Ok(true)
}

async fn check_file(pool: &PgPool, path: PathBuf, encrypted: bool) -> Result<(), String> {
    if !tokio::fs::try_exists(&path).await.unwrap_or(false) {
        return Err(format!("El archivo del backup ya no existe: {}", path.display()));
    }
    let password = if encrypted {
        Some(
            secrets::get(Secret::EncryptionPassword)?
                .ok_or("Falta la contraseña de cifrado para probar el backup")?,
        )
    } else {
        None
    };
    let inspection = crate::modules::backup::restore::inspect(pool, path, password)
        .await
        .map_err(|e| e.to_string())?;
    match inspection.details {
        Some(_) => Ok(()),
        None => Err("El backup no se pudo abrir (¿contraseña incorrecta?)".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ago(now: DateTime<Utc>, hours: i64) -> DateTime<Utc> {
        now - Duration::hours(hours)
    }

    #[test]
    fn sin_pruebas_previas_toca() {
        assert!(is_due(None, Utc::now()));
    }

    #[test]
    fn tras_una_buena_espera_una_semana() {
        let now = Utc::now();
        assert!(!is_due(Some((ago(now, 24 * 6), true)), now));
        assert!(is_due(Some((ago(now, 24 * 7), true)), now));
    }

    #[test]
    fn tras_una_fallida_reintenta_al_dia() {
        let now = Utc::now();
        assert!(!is_due(Some((ago(now, 23), false)), now));
        assert!(is_due(Some((ago(now, 24), false)), now));
    }
}
