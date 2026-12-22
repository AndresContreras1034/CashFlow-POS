use tauri::State;

use super::config::{self, IssuedCode, Mode, RelayPhone, RelayStatus, RelayTest};
use super::invitations::{self, CreatedInvitation, Invitation};
use super::sync::secret_store;
use crate::db::DbPool;
use crate::errors::app_error::AppError;

fn text(e: AppError) -> String {
    e.to_string()
}

#[tauri::command]
pub async fn relay_status(pool: State<'_, DbPool>) -> Result<RelayStatus, String> {
    config::status(&pool).await.map_err(text)
}

/// Guarda la dirección del relé (solo https).
#[tauri::command]
pub async fn relay_save_url(pool: State<'_, DbPool>, url: String) -> Result<RelayStatus, String> {
    config::save_url(&pool, &url).await.map_err(text)
}

/// Despierta el relé y comprueba que responde (y, si el PC está registrado, su estado).
#[tauri::command]
pub async fn relay_test(pool: State<'_, DbPool>, url: Option<String>) -> Result<RelayTest, String> {
    config::test_connection(&pool, secret_store(), url).await.map_err(text)
}

/// Registra este PC con el código de arranque del relé. El código no se guarda.
#[tauri::command]
pub async fn relay_enroll(pool: State<'_, DbPool>, url: String, bootstrap_code: String) -> Result<RelayStatus, String> {
    config::enroll(&pool, secret_store(), url, bootstrap_code).await.map_err(text)
}

/// Transporte: `drive` (predeterminado), `relay` o `both`.
#[tauri::command]
pub async fn relay_set_mode(pool: State<'_, DbPool>, mode: String) -> Result<RelayStatus, String> {
    let mode = Mode::parse(&mode).ok_or_else(|| "Transporte no válido".to_string())?;
    config::set_mode(&pool, mode).await.map_err(text)
}

/// Código de alta de un celular: un solo uso, caduca en minutos. Se muestra una vez.
#[tauri::command]
pub async fn relay_issue_code(pool: State<'_, DbPool>, label: Option<String>, ttl_seconds: Option<u32>) -> Result<IssuedCode, String> {
    config::issue_code(&pool, secret_store(), label, ttl_seconds).await.map_err(text)
}

#[tauri::command]
pub async fn relay_phones(pool: State<'_, DbPool>) -> Result<Vec<RelayPhone>, String> {
    config::phones(&pool, secret_store()).await.map_err(text)
}

#[tauri::command]
pub async fn relay_revoke_phone(pool: State<'_, DbPool>, device_id: String) -> Result<Vec<RelayPhone>, String> {
    config::revoke(&pool, secret_store(), device_id).await.map_err(text)
}

#[tauri::command]
pub async fn relay_rotate_keys(pool: State<'_, DbPool>) -> Result<RelayStatus, String> {
    config::rotate(&pool, secret_store()).await.map_err(text)
}

/// «Entendido» de la alerta de época distinta.
#[tauri::command]
pub async fn relay_dismiss_epoch_alert(pool: State<'_, DbPool>) -> Result<RelayStatus, String> {
    config::dismiss_epoch_alert(&pool).await.map_err(text)
}

#[tauri::command]
pub async fn relay_clear(pool: State<'_, DbPool>) -> Result<RelayStatus, String> {
    config::clear(&pool, secret_store()).await.map_err(text)
}

/// Crea el código de vinculación de un trabajador (7 días y 3 celulares si no se dice otra cosa). Se muestra una vez.
#[tauri::command]
pub async fn relay_create_invitation(
    pool: State<'_, DbPool>,
    worker_id: String,
    ttl_days: Option<u32>,
    max_uses: Option<u32>,
) -> Result<CreatedInvitation, String> {
    invitations::create(&pool, secret_store(), worker_id, ttl_days, max_uses).await.map_err(text)
}

#[tauri::command]
pub async fn relay_list_invitations(pool: State<'_, DbPool>) -> Result<Vec<Invitation>, String> {
    invitations::list(&pool, secret_store()).await.map_err(text)
}

#[tauri::command]
pub async fn relay_revoke_invitation(pool: State<'_, DbPool>, id: String) -> Result<Vec<Invitation>, String> {
    invitations::revoke(&pool, secret_store(), id).await.map_err(text)
}

/// «Entendido» del aviso de celular vinculado por invitación.
#[tauri::command]
pub async fn relay_dismiss_joined(pool: State<'_, DbPool>) -> Result<RelayStatus, String> {
    invitations::dismiss_joined(&pool).await.map_err(text)
}
