//! Autenticación de la aplicación de escritorio.
//!
//! - `password`: hash Argon2id y reglas de usuario/contraseña.
//! - `session`: usuario con sesión iniciada (vive en el backend, no en la UI).
//! - `throttle`: bloqueo temporal tras intentos fallidos.
//! - `gate`: qué comandos Tauri se pueden invocar sin sesión.
//!
//! Sin roles: en esta versión todos los usuarios tienen el mismo acceso.
pub mod dto;
pub mod gate;
pub mod handlers;
pub mod password;
pub mod repository;
pub mod router;
/// Vive en la raíz para que `audit` no dependa de `auth`.
pub use crate::session;
pub mod throttle;
