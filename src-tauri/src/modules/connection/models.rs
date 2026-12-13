use super::state::ConfigSource;
use serde::{Deserialize, Serialize};

/// Datos de conexión que llena el asistente.
#[derive(Debug, Clone, Deserialize)]
pub struct ConnectionForm {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    /// Vacío o ausente: PostgreSQL sin contraseña (autenticación `trust`).
    #[serde(default)]
    pub password: Option<String>,
    /// Base incluida: la app arranca y apaga el servidor (embedded.rs).
    /// El asistente nunca lo envía; lo pone db_setup_embedded.
    #[serde(default, skip_deserializing)]
    pub embedded: bool,
}

/// Lo que se guarda en connection.json. Nunca incluye la contraseña.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredConnection {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub username: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub embedded: bool,
}

impl From<&ConnectionForm> for StoredConnection {
    fn from(form: &ConnectionForm) -> Self {
        Self {
            host: form.host.trim().to_string(),
            port: form.port,
            database: form.database.trim().to_string(),
            username: form.username.trim().to_string(),
            embedded: form.embedded,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectionStatus {
    pub ready: bool,
    pub source: ConfigSource,
    /// Por qué la app está en modo configuración.
    pub problem: Option<String>,
    /// Conexión guardada por el asistente, si hay.
    pub current: Option<StoredConnection>,
    pub has_saved_password: bool,
    /// Esta instalación trae PostgreSQL: el asistente ofrece la base incluida.
    pub embedded_available: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectionTest {
    pub server_version: String,
    /// Migración más reciente aplicada en esa base (`None`: base vacía).
    pub schema_version: Option<i64>,
    /// Migración más reciente que trae esta versión de la app.
    pub app_schema_version: i64,
    /// El usuario puede crear tablas (necesario para las migraciones).
    pub can_create: bool,
}

/// Crear usuario y base con la cuenta de administrador de PostgreSQL.
/// La contraseña del administrador se usa una vez y no se guarda.
#[derive(Debug, Clone, Deserialize)]
pub struct CreateDatabaseForm {
    pub host: String,
    pub port: u16,
    pub admin_username: String,
    pub admin_password: Option<String>,
    pub database: String,
    pub username: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActivationResult {
    /// Cambió una conexión que ya funcionaba: la app se reinicia sola.
    pub restarting: bool,
    pub warnings: Vec<String>,
}
