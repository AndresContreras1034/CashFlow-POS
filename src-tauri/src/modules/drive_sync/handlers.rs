use tauri::{AppHandle, State};

use super::cleanup::{self, CleanupReport};
use super::publish::{self, PublishReport};
use super::remote_config::{self, RemoteTest};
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
    service::set_root(&pool, dir).await.map_err(text)?;
    // Al activar Drive se publican todos los trabajadores, incluidos los creados antes.
    publish::request_publish(&pool, "activación de Drive").await;
    service::status(&pool).await.map_err(text)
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

/// «Publicar ahora»: inventario y configuración hacia los celulares.
#[tauri::command]
pub async fn drive_sync_publish_now(pool: State<'_, DbPool>) -> Result<PublishReport, String> {
    publish::publish_all(&pool, "manual").await.map_err(text)
}

/// «Limpiar ahora»: borra el historial vencido de la carpeta.
#[tauri::command]
pub async fn drive_sync_cleanup_now(pool: State<'_, DbPool>) -> Result<CleanupReport, String> {
    cleanup::run(&pool).await.map_err(text)
}

/// Hora diaria de publicación (`HH:MM`) y si está activa.
#[tauri::command]
pub async fn drive_sync_set_publish_schedule(
    pool: State<'_, DbPool>,
    daily: bool,
    time: String,
) -> Result<DriveStatus, String> {
    publish::set_schedule(&pool, daily, &time).await.map_err(text)?;
    service::status(&pool).await.map_err(text)
}

/// Guarda la conexión directa con Drive: la dirección en la base y la clave
/// solo en el Administrador de credenciales de Windows. Clave vacía = conserva
/// la ya guardada. Nunca devuelve la clave.
#[tauri::command]
pub async fn drive_sync_set_remote(
    pool: State<'_, DbPool>,
    url: String,
    key: Option<String>,
) -> Result<DriveStatus, String> {
    remote_config::save(&pool, url, key).await.map_err(text)?;
    // Como al elegir carpeta: se publica a los celulares por el nuevo medio.
    publish::request_publish(&pool, "conexión directa con Drive").await;
    service::status(&pool).await.map_err(text)
}

/// Prueba la conexión con lo escrito (o con la clave guardada si va vacía) y
/// dice cuántos archivos ve en Drive.
#[tauri::command]
pub async fn drive_sync_test_remote(url: String, key: Option<String>) -> Result<RemoteTest, String> {
    remote_config::test(Some(url), key).await.map_err(text)
}

/// Quita la conexión directa (dirección y clave): vuelve a la carpeta local.
#[tauri::command]
pub async fn drive_sync_clear_remote(pool: State<'_, DbPool>) -> Result<DriveStatus, String> {
    remote_config::clear(&pool).await.map_err(text)?;
    service::status(&pool).await.map_err(text)
}
