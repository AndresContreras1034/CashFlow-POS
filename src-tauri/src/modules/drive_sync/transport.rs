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

/// El script contesta «No existe …» cuando falta un archivo; cualquier otro fallo
/// (red, clave, respuesta rara) no dice nada sobre si el archivo está o no.
pub fn is_missing(error: &AppError) -> bool {
    error.to_string().contains("No existe")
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
    fn write(&self, relative_path: &str, bytes: &[u8]) -> Result<(), AppError>;
    /// Copia, verifica el SHA-256 y solo entonces borra el origen. Si la
    /// copia falla, el origen no se toca.
    fn move_verified(&self, from: &str, to: &str) -> Result<(), AppError>;
    /// Borra un archivo (limpieza del historial).
    fn remove(&self, relative_path: &str) -> Result<(), AppError>;
}
