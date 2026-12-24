//! ADM-22: «celular sin señal desde…». Dice qué trabajadores con ruta no han mandado nada al PC
//! (jornada recibida o resultado de entrega) en las últimas N horas. SOLO LECTURA.
//!
//! «Señal» = lo único que el PC recibe de un celular: jornadas importadas (`workday_sales_imports`) y
//! resultados de entrega (`delivery_results`). Un celular que sigue trabajando pero aún no cerró
//! jornada también aparece: es un AVISO para llamar, no una falla. Quien tiene ausencia registrada hoy
//! no se avisa.

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;

pub const DEFAULT_HOURS: i64 = 48;
pub const MAX_HOURS: i64 = 24 * 30;

#[derive(Debug, Clone, Serialize, sqlx::FromRow, PartialEq, Eq)]
pub struct SilentWorker {
    pub worker_id: String,
    pub name: String,
    /// Tiendas de ruta que atiende.
    pub stores: i64,
    /// Última señal recibida; `None` = nunca ha mandado nada.
    pub last_signal_at: Option<DateTime<Utc>>,
    /// Horas desde la última señal (`None` si nunca).
    pub hours_silent: Option<i64>,
}

/// Trabajadores activos con tiendas asignadas, sin ausencia hoy y sin señal en `hours` horas.
/// Primero los que nunca mandaron nada, luego los más antiguos.
pub async fn list_silent(pool: &PgPool, hours: i64) -> Result<Vec<SilentWorker>, AppError> {
    let hours = hours.clamp(1, MAX_HOURS);
    Ok(sqlx::query_as::<_, SilentWorker>(
        "SELECT w.id AS worker_id, w.name, s.stores, s.last_signal_at,
                (EXTRACT(EPOCH FROM (NOW() - s.last_signal_at)) / 3600)::BIGINT AS hours_silent
           FROM field_workers w
           CROSS JOIN LATERAL (
                SELECT (SELECT COUNT(*) FROM route_assignments r WHERE r.worker_id = w.id)::BIGINT AS stores,
                       GREATEST(
                           (SELECT MAX(i.created_at) FROM workday_sales_imports i WHERE i.worker_id = w.id),
                           (SELECT MAX(d.received_at) FROM delivery_results d WHERE d.worker_id = w.id)
                       ) AS last_signal_at) s
          WHERE w.is_active AND s.stores > 0
            AND NOT EXISTS (SELECT 1 FROM field_absences a
                             WHERE a.worker_id = w.id
                               AND a.day = (NOW() AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1))::DATE)
            AND (s.last_signal_at IS NULL OR s.last_signal_at < NOW() - make_interval(hours => $1::int))
          ORDER BY s.last_signal_at NULLS FIRST, w.name",
    )
    .bind(hours as i32)
    .fetch_all(pool)
    .await?)
}

/// Trabajadores sin señal desde hace `hours` horas (por defecto 48). Solo lectura.
#[tauri::command]
pub async fn list_silent_workers(pool: State<'_, DbPool>, hours: Option<i64>) -> Result<Vec<SilentWorker>, String> {
    list_silent(&pool, hours.unwrap_or(DEFAULT_HOURS)).await.map_err(|e| e.to_string())
}
