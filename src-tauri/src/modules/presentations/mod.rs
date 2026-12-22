//! Presentaciones de venta por variante: caja, media caja, cuarto... (migración 066).
//!
//! - OPCIONAL: una variante sin presentaciones funciona igual que siempre.
//! - El stock se cuenta en la unidad base; vender una presentación descuenta
//!   `cantidad × unidades` (ver `calc` y la importación de jornadas).
//! - El precio sale de una regla (unidad, caja o manual) con vista previa.
//! - Sin IVA: los importes de aquí son los de lista, en centésimas.

pub mod calc;
pub mod dto;
pub mod handlers;
pub mod models;
pub mod repository;
pub mod router;
pub mod service;
