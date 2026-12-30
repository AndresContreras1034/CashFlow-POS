//! Comandos de autenticación y gestión de usuarios.
//!
//! Cada comando delega en una función `async` que recibe `&PgPool`, para
//! poder probarla sin Tauri.
use std::time::Instant;

use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool};
use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};

use super::dto::{
    AuthStatus, ChangePasswordDto, CreateUserDto, LoginDto, ResetPasswordDto, SetUserActiveDto,
    SetupDto, UserRow, UserView,
};
use super::password::{
    hash_password, normalize_display_name, normalize_username, validate_new_password,
    verify_against_dummy, verify_password,
};
use super::repository;
use super::session::{self, SessionUser};
use super::throttle::with_throttle;

const INVALID_CREDENTIALS: &str = "Usuario o contraseña incorrectos";

// ============================================================
// Utilidades
// ============================================================

fn auth_event(
    action: &str,
    outcome: AuditOutcome,
    actor: Option<String>,
    entity_id: Option<i32>,
    summary: String,
    metadata: Option<Value>,
) -> NewAuditEvent {
    NewAuditEvent {
        correlation_id: None,
        category: AuditCategory::Business,
        module: AuditModule::Auth,
        action: action.to_string(),
        outcome,
        actor,
        entity_type: entity_id.map(|_| "app_user".to_string()),
        entity_id: entity_id.map(|id| id.to_string()),
        summary,
        changes: None,
        metadata,
        error_message: None,
    }
}

/// Evento que debe quedar aunque la operación falle: conexión aparte.
async fn audit_standalone(pool: &PgPool, event: NewAuditEvent) {
    let result = match pool.acquire().await {
        Ok(mut conn) => audit_repository::insert_event(&mut conn, event)
            .await
            .map(|_| ()),
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        tracing::error!(error = %error, "No se pudo registrar el evento de autenticación");
    }
}

async fn hash_blocking(password: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|error| AppError::internal(&format!("Tarea de cifrado interrumpida: {error}")))?
}

async fn verify_blocking(password: String, hash: String) -> Result<bool, AppError> {
    tokio::task::spawn_blocking(move || verify_password(&password, &hash))
        .await
        .map_err(|error| {
            AppError::internal(&format!("Tarea de verificación interrumpida: {error}"))
        })
}

fn require_session() -> Result<SessionUser, AppError> {
    session::current().ok_or_else(|| AppError::validation(super::gate::NOT_AUTHENTICATED))
}

fn map_unique_username(error: sqlx::Error) -> AppError {
    if error
        .as_database_error()
        .is_some_and(|database_error| database_error.is_unique_violation())
    {
        AppError::conflict("Ya existe un usuario con ese nombre de usuario")
    } else {
        AppError::from(error)
    }
}

async fn lock_users(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('cashflow.app_users', 0))")
        .execute(conn)
        .await
        .map(|_| ())
}

fn to_string(error: AppError) -> String {
    error.to_string()
}

// ============================================================
// Estado, configuración inicial, login y logout
// ============================================================

pub async fn status(pool: &PgPool) -> Result<AuthStatus, AppError> {
    let users = repository::count_users(pool).await?;
    session::set_setup_done(users > 0);

    // La sesión debe seguir apuntando a un usuario activo: tras restaurar un
    // backup o desactivar al usuario, se cierra.
    if let Some(current) = session::current() {
        let mut conn = pool.acquire().await?;
        let still_valid = repository::find_by_id(&mut conn, current.id)
            .await?
            .is_some_and(|row| row.is_active && row.username == current.username);
        if !still_valid {
            session::clear();
        }
    }

    Ok(AuthStatus {
        setup_required: users == 0,
        user: session::current(),
    })
}

pub async fn setup(pool: &PgPool, dto: SetupDto) -> Result<SessionUser, AppError> {
    let username = normalize_username(&dto.username)?;
    let display_name = normalize_display_name(&dto.display_name)?;
    validate_new_password(&dto.password)?;
    let password_hash = hash_blocking(dto.password).await?;

    let mut tx = pool.begin().await?;
    lock_users(&mut tx).await?;
    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_users")
        .fetch_one(&mut *tx)
        .await?;
    if existing > 0 {
        session::set_setup_done(true);
        return Err(AppError::conflict(
            "La configuración inicial ya se hizo. Inicia sesión con un usuario existente.",
        ));
    }

    let row = repository::insert_user(&mut tx, &username, &display_name, &password_hash, None)
        .await
        .map_err(map_unique_username)?;
    audit_repository::insert_event(
        &mut tx,
        auth_event(
            "setup_admin",
            AuditOutcome::Success,
            Some(row.username.clone()),
            Some(row.id),
            format!(
                "Configuración inicial: se creó el administrador «{}»",
                row.username
            ),
            None,
        ),
    )
    .await?;
    tx.commit().await?;

    session::set_setup_done(true);
    let user = SessionUser::from(&row);
    session::set(user.clone());
    tracing::info!(user = %user.username, "Configuración inicial: administrador creado y sesión iniciada");
    Ok(user)
}

