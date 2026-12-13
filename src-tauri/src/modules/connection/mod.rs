//! Conexión a PostgreSQL sin editar archivos a mano.
//!
//! El asistente de primer arranque guarda host, puerto, base y usuario en
//! `connection.json` (carpeta de configuración de la app) y la contraseña en
//! el Administrador de credenciales de Windows. Al arrancar, se arma con eso
//! la variable DATABASE_URL que usa el resto del backend (pool, backups).
//!
//! Mientras no haya base lista, la app arranca en "modo configuración": solo
//! se aceptan los comandos de `state::allowed_without_database`.

pub mod diagnostics;
pub mod embedded;
pub mod handlers;
pub mod models;
pub mod router;
pub mod service;
pub mod state;
pub mod store;
