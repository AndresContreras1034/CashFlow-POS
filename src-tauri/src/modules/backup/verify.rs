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

/// Horas locales de la noche en las que la prueba corre sin esperar a que la tienda esté quieta.
const NIGHT_START: u32 = 22;
const NIGHT_END: u32 = 6;
/// Sin ventas durante este tiempo, la tienda se considera quieta aunque sea de día.
const QUIET_MINUTES: i64 = 60;
/// Si la última prueba buena es más vieja que esto, se hace aunque haya movimiento (no dejar sin probar).
const FORCE_AFTER_DAYS: i64 = 14;
/// Marca de una prueba que no pudo terminar (tardó de más): no dice que el backup esté malo.
pub const INCONCLUSIVE_PREFIX: &str = "INCONCLUSA: ";

/// ¿Es buen momento? La prueba restaura la base completa y carga el disco: de noche, o cuando llevan una hora
/// sin vender; y siempre si ya pasaron `FORCE_AFTER_DAYS` días sin una prueba buena.
pub fn is_quiet_time(local_hour: u32, minutes_since_last_sale: Option<i64>, days_since_good_check: Option<i64>) -> bool {
    if days_since_good_check.is_none_or(|days| days >= FORCE_AFTER_DAYS) {
        return true;
    }
    let night = !(NIGHT_END..NIGHT_START).contains(&local_hour);
    night || minutes_since_last_sale.is_none_or(|minutes| minutes >= QUIET_MINUTES)
}

/// Un tiempo agotado no es «el archivo está malo»: se anota como inconclusa.
pub fn is_inconclusive(message: &str) -> bool {
    message.contains("superó el tiempo máximo") || message.contains("tardó demasiado") || message.contains("sin avanzar")
}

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
    if !quiet_now(pool).await.map_err(AppError::from)? {
        return Ok(false); // Hay movimiento en la tienda: se reintenta en el siguiente tick.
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
    // Un tiempo agotado se anota como inconclusa: no pinta de rojo «tu backup no sirve».
    let outcome = outcome.map_err(|m| if is_inconclusive(&m) { format!("{INCONCLUSIVE_PREFIX}{m}") } else { m });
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

async fn quiet_now(pool: &PgPool) -> Result<bool, sqlx::Error> {
    let (hour, minutes, days): (i32, Option<i64>, Option<i64>) = sqlx::query_as(
        "SELECT EXTRACT(HOUR FROM NOW() AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1))::INT,
                (SELECT (EXTRACT(EPOCH FROM NOW() - MAX(created_at)) / 60)::BIGINT FROM sales),
                (SELECT (EXTRACT(EPOCH FROM NOW() - MAX(checked_at)) / 86400)::BIGINT FROM backup_restore_checks WHERE ok)",
    )
    .fetch_one(pool)
    .await?;
    Ok(is_quiet_time(u32::try_from(hour).unwrap_or(12), minutes, days))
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
    fn de_noche_o_sin_ventas_toca_y_en_hora_de_trabajo_con_ventas_espera() {
        // Mediodía con una venta hace 5 minutos y una prueba buena de hace 7 días: espera.
        assert!(!is_quiet_time(12, Some(5), Some(7)));
        // La misma hora, pero llevan 2 horas sin vender: toca.
        assert!(is_quiet_time(12, Some(120), Some(7)));
        // De noche toca aunque acaben de vender.
        assert!(is_quiet_time(23, Some(1), Some(7)));
        assert!(is_quiet_time(3, Some(1), Some(7)));
        assert!(!is_quiet_time(6, Some(1), Some(7)));
        // Nunca vendió nada: no hay a quién molestar.
        assert!(is_quiet_time(12, None, Some(7)));
    }

    #[test]
    fn no_se_deja_sin_probar_por_mucho_tiempo_aunque_siempre_haya_movimiento() {
        assert!(!is_quiet_time(12, Some(5), Some(13)));
        assert!(is_quiet_time(12, Some(5), Some(14)));
        assert!(is_quiet_time(12, Some(5), None)); // nunca se ha hecho una buena
    }

    #[test]
    fn un_tiempo_agotado_es_inconcluso_un_archivo_malo_no() {
        assert!(is_inconclusive("pg_restore superó el tiempo máximo (30 min) y se canceló"));
        assert!(is_inconclusive("La verificación del backup (el índice) tardó demasiado"));
        assert!(!is_inconclusive("pg_restore terminó con error: archivo cortado"));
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