/// Base sin usuarios: crea «admin» con clave «admin», para entrar sin pasos previos.
pub async fn ensure_default_admin(pool: &PgPool) -> Result<(), AppError> {
    if repository::count_users(pool).await? > 0 {
        return Ok(());
    }
    let password_hash = hash_blocking("admin".to_string()).await?;
    let mut tx = pool.begin().await?;
    lock_users(&mut tx).await?;
    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_users")
        .fetch_one(&mut *tx)
        .await?;
    if existing == 0 {
        repository::insert_user(&mut tx, "admin", "Administrador", &password_hash, None)
            .await
            .map_err(map_unique_username)?;
    }
    tx.commit().await?;
    Ok(())
}

/// Texto y detalle de la auditoría de un inicio de sesión fallido. Un usuario inexistente no se nombra.
fn failed_login_record(known: bool, username: &str, reason: &str, locked: bool) -> (String, Value) {
    if known {
        (
            format!("Intento de inicio de sesión fallido para «{username}»"),
            json!({ "username": username, "reason": reason, "locked": locked }),
        )
    } else {
        (
            "Intento de inicio de sesión fallido con un usuario que no existe".to_string(),
            json!({ "reason": reason, "typed_length": username.chars().count(), "locked": locked }),
        )
    }
}

pub async fn login(pool: &PgPool, dto: LoginDto) -> Result<SessionUser, AppError> {
    let username = dto.username.trim().to_lowercase();
    if username.is_empty() || dto.password.is_empty() {
        return Err(AppError::validation("Escribe el usuario y la contraseña"));
    }

    if let Err(seconds) = with_throttle(|throttle| throttle.check(&username, Instant::now())) {
        let minutes = seconds.div_ceil(60);
        return Err(AppError::validation(&format!(
            "Demasiados intentos fallidos. Espera {minutes} minuto(s) y vuelve a intentarlo."
        )));
    }

    let row = repository::find_by_username(pool, &username).await?;
    let password_ok = match &row {
        Some(row) => verify_blocking(dto.password, row.password_hash.clone()).await?,
        None => {
            let password = dto.password;
            let _ = tokio::task::spawn_blocking(move || verify_against_dummy(&password)).await;
            false
        }
    };

    let user = match row {
        Some(row) if password_ok && row.is_active => row,
        other => {
            let locked =
                with_throttle(|throttle| throttle.record_failure(&username, Instant::now()));
            // Si el usuario NO existe, lo escrito puede ser una contraseña tecleada en el campo equivocado:
            // no se guarda ni en el log ni en la auditoría (que viaja en los respaldos), solo su largo.
            let known = other.is_some();
            if known {
                tracing::warn!(user = %username, locked, "Inicio de sesión fallido");
            } else {
                tracing::warn!(locked, "Inicio de sesión fallido con un usuario que no existe");
            }
            let reason = match &other {
                None => "unknown_user",
                Some(row) if !row.is_active && password_ok => "inactive_user",
                Some(_) => "wrong_password",
            };
            let (summary, metadata) = failed_login_record(known, &username, reason, locked);
            audit_standalone(
                pool,
                auth_event(
                    "login",
                    AuditOutcome::Failure,
                    None,
                    other.as_ref().map(|row| row.id),
                    summary,
                    Some(metadata),
                ),
            )
            .await;
            return Err(AppError::validation(INVALID_CREDENTIALS));
        }
    };

    with_throttle(|throttle| throttle.record_success(&username));
    repository::touch_last_login(pool, user.id).await?;
    let session_user = SessionUser::from(&user);
    session::set(session_user.clone());
    session::set_setup_done(true);
    tracing::info!(user = %user.username, "Sesión iniciada");
    audit_standalone(
        pool,
        auth_event(
            "login",
            AuditOutcome::Success,
            Some(user.username.clone()),
            Some(user.id),
            format!("«{}» inició sesión", user.username),
            None,
        ),
    )
    .await;
    Ok(session_user)
}

pub async fn logout(pool: &PgPool) {
    if let Some(user) = session::current() {
        session::clear();
        tracing::info!(user = %user.username, "Sesión cerrada");
        audit_standalone(
            pool,
            auth_event(
                "logout",
                AuditOutcome::Success,
                Some(user.username.clone()),
                Some(user.id),
                format!("«{}» cerró sesión", user.username),
                None,
            ),
        )
        .await;
    }
}

