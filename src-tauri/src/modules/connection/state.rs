use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};

/// De dónde salió la conexión con la que arrancó la app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfigSource {
    /// Variable de entorno DATABASE_URL (desarrollo, CI, instalaciones a medida).
    Environment,
    /// connection.json + credencial guardada por el asistente.
    Wizard,
    /// `.env` en la carpeta de configuración (instalaciones anteriores).
    LegacyFile,
    /// `src-tauri/.env` en compilaciones de desarrollo.
    Development,
    /// Todavía no hay conexión configurada.
    None,
}

/// Prefijo de error para el frontend: la base todavía no está lista.
pub const NOT_READY_PREFIX: &str = "BD_NO_CONFIGURADA:";

/// Comandos que funcionan sin base de datos (modo configuración).
const WITHOUT_DATABASE: &[&str] = &[
    "show_main_window",
    "db_connection_status",
    "db_test_connection",
    "db_save_connection",
    "db_create_database",
    "db_setup_embedded",
    "export_diagnostics",
];

/// Cambian la base. Sin sesión solo se permiten si nunca hubo una base
/// configurada: si la base está caída, un cajero no debe poder apuntar la
/// caja a otro servidor. Para mover una instalación ya configurada, un
/// técnico borra connection.json (ver docs/CONTINGENCIA.md).
const CHANGES_DATABASE: &[&str] = &[
    "db_save_connection",
    "db_create_database",
    "db_setup_embedded",
];

pub fn allowed_without_database(command: &str) -> bool {
    WITHOUT_DATABASE.contains(&command)
        && (!CHANGES_DATABASE.contains(&command)
            || ConnectionState::global().snapshot().1 == ConfigSource::None)
}

struct Inner {
    source: ConfigSource,
    problem: Option<String>,
}

pub struct ConnectionState {
    ready: AtomicBool,
    inner: Mutex<Inner>,
}

impl ConnectionState {
    fn new() -> Self {
        Self {
            ready: AtomicBool::new(false),
            inner: Mutex::new(Inner {
                source: ConfigSource::None,
                problem: None,
            }),
        }
    }

    pub fn global() -> &'static Self {
        static STATE: OnceLock<ConnectionState> = OnceLock::new();
        STATE.get_or_init(Self::new)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
    }

    pub fn set_source(&self, source: ConfigSource) {
        self.lock().source = source;
    }

    pub fn mark_ready(&self) {
        self.lock().problem = None;
        self.ready.store(true, Ordering::SeqCst);
    }

    pub fn mark_unavailable(&self, problem: String) {
        self.lock().problem = Some(problem);
        self.ready.store(false, Ordering::SeqCst);
    }

    pub fn snapshot(&self) -> (bool, ConfigSource, Option<String>) {
        let inner = self.lock();
        (self.is_ready(), inner.source, inner.problem.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_setup_commands_run_without_a_database() {
        assert!(allowed_without_database("db_save_connection"));
        assert!(allowed_without_database("export_diagnostics"));
        assert!(!allowed_without_database("create_sale"));
        assert!(!allowed_without_database("auth_login"));
        assert!(!allowed_without_database("restore_backup"));
    }

    #[test]
    fn state_tracks_readiness_and_problem() {
        let state = ConnectionState::new();
        assert!(!state.is_ready());
        state.set_source(ConfigSource::Wizard);
        state.mark_unavailable("sin servidor".into());
        assert_eq!(
            state.snapshot(),
            (false, ConfigSource::Wizard, Some("sin servidor".into()))
        );
        state.mark_ready();
        assert_eq!(state.snapshot(), (true, ConfigSource::Wizard, None));
    }
}
