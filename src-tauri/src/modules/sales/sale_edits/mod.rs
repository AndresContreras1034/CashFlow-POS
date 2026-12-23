//! Ediciones de ventas que el vendedor hace en el celular (paso P3).
//!
//! Dos caminos (diseño `DISENO-DEVOLUCIONES-EDICION-COBRO` §3):
//!
//! * **Camino 1** — la venta aún no se había enviado: viaja con su estado actual y un bloque
//!   `edit` con cómo era antes. Se importa como cualquier venta y aquí solo se registra
//!   («Editada», con su antes/después), sin tocar stock.
//! * **Camino 2** — la venta ya viajó: llega en `saleEdits[]` (campo opcional de la raíz de la
//!   jornada firmada). Se aplica con Δ de stock exacto, reemplazo de líneas y pagos, Δ de
//!   fiado y recálculo de totales; o queda **en revisión** si no se puede aplicar sola
//!   (período liquidado, stock que quedaría en negativo, fiado con abonos). Nada es silencioso:
//!   cada edición termina `applied`, `en_revision`, `orphan`, `rejected` o `superseded`, con
//!   motivo, y el celular la recibe en `saleEditDecisions` de su agenda.
//!
//! Idempotente por `(device_id, edit_id)`. Una jornada sin `saleEdits` ni `edit` no pasa por aquí.

pub mod apply;
pub mod decisions;
pub mod diff;
pub mod handlers;
pub mod import;
pub mod parse;
pub mod service;

pub use import::{import_from_payload, retry_orphans, SaleEditsOutcome, Source};
