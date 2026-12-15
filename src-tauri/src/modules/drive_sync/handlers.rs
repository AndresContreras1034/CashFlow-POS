use tauri::{AppHandle, State};

use super::service::{self, AckResult, DriveAck, DriveFile, DriveStatus};
use crate::db::DbPool;
use crate::errors::app_error::AppError;

fn text(e: AppError) -> String {
    e.to_string()
}

#[tauri::command]
pub async fn drive_sync_status(pool: State<'_, DbPool>) -> Result<DriveStatus, String> {
    service::status(&pool).await.map_err(text)
}

/// `dir` vacío o ausente desactiva la sincronización.
#[tauri::command]
pub async fn drive_sync_set_root(pool: State<'_, DbPool>, dir: Option<String>) -> Result<DriveStatus, String> {
    service::set_root(&pool, dir).await.map_err(text)
}

/// Escanea ya (al abrir Trabajadores o pulsar Actualizar).
#[tauri::command]
pub async fn drive_sync_scan_now(app: AppHandle, pool: State<'_, DbPool>) -> Result<DriveStatus, String> {
    service::scan_once(Some(&app), &pool).await.map_err(text)
}

#[tauri::command]
pub async fn drive_sync_fetch_new(pool: State<'_, DbPool>) -> Result<Vec<DriveFile>, String> {
    service::fetch_new(&pool).await.map_err(text)
}

#[tauri::command]
pub async fn drive_sync_ack(pool: State<'_, DbPool>, acks: Vec<DriveAck>) -> Result<Vec<AckResult>, String> {
    service::ack(&pool, acks).await.map_err(text)
}
