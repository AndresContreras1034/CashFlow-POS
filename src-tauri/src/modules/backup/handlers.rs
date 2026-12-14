use std::path::PathBuf;

use tauri::{AppHandle, Manager, State};

use crate::db::DbPool;
use crate::errors::app_error::AppError;
use crate::modules::backup::{
    dto::{
        BackupEnvironment, BackupInspection, CreateRecipientDto, EmailTestResult, RestoreOutcome,
        SecretsStatus, UpdateBackupSettingsDto, UpdateRecipientDto,
    },
    models::{BackupDelivery, BackupKind, BackupRecipient, BackupRecord, BackupSettings},
    notify, restore, service,
    status::{self, BackupStatus},
};

pub fn default_backup_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .document_dir()
        .map(|dir| dir.join("CashFlow-Backups"))
        .map_err(|e| format!("No se pudo resolver la carpeta Documentos: {e}"))
}

async fn audit_task_change(pool: &DbPool, action: &str, summary: &str) {
    use crate::modules::audit::{
        dto::NewAuditEvent,
        models::{AuditCategory, AuditModule, AuditOutcome},
        repository as audit_repository,
    };
    let event = NewAuditEvent {
        correlation_id: None,
        category: AuditCategory::Business,
        module: AuditModule::Backup,
        action: action.to_string(),
        outcome: AuditOutcome::Success,
        actor: crate::modules::auth::session::current_actor(),
        entity_type: Some("backup_task".to_string()),
        entity_id: Some(super::task::TASK_NAME.to_string()),
        summary: summary.to_string(),
        changes: None,
        metadata: None,
        error_message: None,
    };
    let result = match pool.acquire().await {
        Ok(mut conn) => audit_repository::insert_event(&mut conn, event)
            .await
            .map(|_| ()),
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        tracing::error!(error = %error, "No se pudo auditar el cambio de la tarea de backup");
    }
}

#[tauri::command]
pub async fn get_backup_task_status() -> Result<super::task::BackupTaskStatus, String> {
    tauri::async_runtime::spawn_blocking(super::task::status)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn register_backup_task(
    pool: State<'_, DbPool>,
) -> Result<super::task::BackupTaskStatus, String> {
    let status = tauri::async_runtime::spawn_blocking(super::task::register)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e: AppError| e.to_string())?;
    audit_task_change(
        &pool,
        "task_register",
        "Se activó el backup con la app cerrada (tarea programada de Windows)",
    )
    .await;
    Ok(status)
}

#[tauri::command]
pub async fn remove_backup_task(
    pool: State<'_, DbPool>,
) -> Result<super::task::BackupTaskStatus, String> {
    let status = tauri::async_runtime::spawn_blocking(super::task::remove)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e: AppError| e.to_string())?;
    audit_task_change(
        &pool,
        "task_remove",
        "Se desactivó el backup con la app cerrada",
    )
    .await;
    Ok(status)
}

#[tauri::command]
pub async fn get_backup_status(pool: State<'_, DbPool>) -> Result<BackupStatus, String> {
    status::get(&pool)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn get_backup_settings(pool: State<'_, DbPool>) -> Result<BackupSettings, String> {
    service::get_settings(&pool)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn update_backup_settings(
    pool: State<'_, DbPool>,
    dto: UpdateBackupSettingsDto,
) -> Result<BackupSettings, String> {
    service::update_settings(&pool, dto)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn get_backup_mirror_status(
    pool: State<'_, DbPool>,
) -> Result<super::mirror::MirrorStatus, String> {
    super::mirror::status(&pool)
        .await
        .map_err(|e| AppError::from(e).to_string())
}

/// `dir` vacío o ausente desactiva la copia.
#[tauri::command]
pub async fn set_backup_mirror_dir(
    pool: State<'_, DbPool>,
    dir: Option<String>,
) -> Result<super::mirror::MirrorStatus, String> {
    let status = super::mirror::set_dir(&pool, dir)
        .await
        .map_err(|e: AppError| e.to_string())?;
    tracing::info!(
        activa = status.mirror_dir.is_some(),
        "Carpeta de copia de backups actualizada"
    );
    Ok(status)
}

#[tauri::command]
pub async fn check_backup_environment(
    app: AppHandle,
    pool: State<'_, DbPool>,
) -> Result<BackupEnvironment, String> {
    let default_dir = default_backup_dir(&app)?;
    service::check_environment(&pool, &default_dir)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn run_backup_now(
    app: AppHandle,
    pool: State<'_, DbPool>,
    actor: Option<String>,
) -> Result<BackupRecord, String> {
    let actor = crate::modules::audit::actor::declared_actor(&actor);
    let default_dir = default_backup_dir(&app)?;
    service::run_backup(&pool, &default_dir, BackupKind::Manual, actor)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn list_backup_history(
    pool: State<'_, DbPool>,
    limit: Option<i64>,
) -> Result<Vec<BackupRecord>, String> {
    service::list_history(&pool, limit)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub fn is_backup_running() -> bool {
    service::is_running()
}

#[tauri::command]
pub fn get_backup_secrets_status() -> Result<SecretsStatus, String> {
    service::secrets_status().map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn set_backup_encryption_password(
    pool: State<'_, DbPool>,
    password: Option<String>,
) -> Result<SecretsStatus, String> {
    service::set_encryption_password(&pool, password)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn set_backup_smtp_password(
    pool: State<'_, DbPool>,
    password: Option<String>,
) -> Result<SecretsStatus, String> {
    service::set_smtp_password(&pool, password)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn list_backup_recipients(
    pool: State<'_, DbPool>,
) -> Result<Vec<BackupRecipient>, String> {
    service::list_recipients(&pool)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn add_backup_recipient(
    pool: State<'_, DbPool>,
    dto: CreateRecipientDto,
) -> Result<BackupRecipient, String> {
    service::add_recipient(&pool, dto)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn update_backup_recipient(
    pool: State<'_, DbPool>,
    id: i32,
    dto: UpdateRecipientDto,
) -> Result<BackupRecipient, String> {
    service::update_recipient(&pool, id, dto)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn delete_backup_recipient(pool: State<'_, DbPool>, id: i32) -> Result<(), String> {
    service::delete_recipient(&pool, id)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn send_backup_test_email(
    pool: State<'_, DbPool>,
) -> Result<Vec<EmailTestResult>, String> {
    notify::send_test(&pool).await
}

#[tauri::command]
pub async fn list_backup_deliveries(
    pool: State<'_, DbPool>,
    limit: Option<i64>,
) -> Result<Vec<BackupDelivery>, String> {
    service::list_deliveries(&pool, limit)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn inspect_backup_file(
    pool: State<'_, DbPool>,
    path: String,
    password: Option<String>,
) -> Result<BackupInspection, String> {
    restore::inspect(&pool, PathBuf::from(path), password)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn restore_backup(
    app: AppHandle,
    pool: State<'_, DbPool>,
    path: String,
    password: Option<String>,
    actor: Option<String>,
) -> Result<RestoreOutcome, String> {
    let actor = crate::modules::audit::actor::declared_actor(&actor);
    let default_dir = default_backup_dir(&app)?;
    restore::restore(
        app,
        pool.inner().clone(),
        default_dir,
        PathBuf::from(path),
        password,
        actor,
    )
    .await
    .map_err(|e: AppError| e.to_string())
}
