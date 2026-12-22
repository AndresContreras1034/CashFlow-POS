//! Abstracción del medio por el que llegan los archivos. Hoy el único medio es
//! la conexión directa con el script de Drive (`remote.rs`).

use sha2::{Digest, Sha256};

use crate::errors::app_error::AppError;

/// Corre una llamada bloqueante (HTTPS al script) en un hilo aparte: hacerlo en
/// el hilo async congelaría las demás tareas de la app.
pub async fn blocking<T, F>(work: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Internal(format!("Tarea de archivos interrumpida: {e}")))?
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteEntry {
    /// Ruta relativa a la raíz, con `/` como separador.
    pub relative_path: String,
    pub size: u64,
    pub modified_ms: i64,
}

pub trait SyncTransport: Send + Sync {
    /// Archivos (recursivo) bajo `prefix`.
    fn list(&self, prefix: &str) -> Result<Vec<RemoteEntry>, AppError>;
    fn read(&self, relative_path: &str) -> Result<Vec<u8>, AppError>;
    /// Lee varios archivos; el resultado va en el mismo orden. Una conexión puede juntarlos en
    /// una sola llamada; por defecto se leen de uno en uno.
    fn read_many(&self, paths: &[String]) -> Vec<Result<Vec<u8>, AppError>> {
        paths.iter().map(|path| self.read(path)).collect()
    }
    /// Lista varias carpetas; el resultado va en el mismo orden. Una conexión puede juntarlas en
    /// una sola llamada; por defecto se piden de una en una.
    fn list_many(&self, prefixes: &[String]) -> Vec<Result<Vec<RemoteEntry>, AppError>> {
        prefixes.iter().map(|prefix| self.list(prefix)).collect()
    }
    fn write(&self, relative_path: &str, bytes: &[u8]) -> Result<(), AppError>;
    /// Escribe varios archivos (reemplazando); el resultado va en el mismo orden. Por defecto de uno
    /// en uno.
    fn write_many(&self, files: &[(String, Vec<u8>)]) -> Vec<Result<(), AppError>> {
        files.iter().map(|(path, bytes)| self.write(path, bytes)).collect()
    }
    /// Borra varios archivos; el resultado va en el mismo orden. Por defecto de uno en uno.
    fn remove_many(&self, paths: &[String]) -> Vec<Result<(), AppError>> {
        paths.iter().map(|path| self.remove(path)).collect()
    }
    /// Como `move_verified` para varios pares (origen, destino); el resultado va en el mismo orden.
    fn move_verified_many(&self, moves: &[(String, String)]) -> Vec<Result<(), AppError>> {
        moves.iter().map(|(from, to)| self.move_verified(from, to)).collect()
    }
    /// Copia, verifica el SHA-256 y solo entonces borra el origen. Si la
    /// copia falla, el origen no se toca.
    fn move_verified(&self, from: &str, to: &str) -> Result<(), AppError>;
    /// Borra un archivo (limpieza del historial).
    fn remove(&self, relative_path: &str) -> Result<(), AppError>;
}
