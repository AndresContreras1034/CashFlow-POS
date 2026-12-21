pub mod counter;
pub mod handlers;
pub mod models;
/// Vive en la raíz para que `inventory` no dependa de `billing`.
pub use crate::printing as printer;
pub mod router;
pub mod ticket;
