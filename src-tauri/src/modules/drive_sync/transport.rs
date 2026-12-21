//! Abstracción del medio por el que llegan los archivos. Hoy solo existe la
//! carpeta local; otro transporte (p. ej. API de Drive) implementaría lo mismo.

use crate::errors::app_error::AppError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteEntry {
    /// Ruta relativa a la raíz, con `/` como separador.
    pub relative_path: String,
    pub size: u64,
    pub modified_ms: i64,
    /// El contenido está solo en la nube (no descargado todavía).
    pub online_only: bool,
}

pub trait SyncTransport: Send + Sync {
    /// Archivos (recursivo) bajo `prefix`.
    fn list(&self, prefix: &str) -> Result<Vec<RemoteEntry>, AppError>;
    fn read(&self, relative_path: &str) -> Result<Vec<u8>, AppError>;
    fn write(&self, relative_path: &str, bytes: &[u8]) -> Result<(), AppError>;
    /// Copia, verifica el SHA-256 y solo entonces borra el origen. Si la
    /// copia falla, el origen no se toca.
    fn move_verified(&self, from: &str, to: &str) -> Result<(), AppError>;
    /// Borra un archivo (limpieza del historial).
    fn remove(&self, relative_path: &str) -> Result<(), AppError>;
    /// Si un archivo nunca se ve a medias (el script lo escribe de una vez), no hace
    /// falta esperar dos revisiones iguales antes de leerlo. Una carpeta de Drive
    /// para escritorio sí puede mostrarlo a medio copiar.
    fn writes_are_atomic(&self) -> bool {
        false
    }
}
