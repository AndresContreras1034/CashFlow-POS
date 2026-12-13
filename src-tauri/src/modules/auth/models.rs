use serde::{Deserialize, Serialize};

/// Roles en orden creciente de privilegios: cada uno puede todo lo del anterior.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Cashier,
    Supervisor,
    Admin,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cashier => "cashier",
            Self::Supervisor => "supervisor",
            Self::Admin => "admin",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "cashier" => Some(Self::Cashier),
            "supervisor" => Some(Self::Supervisor),
            "admin" => Some(Self::Admin),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Cashier => "cajero",
            Self::Supervisor => "supervisor",
            Self::Admin => "administrador",
        }
    }
}

/// Lo que el frontend sabe de quien tiene la sesión abierta.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionUser {
    pub id: i32,
    pub name: String,
    pub role: Role,
}

/// Fila completa de `app_users` (incluye el hash: nunca sale al frontend).
#[derive(Debug, Clone)]
pub struct UserRecord {
    pub id: i32,
    pub name: String,
    pub role: Role,
    pub pin_hash: String,
    pub is_active: bool,
    pub failed_attempts: i32,
    pub locked_until: Option<chrono::DateTime<chrono::Utc>>,
}

/// Usuario tal como se lista en la pantalla de entrada y en la administración.
#[derive(Debug, Clone, Serialize)]
pub struct UserSummary {
    pub id: i32,
    pub name: String,
    pub role: Role,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthStatus {
    /// No hay ningún usuario: hay que crear el primer administrador.
    pub needs_setup: bool,
    pub user: Option<SessionUser>,
    /// Usuarios activos para elegir en la pantalla de entrada.
    pub users: Vec<UserSummary>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateUserDto {
    pub name: String,
    pub role: Role,
    pub pin: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateUserDto {
    pub name: Option<String>,
    pub role: Option<Role>,
    pub is_active: Option<bool>,
    /// Si viene, reemplaza el PIN (lo restablece un administrador).
    pub pin: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roles_are_ordered_by_privilege() {
        assert!(Role::Cashier < Role::Supervisor);
        assert!(Role::Supervisor < Role::Admin);
    }

    #[test]
    fn roles_round_trip_through_text() {
        for role in [Role::Cashier, Role::Supervisor, Role::Admin] {
            assert_eq!(Role::parse(role.as_str()), Some(role));
            assert_eq!(
                serde_json::to_string(&role).unwrap(),
                format!("\"{}\"", role.as_str())
            );
        }
        assert_eq!(Role::parse("root"), None);
    }
}