// ============================================================
// Contraseña propia
// ============================================================

pub async fn change_password(pool: &PgPool, dto: ChangePasswordDto) -> Result<(), AppError> {
    let current = require_session()?;
    validate_new_password(&dto.new_password)?;
    if dto.new_password == dto.current_password {
        return Err(AppError::validation(
            "La contraseña nueva debe ser distinta de la actual",
        ));
    }

    let mut tx = pool.begin().await?;
    let row = repository::find_by_id_for_update(&mut tx, current.id)
        .await?
        .ok_or_else(|| AppError::not_found("Usuario no encontrado"))?;
    if !verify_blocking(dto.current_password, row.password_hash.clone()).await? {
        return Err(AppError::validation("La contraseña actual no es correcta"));
    }
    let new_hash = hash_blocking(dto.new_password).await?;
    repository::update_password(&mut tx, row.id, &new_hash).await?;
    audit_repository::insert_event(
        &mut tx,
        auth_event(
            "change_password",
            AuditOutcome::Success,
            Some(current.username.clone()),
            Some(row.id),
            format!("«{}» cambió su contraseña", current.username),
            None,
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

// ============================================================
// Gestión de usuarios
// ============================================================

pub async fn list_users(pool: &PgPool) -> Result<Vec<UserView>, AppError> {
    require_session()?;
    Ok(repository::list_users(pool)
        .await?
        .into_iter()
        .map(UserView::from)
        .collect())
}

pub async fn create_user(pool: &PgPool, dto: CreateUserDto) -> Result<UserView, AppError> {
    let current = require_session()?;
    let username = normalize_username(&dto.username)?;
    let display_name = normalize_display_name(&dto.display_name)?;
    validate_new_password(&dto.password)?;
    let password_hash = hash_blocking(dto.password).await?;

    let mut tx = pool.begin().await?;
    let row = repository::insert_user(
        &mut tx,
        &username,
        &display_name,
        &password_hash,
        Some(&current.username),
    )
    .await
    .map_err(map_unique_username)?;
    audit_repository::insert_event(
        &mut tx,
        auth_event(
            "create_user",
            AuditOutcome::Success,
            Some(current.username.clone()),
            Some(row.id),
            format!(
                "Se creó el usuario «{}» ({})",
                row.username, row.display_name
            ),
            None,
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(UserView::from(row))
}

pub async fn set_user_active(pool: &PgPool, dto: SetUserActiveDto) -> Result<UserView, AppError> {
    let current = require_session()?;
    if dto.id == current.id && !dto.is_active {
        return Err(AppError::validation(
            "No puedes desactivar tu propio usuario",
        ));
    }

    let mut tx = pool.begin().await?;
    lock_users(&mut tx).await?;
    let before: UserRow = repository::find_by_id_for_update(&mut tx, dto.id)
        .await?
        .ok_or_else(|| AppError::not_found("Usuario no encontrado"))?;
    if before.is_active == dto.is_active {
        return Ok(UserView::from(before));
    }
    let row = repository::set_active(&mut tx, dto.id, dto.is_active).await?;
    if repository::count_active_users(&mut tx).await? == 0 {
        return Err(AppError::validation(
            "Debe quedar al menos un usuario activo",
        ));
    }
    let verb = if dto.is_active {
        "reactivó"
    } else {
        "desactivó"
    };
    audit_repository::insert_event(
        &mut tx,
        auth_event(
            if dto.is_active {
                "activate_user"
            } else {
                "deactivate_user"
            },
            AuditOutcome::Success,
            Some(current.username.clone()),
            Some(row.id),
            format!("Se {verb} el usuario «{}»", row.username),
            None,
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(UserView::from(row))
}

pub async fn reset_user_password(pool: &PgPool, dto: ResetPasswordDto) -> Result<(), AppError> {
    let current = require_session()?;
    if dto.id == current.id {
        return Err(AppError::validation(
            "Para tu propia contraseña usa «Cambiar mi contraseña»",
        ));
    }
    validate_new_password(&dto.new_password)?;
    let new_hash = hash_blocking(dto.new_password).await?;

    let mut tx = pool.begin().await?;
    let row = repository::find_by_id_for_update(&mut tx, dto.id)
        .await?
        .ok_or_else(|| AppError::not_found("Usuario no encontrado"))?;
    repository::update_password(&mut tx, row.id, &new_hash).await?;
    audit_repository::insert_event(
        &mut tx,
        auth_event(
            "reset_password",
            AuditOutcome::Success,
            Some(current.username.clone()),
            Some(row.id),
            format!("Se restableció la contraseña de «{}»", row.username),
            None,
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Actor que figura en la auditoría cuando se recupera el acceso desde el equipo.
pub const LOCAL_RECOVERY_ACTOR: &str = "recuperacion-local";

/// Recuperación de acceso sin sesión, desde la línea de comandos del propio
/// equipo (`--recover-access`): pone una contraseña nueva al usuario y lo
/// reactiva si estaba desactivado. Quien llega aquí ya tiene la configuración
/// del equipo (y por tanto la base); queda en la auditoría.
pub async fn recover_access(
    pool: &PgPool,
    username: &str,
    new_password: String,
) -> Result<String, AppError> {
    let username = normalize_username(username)?;
    validate_new_password(&new_password)?;
    let Some(user) = repository::find_by_username(pool, &username).await? else {
        let known: Vec<String> = repository::list_users(pool)
            .await?
            .into_iter()
            .map(|row| row.username)
            .collect();
        return Err(AppError::not_found(&if known.is_empty() {
            "No hay usuarios todavía: abre la app y crea el administrador.".to_string()
        } else {
            format!(
                "No existe el usuario «{username}». Usuarios: {}",
                known.join(", ")
            )
        }));
    };
    let new_hash = hash_blocking(new_password).await?;

    let mut tx = pool.begin().await?;
    let row = repository::find_by_id_for_update(&mut tx, user.id)
        .await?
        .ok_or_else(|| AppError::not_found("Usuario no encontrado"))?;
    repository::update_password(&mut tx, row.id, &new_hash).await?;
    let reactivated = !row.is_active;
    if reactivated {
        repository::set_active(&mut tx, row.id, true).await?;
    }
    audit_repository::insert_event(
        &mut tx,
        auth_event(
            "recover_access",
            AuditOutcome::Success,
            Some(LOCAL_RECOVERY_ACTOR.to_string()),
            Some(row.id),
            format!(
                "Se recuperó el acceso de «{}» desde el equipo{}",
                row.username,
                if reactivated { " y se reactivó" } else { "" }
            ),
            Some(json!({ "reactivated": reactivated })),
        ),
    )
    .await?;
    tx.commit().await?;
    tracing::warn!(user = %row.username, reactivated, "Acceso recuperado desde la línea de comandos");
    Ok(row.username)
}

// ============================================================
// Comandos Tauri
// ============================================================

#[tauri::command]
pub async fn auth_status(pool: State<'_, DbPool>) -> Result<AuthStatus, String> {
    status(&pool).await.map_err(to_string)
}

#[tauri::command]
pub async fn auth_setup(pool: State<'_, DbPool>, dto: SetupDto) -> Result<SessionUser, String> {
    setup(&pool, dto).await.map_err(to_string)
}

#[tauri::command]
pub async fn auth_login(pool: State<'_, DbPool>, dto: LoginDto) -> Result<SessionUser, String> {
    login(&pool, dto).await.map_err(to_string)
}

#[tauri::command]
pub async fn auth_logout(pool: State<'_, DbPool>) -> Result<(), String> {
    logout(&pool).await;
    Ok(())
}

#[tauri::command]
pub async fn auth_change_password(
    pool: State<'_, DbPool>,
    dto: ChangePasswordDto,
) -> Result<(), String> {
    change_password(&pool, dto).await.map_err(to_string)
}

#[tauri::command]
pub async fn auth_list_users(pool: State<'_, DbPool>) -> Result<Vec<UserView>, String> {
    list_users(&pool).await.map_err(to_string)
}

#[tauri::command]
pub async fn auth_create_user(
    pool: State<'_, DbPool>,
    dto: CreateUserDto,
) -> Result<UserView, String> {
    create_user(&pool, dto).await.map_err(to_string)
}

#[tauri::command]
pub async fn auth_set_user_active(
    pool: State<'_, DbPool>,
    dto: SetUserActiveDto,
) -> Result<UserView, String> {
    set_user_active(&pool, dto).await.map_err(to_string)
}

#[tauri::command]
pub async fn auth_reset_user_password(
    pool: State<'_, DbPool>,
    dto: ResetPasswordDto,
) -> Result<(), String> {
    reset_user_password(&pool, dto).await.map_err(to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_login_never_records_text_typed_for_an_unknown_user() {
        let (summary, metadata) = failed_login_record(false, "MiClaveSecreta123", "unknown_user", false);
        assert!(!summary.contains("MiClave"), "{summary}");
        assert!(!metadata.to_string().contains("MiClave"), "{metadata}");
        assert_eq!(metadata["typed_length"], 17);
        let (summary, metadata) = failed_login_record(true, "ana", "wrong_password", true);
        assert!(summary.contains("«ana»"));
        assert_eq!(metadata["username"], "ana");
        assert_eq!(metadata["locked"], true);
    }
}
