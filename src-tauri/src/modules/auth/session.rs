//! Sesión del equipo: quién está usando la caja y qué autorización puntual
//! dejó un supervisor.
//!
//! La sesión vive en el proceso de Rust, no en el frontend: el webview no
//! puede inventarse un usuario ni un rol. Hay una sola ventana, así que una
//! sola sesión por proceso.

use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use super::models::{Role, SessionUser};
use super::permissions::{access_for, Access};

/// Cuánto dura una autorización de supervisor sin usarse.
pub const GRANT_TTL: Duration = Duration::from_secs(60);

/// Prefijos que el frontend reconoce (services/tauri.ts) para pedir entrada
/// o autorización en lugar de mostrar el error tal cual.
pub const SESSION_REQUIRED_PREFIX: &str = "SESION_REQUERIDA:";
pub const PERMISSION_REQUIRED_PREFIX: &str = "PERMISO_REQUERIDO:";

#[derive(Debug, Clone)]
struct Grant {
    command: String,
    expires_at: Instant,
}

#[derive(Debug, Default)]
struct Inner {
    user: Option<SessionUser>,
    grant: Option<Grant>,
    /// La base no tiene ningún usuario. Lo fija `auth_status` leyendo la
    /// base; nunca lo decide el frontend.
    no_users: bool,
}

#[derive(Debug, Default)]
pub struct AuthState {
    inner: Mutex<Inner>,
}

impl AuthState {
    pub fn global() -> &'static AuthState {
        static STATE: OnceLock<AuthState> = OnceLock::new();
        STATE.get_or_init(AuthState::default)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn current(&self) -> Option<SessionUser> {
        self.lock().user.clone()
    }

    pub fn sign_in(&self, user: SessionUser) {
        let mut inner = self.lock();
        inner.user = Some(user);
        inner.grant = None;
    }

    pub fn sign_out(&self) {
        let mut inner = self.lock();
        inner.user = None;
        inner.grant = None;
    }

    /// Actualiza nombre o rol si el usuario de la sesión fue editado.
    pub fn refresh(&self, user: &SessionUser) {
        let mut inner = self.lock();
        if inner
            .user
            .as_ref()
            .is_some_and(|current| current.id == user.id)
        {
            inner.user = Some(user.clone());
        }
    }

    pub fn set_no_users(&self, no_users: bool) {
        self.lock().no_users = no_users;
    }

    /// Autorización de un solo uso para `command`, válida `GRANT_TTL`.
    pub fn grant(&self, command: &str, now: Instant) {
        self.lock().grant = Some(Grant {
            command: command.to_string(),
            expires_at: now + GRANT_TTL,
        });
    }

    /// Decide si `command` puede ejecutarse ahora. Si lo permite una
    /// autorización puntual, la consume.
    pub fn check(&self, command: &str, now: Instant) -> Result<(), String> {
        let access = access_for(command);
        let Some(required) = access.required_role() else {
            return Ok(());
        };
        let mut inner = self.lock();
        if matches!(access, Access::SetupOrRole(_)) && inner.no_users {
            return Ok(());
        }
        let Some(user) = inner.user.as_ref() else {
            return Err(format!(
                "{SESSION_REQUIRED_PREFIX} Inicia sesión para continuar."
            ));
        };
        if user.role >= required {
            return Ok(());
        }
        let granted = inner
            .grant
            .as_ref()
            .is_some_and(|grant| grant.command == command && now < grant.expires_at);
        if granted {
            inner.grant = None;
            return Ok(());
        }
        Err(permission_error(required))
    }
}

pub fn permission_error(required: Role) -> String {
    format!(
        "{PERMISSION_REQUIRED_PREFIX}{}: Esta acción requiere autorización de un {}.",
        required.as_str(),
        required.label()
    )
}

/// Nombre de quien tiene la sesión, para auditoría y columnas `*_by`.
pub fn actor_name() -> Option<String> {
    AuthState::global().current().map(|user| user.name)
}

/// Reemplaza el actor que mandó el cliente por el de la sesión. El valor del
/// cliente nunca se usa: solo el backend sabe quién inició sesión.
pub fn stamp(field: &mut Option<String>) {
    *field = actor_name();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(role: Role) -> SessionUser {
        SessionUser {
            id: 1,
            name: "Ana".to_string(),
            role,
        }
    }

    #[test]
    fn public_commands_need_no_session() {
        let state = AuthState::default();
        assert!(state.check("auth_login", Instant::now()).is_ok());
    }

    #[test]
    fn private_commands_need_a_session() {
        let state = AuthState::default();
        let error = state.check("create_sale", Instant::now()).unwrap_err();
        assert!(error.starts_with(SESSION_REQUIRED_PREFIX), "{error}");
    }

    #[test]
    fn roles_inherit_lower_permissions() {
        let state = AuthState::default();
        state.sign_in(user(Role::Admin));
        let now = Instant::now();
        assert!(state.check("create_sale", now).is_ok());
        assert!(state.check("void_sale", now).is_ok());
        assert!(state.check("restore_backup", now).is_ok());
    }

    #[test]
    fn cashier_is_refused_supervisor_commands_with_a_parseable_error() {
        let state = AuthState::default();
        state.sign_in(user(Role::Cashier));
        let error = state.check("void_sale", Instant::now()).unwrap_err();
        assert!(
            error.starts_with("PERMISO_REQUERIDO:supervisor:"),
            "{error}"
        );
    }

    #[test]
    fn grant_is_single_use_and_bound_to_its_command() {
        let state = AuthState::default();
        state.sign_in(user(Role::Cashier));
        let now = Instant::now();
        state.grant("void_sale", now);

        assert!(state.check("adjust_stock", now).is_err(), "otro comando");
        assert!(state.check("void_sale", now).is_ok(), "primer uso");
        assert!(state.check("void_sale", now).is_err(), "segundo uso");
    }

    #[test]
    fn setup_commands_open_only_while_there_are_no_users() {
        let state = AuthState::default();
        let now = Instant::now();
        assert!(state.check("restore_backup", now).is_err());
        state.set_no_users(true);
        assert!(state.check("restore_backup", now).is_ok());
        assert!(
            state.check("update_settings", now).is_err(),
            "solo los de instalación"
        );
        state.set_no_users(false);
        assert!(state.check("restore_backup", now).is_err());
    }

    #[test]
    fn grant_expires() {
        let state = AuthState::default();
        state.sign_in(user(Role::Cashier));
        let now = Instant::now();
        state.grant("void_sale", now);
        assert!(state
            .check("void_sale", now + GRANT_TTL + Duration::from_secs(1))
            .is_err());
    }

    #[test]
    fn signing_out_or_in_drops_pending_grants() {
        let state = AuthState::default();
        state.sign_in(user(Role::Cashier));
        let now = Instant::now();
        state.grant("void_sale", now);
        state.sign_out();
        state.sign_in(user(Role::Cashier));
        assert!(state.check("void_sale", now).is_err());
    }

    #[test]
    fn refresh_only_touches_the_signed_in_user() {
        let state = AuthState::default();
        state.sign_in(user(Role::Cashier));
        state.refresh(&SessionUser {
            id: 2,
            name: "Otro".to_string(),
            role: Role::Admin,
        });
        assert_eq!(state.current().unwrap().role, Role::Cashier);
        state.refresh(&user(Role::Supervisor));
        assert_eq!(state.current().unwrap().role, Role::Supervisor);
    }
}
