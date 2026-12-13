//! Política de acceso a los comandos Tauri.
//!
//! Por defecto todo comando exige sesión: un comando nuevo queda protegido
//! sin tener que acordarse de anotarlo aquí. Solo se listan las excepciones.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// Sin sesión: arranque, licencia y la propia autenticación.
    Public,
    /// Sin sesión solo mientras no exista ningún usuario (instalación nueva):
    /// restaurar un backup antes de crear el administrador.
    SetupOnly,
    /// Requiere sesión iniciada.
    Authenticated,
}

pub fn access_for(command: &str) -> Access {
    match command {
        "show_main_window" | "get_license_status" | "activate_license" | "auth_status"
        | "auth_setup" | "auth_login" | "auth_logout" => Access::Public,
        "inspect_backup_file" | "restore_backup" | "is_backup_running"
        | "check_backup_environment" => Access::SetupOnly,
        _ => Access::Authenticated,
    }
}

pub const NOT_AUTHENTICATED: &str = "Sesión no iniciada. Inicia sesión para continuar.";

pub fn authorize(command: &str, has_session: bool, setup_done: bool) -> Result<(), &'static str> {
    match access_for(command) {
        Access::Public => Ok(()),
        Access::SetupOnly if !setup_done || has_session => Ok(()),
        Access::Authenticated if has_session => Ok(()),
        _ => Err(NOT_AUTHENTICATED),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_and_business_commands_require_a_session() {
        for command in ["create_sale", "void_sale", "list_audit_events", "comando_nuevo"] {
            assert_eq!(authorize(command, false, true), Err(NOT_AUTHENTICATED));
            assert_eq!(authorize(command, false, false), Err(NOT_AUTHENTICATED));
            assert_eq!(authorize(command, true, true), Ok(()));
        }
    }

    #[test]
    fn auth_and_license_commands_are_public() {
        for command in ["auth_login", "auth_setup", "auth_status", "get_license_status"] {
            assert_eq!(authorize(command, false, true), Ok(()));
        }
    }

    #[test]
    fn restore_without_session_only_before_the_first_user_exists() {
        assert_eq!(authorize("restore_backup", false, false), Ok(()));
        assert_eq!(authorize("restore_backup", false, true), Err(NOT_AUTHENTICATED));
        assert_eq!(authorize("restore_backup", true, true), Ok(()));
    }

    #[test]
    fn user_management_requires_a_session() {
        for command in [
            "auth_list_users",
            "auth_create_user",
            "auth_set_user_active",
            "auth_reset_user_password",
            "auth_change_password",
        ] {
            assert_eq!(authorize(command, false, false), Err(NOT_AUTHENTICATED));
        }
    }
}
