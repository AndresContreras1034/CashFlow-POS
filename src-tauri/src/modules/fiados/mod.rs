//! Fiados: lo que los clientes le deben al negocio (migración 072).
//!
//! No confundir con `debts` («Deudas»: lo que el negocio debe a terceros).
//! Un fiado nace en el PC o llega del celular dentro de la jornada firmada
//! (`creditSales`, y sus abonos en `creditPayments`; ver
//! `docs/CONTRATO-DEVOLUCIONES-FIADO.md`). Los abonos nunca superan el saldo.

pub mod handlers;
pub mod import;
pub mod service;
