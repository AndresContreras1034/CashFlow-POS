//! Sincronización por carpeta sincronizada de Google Drive (Drive para
//! escritorio). Este módulo solo transporta archivos: nunca importa ventas.
//! La importación sigue siendo la de Trabajadores, con confirmación humana.

pub mod cleanup;
pub mod handlers;
pub mod local;
pub mod phones;
pub mod publish;
pub mod remote;
pub mod remote_config;
pub mod scanner;
pub mod service;
pub mod transport;
#[cfg(test)]
mod testing;

pub use handlers::*;

/// Carpeta raíz que se crea dentro de la elegida por el usuario.
pub const SYNC_DIR: &str = "CashFlow-Sync";
pub const DIR_JORNADAS: &str = "jornadas";
pub const DIR_INVENTARIO: &str = "inventario";
pub const DIR_PROCESADAS: &str = "procesadas";
pub const DIR_RECHAZADAS: &str = "rechazadas";
/// Tope de tamaño de un archivo de jornada.
/// Holgado: una jornada con miles de ventas no debe quedarse fuera.
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
