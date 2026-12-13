use chrono::{DateTime, Utc};
use sqlx::{FromRow, PgConnection, PgPool};

use super::models::{Role, UserRecord, UserSummary};

#[derive(FromRow)]
struct UserRow {
    id: i32,
    name: String,
    role: String,
    pin_hash: String,
    is_active: bool,
    failed_attempts: i32,
    locked_until: Option<DateTime<Utc>>,
}

fn role_of(value: &str) -> Result<Role, sqlx::Error> {
    Role::parse(value)
        .ok_or_else(|| sqlx::Error::Decode(format!("rol desconocido: {value}").into()))
}

impl TryFrom<UserRow> for UserRecord {
    type Error = sqlx::Error;

    fn try_from(row: UserRow) -> Result<Self, Self::Error> {
        Ok(UserRecord {
            id: row.id,
            role: role_of(&row.role)?,
            name: row.name,
            pin_hash: row.pin_hash,
            is_active: row.is_active,
            failed_attempts: row.failed_attempts,
            locked_until: row.locked_until,
        })
    }
}

const USER_COLUMNS: &str = "id, name, role, pin_hash, is_active, failed_attempts, locked_until";

pub async fn count_users(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM app_users")
        .fetch_one(conn)
        .await
}

pub async fn count_active_admins(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM app_users WHERE role = 'admin' AND is_active")
        .fetch_one(conn)
        .await
}

pub async fn list_users(pool: &PgPool, only_active: bool) -> Result<Vec<UserSummary>, sqlx::Error> {
    let rows: Vec<(i32, String, String, bool)> = sqlx::query_as(
        "SELECT id, name, role, is_active FROM app_users
         WHERE is_active OR NOT $1
         ORDER BY is_active DESC, lower(name)",
    )
    .bind(only_active)
    .fetch_all(pool)
    .await?;
    rows.into_iter()
        .map(|(id, name, role, is_active)| {
            Ok(UserSummary {
                id,
                name,
                role: role_of(&role)?,
                is_active,
            })
        })
        .collect()
}

/// `FOR UPDATE`: login y autorización cuentan intentos fallidos sin carreras.
pub async fn find_for_update(
    conn: &mut PgConnection,
    id: i32,
) -> Result<Option<UserRecord>, sqlx::Error> {
    let row: Option<UserRow> = sqlx::query_as(&format!(
        "SELECT {USER_COLUMNS} FROM app_users WHERE id = $1 FOR UPDATE"
    ))
    .bind(id)
    .fetch_optional(conn)
    .await?;
    row.map(UserRecord::try_from).transpose()
}

pub async fn insert_user(
    conn: &mut PgConnection,
    name: &str,
    role: Role,
    pin_hash: &str,
) -> Result<UserRecord, sqlx::Error> {
    let row: UserRow = sqlx::query_as(&format!(
        "INSERT INTO app_users (name, role, pin_hash) VALUES ($1, $2, $3)
         RETURNING {USER_COLUMNS}"
    ))
    .bind(name)
    .bind(role.as_str())
    .bind(pin_hash)
    .fetch_one(conn)
    .await?;
    row.try_into()
}

pub async fn update_user(
    conn: &mut PgConnection,
    id: i32,
    name: &str,
    role: Role,
    is_active: bool,
    pin_hash: &str,
) -> Result<UserRecord, sqlx::Error> {
    let row: UserRow = sqlx::query_as(&format!(
        "UPDATE app_users
         SET name = $2, role = $3, is_active = $4, pin_hash = $5, updated_at = NOW(),
             failed_attempts = CASE WHEN pin_hash = $5 THEN failed_attempts ELSE 0 END,
             locked_until    = CASE WHEN pin_hash = $5 THEN locked_until ELSE NULL END
         WHERE id = $1
         RETURNING {USER_COLUMNS}"
    ))
    .bind(id)
    .bind(name)
    .bind(role.as_str())
    .bind(is_active)
    .bind(pin_hash)
    .fetch_one(conn)
    .await?;
    row.try_into()
}

pub async fn record_failure(
    conn: &mut PgConnection,
    id: i32,
    failed_attempts: i32,
    locked_until: Option<DateTime<Utc>>,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE app_users SET failed_attempts = $2, locked_until = $3 WHERE id = $1")
        .bind(id)
        .bind(failed_attempts)
        .bind(locked_until)
        .execute(conn)
        .await
        .map(|_| ())
}

pub async fn reset_failures(conn: &mut PgConnection, id: i32) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE app_users SET failed_attempts = 0, locked_until = NULL
         WHERE id = $1 AND (failed_attempts <> 0 OR locked_until IS NOT NULL)",
    )
    .bind(id)
    .execute(conn)
    .await
    .map(|_| ())
}
