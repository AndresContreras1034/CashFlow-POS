use super::{report, sender};
use crate::db::DbPool;
use chrono::{DateTime, Utc};
use serde::Serialize;
use tauri::State;

#[derive(Debug, Serialize)]
pub struct MonitoringStatus {
    /// Este instalador trae la dirección del receptor.
    pub configured: bool,
    pub enabled: bool,
    pub last_attempt_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
}

#[tauri::command]
pub async fn get_monitoring_status(pool: State<'_, DbPool>) -> Result<MonitoringStatus, String> {
    let last = sender::last_attempt();
    Ok(MonitoringStatus {
        configured: sender::endpoint().is_some(),
        enabled: sender::is_enabled(&pool).await.map_err(|e| e.to_string())?,
        last_attempt_at: last.at,
        last_error: last.error,
    })
}

#[tauri::command]
pub async fn set_monitoring_enabled(pool: State<'_, DbPool>, enabled: bool) -> Result<(), String> {
    sqlx::query("UPDATE app_settings SET monitoring_enabled = $1 WHERE id = 1")
        .bind(enabled)
        .execute(&*pool)
        .await
        .map_err(|e| e.to_string())?;
    tracing::info!(enabled, "Monitoreo actualizado");
    Ok(())
}

/// Devuelve exactamente lo que se envía, para que el dueño lo pueda ver.
#[tauri::command]
pub async fn preview_monitoring_report(
    pool: State<'_, DbPool>,
) -> Result<report::MonitoringReport, String> {
    report::build(&pool, crate::modules::connection::embedded::is_active())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn send_monitoring_report(pool: State<'_, DbPool>) -> Result<bool, String> {
    sender::send_now(&pool).await
}
