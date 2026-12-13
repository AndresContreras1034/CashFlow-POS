//! Monitoreo: un informe técnico diario al soporte, para enterarse de un
//! problema (backups que fallan, errores repetidos) antes de que la tienda
//! llame. Ver docs/MONITOREO.md.
//!
//! - Solo datos técnicos: versión, estado de la base y de los backups, y la
//!   CANTIDAD de errores por módulo. Nunca ventas, clientes, usuarios ni el
//!   texto de los errores (puede traer nombres).
//! - La dirección de destino se fija al compilar (CASHFLOW_MONITOR_URL). Sin
//!   ella, el monitoreo no hace nada.
//! - El administrador de la tienda lo puede apagar en Ajustes.

pub mod handlers;
pub mod report;
pub mod router;
pub mod sender;
