use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

use super::session::SessionUser;

#[derive(Debug, Serialize)]
pub struct AuthStatus {
    /// No existe ningún usuario: hay que crear el administrador.
    pub setup_required: bool,
    pub user: Option<SessionUser>,
}

#[derive(Debug, Deserialize)]
pub struct SetupDto {
    pub username: String,
    pub display_name: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct LoginDto {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct ChangePasswordDto {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateUserDto {
    pub username: String,
    pub display_name: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct SetUserActiveDto {
    pub id: i32,
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct ResetPasswordDto {
    pub id: i32,
    pub new_password: String,
}

/// Fila completa; incluye el hash, así que nunca se envía al frontend.
#[derive(Debug, Clone, FromRow)]
pub struct UserRow {
    pub id: i32,
    pub username: String,
    pub display_name: String,
    pub password_hash: String,
    pub is_active: bool,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_login_at: Option<DateTime<Utc>>,
}

/// Lo que ve el frontend de un usuario: sin hash.
#[derive(Debug, Clone, Serialize)]
pub struct UserView {
    pub id: i32,
    pub username: String,
    pub display_name: String,
    pub is_active: bool,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_login_at: Option<DateTime<Utc>>,
}

impl From<UserRow> for UserView {
    fn from(row: UserRow) -> Self {
        Self {
            id: row.id,
            username: row.username,
            display_name: row.display_name,
            is_active: row.is_active,
            created_by: row.created_by,
            created_at: row.created_at,
            last_login_at: row.last_login_at,
        }
    }
}

impl From<&UserRow> for SessionUser {
    fn from(row: &UserRow) -> Self {
        Self {
            id: row.id,
            username: row.username.clone(),
            display_name: row.display_name.clone(),
        }
    }
}
