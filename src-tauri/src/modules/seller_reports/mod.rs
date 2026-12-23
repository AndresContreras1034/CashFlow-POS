//! Informes de devolución que el vendedor levanta desde el celular (migración 067).
//!
//! Llegan dentro de la jornada firmada como campo opcional `returnReports`
//! (la firma cubre todo el `payload`, así que cubre también este campo).
//! Un informe es un AVISO: no mueve stock ni dinero. El administrador lo marca
//! atendido o descartado, o crea la devolución real desde la pantalla.
//!
//! La fuente de los informes está aislada en [`validate::extract_reports`]: si
//! algún día llegan en un archivo aparte, solo cambia quién llama a
//! [`import::store_reports`].

pub mod handlers;
pub mod import;
pub mod link;
pub mod money;
pub mod service;
pub mod validate;
pub mod validation;
