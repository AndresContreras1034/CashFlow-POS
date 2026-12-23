//! Pago al personal: sueldo base + comisión sobre las ventas de cada persona.
//!
//! - `calc`: aritmética exacta (enteros) y períodos; sin base de datos.
//! - `service`: lectura de ventas, perfiles, vista previa, liquidaciones.
//! - `handlers`: comandos Tauri (todos exigen sesión; ver `auth::gate`).
//!
//! Importes en centésimas de la moneda, igual que el resto del sistema
//! (`types::money`). Nada de flotantes para dinero.

pub mod calc;
pub mod edit_adjustments;
pub mod handlers;
pub mod service;
