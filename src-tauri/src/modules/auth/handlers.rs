//! Comandos de usuarios y sesión. El permiso de cada uno está en
//! `permissions.rs` y se comprueba antes de llegar aquí.

use serde::Deserialize;
use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;

use super::models::{AuthStatus, CreateUserDto, SessionUser, UpdateUserDto, UserSummary};
use super::service;
use super::session::AuthState;

fn text(error: AppError) -> String {
    error.to_string()
}

#[derive(Debug, Deserialize)]
pub struct SetupDto {
    pub name: String,
    pub pin: String,
}

#[derive(Debug, Deserialize)]
pub struct LoginDto {
    pub user_id: i32,
    pub pin: String,
}

#[derive(Debug, Deserialize)]
pub struct AuthorizeDto {
    pub command: String,
    pub user_id: i32,
    pub pin: String,
}

#[derive(Debug, Deserialize)]
pub struct ChangePinDto {
    pub current_pin: String,
    pub new_pin: String,
}

#[tauri::command]
pub async fn auth_status(pool: State<'_, DbPool>) -> Result<AuthStatus, String> {
    service::status(&pool, AuthState::global())
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn auth_setup(pool: State<'_, DbPool>, dto: SetupDto) -> Result<SessionUser, String> {
    service::setup_first_admin(&pool, AuthState::global(), &dto.name, &dto.pin)
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn auth_login(pool: State<'_, DbPool>, dto: LoginDto) -> Result<SessionUser, String> {
    service::login(&pool, AuthState::global(), dto.user_id, &dto.pin)
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn auth_logout(pool: State<'_, DbPool>) -> Result<(), String> {
    service::logout(&pool, AuthState::global())
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn auth_authorize(pool: State<'_, DbPool>, dto: AuthorizeDto) -> Result<(), String> {
    service::authorize(
        &pool,
        AuthState::global(),
        &dto.command,
        dto.user_id,
        &dto.pin,
    )
    .await
    .map_err(text)
}

#[tauri::command]
pub async fn auth_change_own_pin(pool: State<'_, DbPool>, dto: ChangePinDto) -> Result<(), String> {
    service::change_own_pin(&pool, AuthState::global(), &dto.current_pin, &dto.new_pin)
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn list_users(pool: State<'_, DbPool>) -> Result<Vec<UserSummary>, String> {
    service::list_users(&pool).await.map_err(text)
}

#[tauri::command]
pub async fn create_user(
    pool: State<'_, DbPool>,
    dto: CreateUserDto,
) -> Result<UserSummary, String> {
    service::create_user(&pool, AuthState::global(), dto)
        .await
        .map_err(text)
}

#[tauri::command]
pub async fn update_user(
    pool: State<'_, DbPool>,
    id: i32,
    dto: UpdateUserDto,
) -> Result<UserSummary, String> {
    service::update_user(&pool, AuthState::global(), id, dto)
        .await
        .map_err(text)
}
