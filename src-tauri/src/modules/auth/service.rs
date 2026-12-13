use std::time::Instant;

use chrono::{DateTime, Utc};
use serde_json::json;
use sqlx::{PgConnection, PgPool};

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};

use super::models::{
    AuthStatus, CreateUserDto, Role, SessionUser, UpdateUserDto, UserRecord, UserSummary,
};
use super::permissions::access_for;
use super::session::AuthState;
use super::{pin, repository};

/// PIN incorrectos seguidos antes de bloquear el usuario.
pub const MAX_FAILED_ATTEMPTS: i32 = 5;
/// Cuánto dura el bloqueo.
pub const LOCKOUT_MINUTES: i64 = 5;
const MAX_NAME_CHARS: usize = 60;

fn session_user(user: &UserRecord) -> SessionUser {
    SessionUser {
        id: user.id,
        name: user.name.clone(),
        role: user.role,
    }
}

fn clean_name(name: &str) -> Result<String, AppError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(AppError::validation(&format!(
            "El nombre debe tener entre 1 y {MAX_NAME_CHARS} caracteres"
        )));
    }
    Ok(name.to_string())
}

fn name_conflict(error: sqlx::Error) -> AppError {
    if error
        .as_database_error()
        .is_some_and(|database_error| database_error.is_unique_violation())
    {
        AppError::conflict("Ya existe un usuario con ese nombre")
    } else {
        AppError::from(error)
    }
}

/// Argon2 tarda decenas de ms a propósito: fuera del hilo del runtime.
async fn hash_pin(pin: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || pin::hash(&pin))
        .await
        .map_err(|error| AppError::internal(&error.to_string()))?
        .map_err(|error| AppError::internal(&error))
}

async fn pin_matches(pin: String, stored_hash: String) -> Result<bool, AppError> {
    tokio::task::spawn_blocking(move || pin::verify(&pin, &stored_hash))
        .await
        .map_err(|error| AppError::internal(&error.to_string()))
}

struct AuditEntry<'a> {
    action: &'a str,
    outcome: AuditOutcome,
    actor: Option<String>,
    user_id: Option<i32>,
    summary: String,
    changes: Option<serde_json::Value>,
    metadata: Option<serde_json::Value>,
}

