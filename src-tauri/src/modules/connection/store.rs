//! connection.json + contraseña en el Administrador de credenciales.

use super::models::StoredConnection;
use keyring::{Entry, Error as KeyringError};
use std::path::{Path, PathBuf};

const SERVICE: &str = "CashFlow-POS";
const ACCOUNT: &str = "database-password";
pub const FILE_NAME: &str = "connection.json";

pub fn file_path(config_dir: &Path) -> PathBuf {
    config_dir.join(FILE_NAME)
}

pub fn load(config_dir: &Path) -> Result<Option<StoredConnection>, String> {
    let path = file_path(config_dir);
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("No se pudo leer {}: {e}", path.display()))?;
    serde_json::from_str(&raw)
        .map(Some)
        .map_err(|e| format!("{} está dañado: {e}", path.display()))
}

pub fn save(config_dir: &Path, connection: &StoredConnection) -> Result<(), String> {
    std::fs::create_dir_all(config_dir)
        .map_err(|e| format!("No se pudo crear {}: {e}", config_dir.display()))?;
    let path = file_path(config_dir);
    let temporary = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(connection).map_err(|e| e.to_string())?;
    std::fs::write(&temporary, json)
        .map_err(|e| format!("No se pudo guardar {}: {e}", path.display()))?;
    std::fs::rename(&temporary, &path)
        .map_err(|e| format!("No se pudo guardar {}: {e}", path.display()))
}

fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, ACCOUNT)
        .map_err(|e| format!("No se pudo acceder al almacén de credenciales: {e}"))
}

pub fn password() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("No se pudo leer la contraseña de la base: {e}")),
    }
}

pub fn set_password(value: Option<&str>) -> Result<(), String> {
    match value {
        Some(value) => entry()?
            .set_password(value)
            .map_err(|e| format!("No se pudo guardar la contraseña de la base: {e}")),
        None => match entry()?.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(e) => Err(format!("No se pudo borrar la contraseña de la base: {e}")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_loads_without_password() {
        let dir = std::env::temp_dir().join(format!("cashflow-conn-{}", uuid::Uuid::new_v4()));
        assert_eq!(load(&dir).unwrap(), None);
        let connection = StoredConnection {
            host: "localhost".into(),
            port: 5432,
            database: "pos_db".into(),
            username: "cashflow_pos".into(),
            embedded: false,
        };
        save(&dir, &connection).unwrap();
        assert_eq!(load(&dir).unwrap(), Some(connection));
        let raw = std::fs::read_to_string(file_path(&dir)).unwrap();
        assert!(!raw.to_lowercase().contains("password"));
        std::fs::remove_dir_all(dir).ok();
    }
}
