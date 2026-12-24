//! Agenda semanal por trabajador: plantilla de visitas y pendientes del
//! vendedor, entregas derivadas de las rutas por día (061), publicación al
//! celular (`agenda.json`) y resultados de entrega que vuelven en la jornada.

pub mod capabilities;
pub mod day_roles;
pub mod handlers;
pub mod plan;
pub mod publish;
pub mod rejections;
pub mod results;
pub mod service;