async fn audit(conn: &mut PgConnection, entry: AuditEntry<'_>) -> Result<(), AppError> {
    audit_repo::insert_event(
        conn,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Auth,
            action: entry.action.to_string(),
            outcome: entry.outcome,
            actor: entry.actor,
            entity_type: Some("user".to_string()),
            entity_id: entry.user_id.map(|id| id.to_string()),
            summary: entry.summary,
            changes: entry.changes,
            metadata: entry.metadata,
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

// ============================================================
// VERIFICACIÓN DE PIN CON BLOQUEO
// ============================================================

/// Resultado de comparar el PIN. Los fallos también se guardan (y se
/// auditan): por eso el llamador hace COMMIT en ambos casos.
enum Verification {
    Ok(UserRecord),
    Rejected(AppError),
}

fn lock_message(locked_until: DateTime<Utc>, now: DateTime<Utc>) -> AppError {
    let minutes = ((locked_until - now).num_seconds() + 59) / 60;
    AppError::validation(&format!(
        "Demasiados PIN incorrectos. Este usuario queda bloqueado {} minuto{}.",
        minutes.max(1),
        if minutes > 1 { "s" } else { "" }
    ))
}

async fn verify_pin(
    conn: &mut PgConnection,
    user_id: i32,
    pin: &str,
    purpose: &str,
) -> Result<Verification, AppError> {
    let now = Utc::now();
    let Some(user) = repository::find_for_update(conn, user_id).await? else {
        return Ok(Verification::Rejected(AppError::validation(
            "El usuario no existe",
        )));
    };
    if !user.is_active {
        return Ok(Verification::Rejected(AppError::validation(
            "Este usuario está desactivado",
        )));
    }
    if let Some(locked_until) = user.locked_until.filter(|until| *until > now) {
        return Ok(Verification::Rejected(lock_message(locked_until, now)));
    }

    if pin_matches(pin.to_string(), user.pin_hash.clone()).await? {
        repository::reset_failures(conn, user.id).await?;
        return Ok(Verification::Ok(user));
    }

    // Tras un bloqueo vencido se vuelve a contar desde cero.
    let previous = if user.locked_until.is_some() {
        0
    } else {
        user.failed_attempts
    };
    let attempts = previous + 1;
    let locked_until =
        (attempts >= MAX_FAILED_ATTEMPTS).then(|| now + chrono::Duration::minutes(LOCKOUT_MINUTES));
    repository::record_failure(
        conn,
        user.id,
        if locked_until.is_some() { 0 } else { attempts },
        locked_until,
    )
    .await?;
    audit(
        conn,
        AuditEntry {
            action: "pin_rejected",
            outcome: AuditOutcome::Failure,
            actor: Some(user.name.clone()),
            user_id: Some(user.id),
            summary: format!("PIN incorrecto de {} ({purpose})", user.name),
            changes: None,
            metadata: Some(json!({
                "purpose": purpose,
                "attempt": attempts,
                "locked": locked_until.is_some(),
            })),
        },
    )
    .await?;

    let error = match locked_until {
        Some(until) => lock_message(until, now),
        None => {
            let left = MAX_FAILED_ATTEMPTS - attempts;
            AppError::validation(&format!(
                "PIN incorrecto. Te queda{} {left} intento{} antes del bloqueo.",
                if left == 1 { "" } else { "n" },
                if left == 1 { "" } else { "s" }
            ))
        }
    };
    Ok(Verification::Rejected(error))
}

// ============================================================
// SESIÓN
// ============================================================

pub async fn status(pool: &PgPool, state: &AuthState) -> Result<AuthStatus, AppError> {
    let mut conn = pool.acquire().await?;
    let needs_setup = repository::count_users(&mut conn).await? == 0;
    state.set_no_users(needs_setup);
    let users = repository::list_users(pool, true).await?;
    Ok(AuthStatus {
        needs_setup,
        user: state.current(),
        users,
    })
}

/// Solo funciona mientras no exista ningún usuario: crea el primer
/// administrador y abre su sesión.
pub async fn setup_first_admin(
    pool: &PgPool,
    state: &AuthState,
    name: &str,
    pin_value: &str,
) -> Result<SessionUser, AppError> {
    let name = clean_name(name)?;
    pin::validate(pin_value).map_err(|error| AppError::validation(&error))?;
    let pin_hash = hash_pin(pin_value.to_string()).await?;

    let mut tx = pool.begin().await?;
    // Dos arranques simultáneos no pueden crear dos "primeros" administradores.
    sqlx::query("LOCK TABLE app_users IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    if repository::count_users(&mut tx).await? > 0 {
        return Err(AppError::conflict(
            "Ya hay usuarios creados. Inicia sesión con tu PIN.",
        ));
    }
    let user = repository::insert_user(&mut tx, &name, Role::Admin, &pin_hash)
        .await
        .map_err(name_conflict)?;
    audit(
        &mut tx,
        AuditEntry {
            action: "setup_admin",
            outcome: AuditOutcome::Success,
            actor: Some(user.name.clone()),
            user_id: Some(user.id),
            summary: format!("Primer administrador creado: {}", user.name),
            changes: None,
            metadata: None,
        },
    )
    .await?;
    tx.commit().await?;

    let session = session_user(&user);
    state.set_no_users(false);
    state.sign_in(session.clone());
    Ok(session)
}

pub async fn login(
    pool: &PgPool,
    state: &AuthState,
    user_id: i32,
    pin_value: &str,
) -> Result<SessionUser, AppError> {
    let mut tx = pool.begin().await?;
    let verification = verify_pin(&mut tx, user_id, pin_value, "inicio de sesión").await?;
    let user = match verification {
        Verification::Rejected(error) => {
            tx.commit().await?;
            return Err(error);
        }
        Verification::Ok(user) => user,
    };
    audit(
        &mut tx,
        AuditEntry {
            action: "login",
            outcome: AuditOutcome::Success,
            actor: Some(user.name.clone()),
            user_id: Some(user.id),
            summary: format!("{} inició sesión", user.name),
            changes: None,
            metadata: Some(json!({ "role": user.role.as_str() })),
        },
    )
    .await?;
    tx.commit().await?;

    let session = session_user(&user);
    state.sign_in(session.clone());
    Ok(session)
}

pub async fn logout(pool: &PgPool, state: &AuthState) -> Result<(), AppError> {
    if let Some(user) = state.current() {
        let mut conn = pool.acquire().await?;
        audit(
            &mut conn,
            AuditEntry {
                action: "logout",
                outcome: AuditOutcome::Success,
                actor: Some(user.name.clone()),
                user_id: Some(user.id),
                summary: format!("{} cerró sesión", user.name),
                changes: None,
                metadata: None,
            },
        )
        .await?;
    }
    state.sign_out();
    Ok(())
}

/// Un supervisor (o administrador) autoriza UNA ejecución de `command` en la
/// sesión actual. Queda auditado quién autorizó y a quién.
pub async fn authorize(
    pool: &PgPool,
    state: &AuthState,
    command: &str,
    authorizer_id: i32,
    pin_value: &str,
) -> Result<(), AppError> {
    let Some(required) = access_for(command).required_role() else {
        return Err(AppError::validation("Esta acción no necesita autorización"));
    };
    let requested_by = state
        .current()
        .ok_or_else(|| AppError::validation("Inicia sesión para continuar."))?;

    let mut tx = pool.begin().await?;
    let authorizer = match verify_pin(&mut tx, authorizer_id, pin_value, "autorización").await? {
        Verification::Rejected(error) => {
            tx.commit().await?;
            return Err(error);
        }
        Verification::Ok(user) => user,
    };
    if authorizer.role < required {
        return Err(AppError::validation(&format!(
            "{} no puede autorizar esta acción: se necesita un {}.",
            authorizer.name,
            required.label()
        )));
    }
    audit(
        &mut tx,
        AuditEntry {
            action: "authorize",
            outcome: AuditOutcome::Success,
            actor: Some(authorizer.name.clone()),
            user_id: Some(authorizer.id),
            summary: format!(
                "{} autorizó a {} una acción de {} ({command})",
                authorizer.name,
                requested_by.name,
                required.label()
            ),
            changes: None,
            metadata: Some(json!({
                "command": command,
                "requested_by": requested_by.name,
                "requested_by_id": requested_by.id,
            })),
        },
    )
    .await?;
    tx.commit().await?;

    state.grant(command, Instant::now());
    Ok(())
}

pub async fn change_own_pin(
    pool: &PgPool,
    state: &AuthState,
    current_pin: &str,
    new_pin: &str,
) -> Result<(), AppError> {
    let me = state
        .current()
        .ok_or_else(|| AppError::validation("Inicia sesión para continuar."))?;
    pin::validate(new_pin).map_err(|error| AppError::validation(&error))?;
    let new_hash = hash_pin(new_pin.to_string()).await?;

    let mut tx = pool.begin().await?;
    let user = match verify_pin(&mut tx, me.id, current_pin, "cambio de PIN").await? {
        Verification::Rejected(error) => {
            tx.commit().await?;
            return Err(error);
        }
        Verification::Ok(user) => user,
    };
    repository::update_user(
        &mut tx,
        user.id,
        &user.name,
        user.role,
        user.is_active,
        &new_hash,
    )
    .await?;
    audit(
        &mut tx,
        AuditEntry {
            action: "change_own_pin",
            outcome: AuditOutcome::Success,
            actor: Some(user.name.clone()),
            user_id: Some(user.id),
            summary: format!("{} cambió su PIN", user.name),
            changes: None,
            metadata: None,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

// ============================================================
// ADMINISTRACIÓN DE USUARIOS
// ============================================================

pub async fn list_users(pool: &PgPool) -> Result<Vec<UserSummary>, AppError> {
    Ok(repository::list_users(pool, false).await?)
}

pub async fn create_user(
    pool: &PgPool,
    state: &AuthState,
    dto: CreateUserDto,
) -> Result<UserSummary, AppError> {
    let name = clean_name(&dto.name)?;
    pin::validate(&dto.pin).map_err(|error| AppError::validation(&error))?;
    let pin_hash = hash_pin(dto.pin).await?;

    let mut tx = pool.begin().await?;
    let user = repository::insert_user(&mut tx, &name, dto.role, &pin_hash)
        .await
        .map_err(name_conflict)?;
    audit(
        &mut tx,
        AuditEntry {
            action: "create_user",
            outcome: AuditOutcome::Success,
            actor: state.current().map(|me| me.name),
            user_id: Some(user.id),
            summary: format!("Usuario creado: {} ({})", user.name, user.role.label()),
            changes: None,
            metadata: Some(json!({ "role": user.role.as_str() })),
        },
    )
    .await?;
    tx.commit().await?;

    Ok(UserSummary {
        id: user.id,
        name: user.name,
        role: user.role,
        is_active: user.is_active,
    })
}

pub async fn update_user(
    pool: &PgPool,
    state: &AuthState,
    id: i32,
    dto: UpdateUserDto,
) -> Result<UserSummary, AppError> {
    let me = state.current();
    let new_name = dto.name.as_deref().map(clean_name).transpose()?;
    let new_hash = match dto.pin {
        Some(pin_value) => {
            pin::validate(&pin_value).map_err(|error| AppError::validation(&error))?;
            Some(hash_pin(pin_value).await?)
        }
        None => None,
    };

    let mut tx = pool.begin().await?;
    // Serializa los cambios de usuarios para que la regla del "último
    // administrador" no se salte con dos ediciones a la vez.
    sqlx::query("LOCK TABLE app_users IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let Some(before) = repository::find_for_update(&mut tx, id).await? else {
        return Err(AppError::not_found("El usuario no existe"));
    };

    let name = new_name.unwrap_or_else(|| before.name.clone());
    let role = dto.role.unwrap_or(before.role);
    let is_active = dto.is_active.unwrap_or(before.is_active);
    let pin_hash = new_hash.clone().unwrap_or_else(|| before.pin_hash.clone());

    if me.as_ref().is_some_and(|me| me.id == id) && !is_active {
        return Err(AppError::validation(
            "No puedes desactivar tu propio usuario",
        ));
    }
    let loses_admin =
        before.role == Role::Admin && before.is_active && (role != Role::Admin || !is_active);
    if loses_admin && repository::count_active_admins(&mut tx).await? <= 1 {
        return Err(AppError::validation(
            "Debe quedar al menos un administrador activo",
        ));
    }

    let after = repository::update_user(&mut tx, id, &name, role, is_active, &pin_hash)
        .await
        .map_err(name_conflict)?;

    let mut changes = serde_json::Map::new();
    if before.name != after.name {
        changes.insert(
            "name".into(),
            json!({ "from": before.name, "to": after.name }),
        );
    }
    if before.role != after.role {
        changes.insert(
            "role".into(),
            json!({ "from": before.role.as_str(), "to": after.role.as_str() }),
        );
    }
    if before.is_active != after.is_active {
        changes.insert(
            "is_active".into(),
            json!({ "from": before.is_active, "to": after.is_active }),
        );
    }
    if new_hash.is_some() {
        changes.insert("pin".into(), json!("restablecido"));
    }
    audit(
        &mut tx,
        AuditEntry {
            action: "update_user",
            outcome: AuditOutcome::Success,
            actor: me.map(|me| me.name),
            user_id: Some(after.id),
            summary: format!("Usuario modificado: {}", after.name),
            changes: Some(serde_json::Value::Object(changes)),
            metadata: None,
        },
    )
    .await?;
    tx.commit().await?;

    state.refresh(&session_user(&after));
    Ok(UserSummary {
        id: after.id,
        name: after.name,
        role: after.role,
        is_active: after.is_active,
    })
}
