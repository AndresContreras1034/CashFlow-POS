//! Devoluciones de venta ligadas a una ruta (migración 063).
//!
//! - La devolución enlaza la venta original, que NUNCA se modifica.
//! - El valor devuelto se calcula con el reparto exacto de la venta
//!   (descuento global + IVA incluido), ver `calc`.
//! - Al confirmar, en una sola transacción: guarda, repone stock si el destino
//!   es «restock» y audita. Anular una devolución revierte ese stock.
//! - `devoluciones_del_periodo` es la función pública para la nómina.

pub mod calc;
pub mod dto;
pub mod handlers;
pub mod models;
pub mod repository;
pub mod router;
pub mod service;

pub use service::devoluciones_del_periodo;
