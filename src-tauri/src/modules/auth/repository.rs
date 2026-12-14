use sqlx::{PgConnection, PgPool};

use super::dto::UserRow;

const COLUMNS: &str = "id, username, display_name, password_hash, is_active, created_by, \
                       created_at, last_login_at";

pub async fn count_users(pool: &PgPool) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM app_users")
        .fetch_one(pool)
        .await
}

pub async fn count_active_users(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*) FROM app_users WHERE is_active")
        .fetch_one(conn)
        .await
}

pub async fn find_by_username(
    pool: &PgPool,
    username: &str,
) -> Result<Option<UserRow>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM app_users WHERE username = $1"
    ))
    .bind(username)
    .fetch_optional(pool)
    .await
}

pub async fn find_by_id(conn: &mut PgConnection, id: i32) -> Result<Option<UserRow>, sqlx::Error> {
    sqlx::query_as(&format!("SELECT {COLUMNS} FROM app_users WHERE id = $1"))
        .bind(id)
        .fetch_optional(conn)
        .await
}

pub async fn find_by_id_for_update(
    conn: &mut PgConnection,
    id: i32,
) -> Result<Option<UserRow>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM app_users WHERE id = $1 FOR UPDATE"
    ))
    .bind(id)
    .fetch_optional(conn)
    .await
}

pub async fn list_users(pool: &PgPool) -> Result<Vec<UserRow>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM app_users ORDER BY is_active DESC, username"
    ))
    .fetch_all(pool)
    .await
}

pub async fn insert_user(
    conn: &mut PgConnection,
    username: &str,
    display_name: &str,
    password_hash: &str,
    created_by: Option<&str>,
) -> Result<UserRow, sqlx::Error> {
    sqlx::query_as(&format!(
        "INSERT INTO app_users (username, display_name, password_hash, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING {COLUMNS}"
    ))
    .bind(username)
    .bind(display_name)
    .bind(password_hash)
    .bind(created_by)
    .fetch_one(conn)
    .await
}

pub async fn update_password(
    conn: &mut PgConnection,
    id: i32,
    password_hash: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE app_users SET password_hash = $1, updated_at = NOW() WHERE id = $2")
        .bind(password_hash)
        .bind(id)
        .execute(conn)
        .await
        .map(|_| ())
}

pub async fn set_active(
    conn: &mut PgConnection,
    id: i32,
    is_active: bool,
) -> Result<UserRow, sqlx::Error> {
    sqlx::query_as(&format!(
        "UPDATE app_users SET is_active = $1, updated_at = NOW() WHERE id = $2
         RETURNING {COLUMNS}"
    ))
    .bind(is_active)
    .bind(id)
    .fetch_one(conn)
    .await
}

pub async fn touch_last_login(pool: &PgPool, id: i32) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE app_users SET last_login_at = NOW() WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await
        .map(|_| ())
}
