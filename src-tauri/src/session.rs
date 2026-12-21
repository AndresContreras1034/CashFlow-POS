//! Sesión del usuario actual.
//!
//! La app de escritorio tiene una sola ventana y una sola persona frente a
//! ella, así que la sesión es global al proceso. Se guarda aquí, en Rust:
//! el frontend no puede fabricarla ni cambiar a nombre de quién quedan las
//! acciones.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::RwLock;

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionUser {
    pub id: i32,
    pub username: String,
    pub display_name: String,
}

static SESSION: RwLock<Option<SessionUser>> = RwLock::new(None);

/// `true` cuando ya existe al menos un usuario. Mientras sea `false` la app
/// está en configuración inicial. Se refresca desde la BD en `auth_status`
/// y al crear el primer usuario.
static SETUP_DONE: AtomicBool = AtomicBool::new(false);

pub fn current() -> Option<SessionUser> {
    match SESSION.read() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

pub fn set(user: SessionUser) {
    match SESSION.write() {
        Ok(mut guard) => *guard = Some(user),
        Err(poisoned) => *poisoned.into_inner() = Some(user),
    }
}

pub fn clear() {
    match SESSION.write() {
        Ok(mut guard) => *guard = None,
        Err(poisoned) => *poisoned.into_inner() = None,
    }
}

/// Nombre con el que quedan registradas las acciones: el usuario de la sesión.
pub fn current_actor() -> Option<String> {
    current().map(|user| user.username)
}

pub fn is_setup_done() -> bool {
    SETUP_DONE.load(Ordering::SeqCst)
}

pub fn set_setup_done(done: bool) {
    SETUP_DONE.store(done, Ordering::SeqCst);
}
