use tauri::State;

use super::service::{self, DecideDto, ExportEditCounts, SaleEdit, SaleEditFilter};
use crate::db::DbPool;

// Sin sesión no hay acceso: `auth::gate` exige sesión a todo comando; la versión
// de escritorio es solo del administrador.

#[tauri::command]
pub async fn list_sale_edits(
    pool: State<'_, DbPool>,
    filter: SaleEditFilter,
) -> Result<Vec<SaleEdit>, String> {
    service::list(&pool, filter).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn count_open_sale_edits(pool: State<'_, DbPool>) -> Result<i64, String> {
    service::open_count(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sale_edit_counts_by_export(
    pool: State<'_, DbPool>,
) -> Result<Vec<ExportEditCounts>, String> {
    service::counts_by_export(&pool).await.map_err(|e| e.to_string())
}

/// Aplica o rechaza una edición en revisión. El celular se entera con la próxima publicación de su agenda.
#[tauri::command]
pub async fn decide_sale_edit(
    pool: State<'_, DbPool>,
    id: i64,
    dto: DecideDto,
) -> Result<SaleEdit, String> {
    let edit = service::decide(&pool, id, dto).await.map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "edición de venta decidida");
    Ok(edit)
}
