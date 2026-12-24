use chrono::NaiveDate;
use tauri::State;

use crate::db::DbPool;
use crate::modules::drive_sync::phones::PhoneLink;
use crate::modules::field_team::service::{
    self, FieldWorker, RouteStore, SaveFieldWorkerDto, WorkdayBoard, WorkerRemoval, WorkerSales,
};

#[tauri::command]
pub async fn list_field_workers(pool: State<'_, DbPool>) -> Result<Vec<FieldWorker>, String> {
    service::list_workers(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_field_worker(
    pool: State<'_, DbPool>,
    dto: SaveFieldWorkerDto,
) -> Result<FieldWorker, String> {
    let saved = service::save_worker(&pool, dto)
        .await
        .map_err(|e| e.to_string())?;
    // Configuración e inventario del celular en Drive (si está configurado). Si no se
    // puede ahora, queda pendiente y sale solo; no bloquea el guardado.
    crate::modules::drive_sync::publish::request_publish(&pool, &format!("trabajador {}", saved.id)).await;
    Ok(saved)
}

#[tauri::command]
pub async fn list_phone_links(pool: State<'_, DbPool>) -> Result<Vec<PhoneLink>, String> {
    crate::modules::drive_sync::service::phones(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_field_worker(
    pool: State<'_, DbPool>,
    id: String,
    transfer_to: Option<String>,
) -> Result<WorkerRemoval, String> {
    let removal = service::delete_worker(&pool, &id, transfer_to.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    // Si no se pudo limpiar la carpeta, el perfil volvería a registrarlo: se avisa.
    let failed = crate::modules::drive_sync::service::forget_worker(&pool, &id)
        .await
        .map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::request_publish(&pool, "trabajador eliminado").await;
    if failed > 0 {
        return Err(format!(
            "El trabajador se quitó, pero {failed} archivos de Drive no se pudieron borrar. Revisa que Drive esté abierto."
        ));
    }
    Ok(removal)
}

#[tauri::command]
pub async fn list_route_stores(pool: State<'_, DbPool>) -> Result<Vec<RouteStore>, String> {
    service::list_route_stores(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn assign_route_store(
    pool: State<'_, DbPool>,
    customer_id: i32,
    worker_id: Option<String>,
) -> Result<(), String> {
    service::assign_store(&pool, customer_id, worker_id)
        .await
        .map_err(|e| e.to_string())?;
    // Las tiendas de cada vendedor van en su inventario por vendedor.
    crate::modules::drive_sync::publish::request_publish(&pool, "tiendas asignadas").await;
    Ok(())
}

/// ADM-13: reasigna varias tiendas de una vez (todas o ninguna).
#[tauri::command]
pub async fn assign_route_stores(
    pool: State<'_, DbPool>,
    customer_ids: Vec<i32>,
    worker_id: Option<String>,
) -> Result<service::BatchAssignResult, String> {
    let result = service::assign_stores_batch(&pool, customer_ids, worker_id)
        .await
        .map_err(|e| e.to_string())?;
    if result.moved > 0 {
        crate::modules::drive_sync::publish::request_publish(&pool, "tiendas asignadas").await;
    }
    Ok(result)
}

#[tauri::command]
pub async fn set_field_absence(
    pool: State<'_, DbPool>,
    worker_id: String,
    day: NaiveDate,
    absent: bool,
) -> Result<(), String> {
    service::set_absence(&pool, &worker_id, day, absent)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_workday_board(
    pool: State<'_, DbPool>,
    from: NaiveDate,
    to: NaiveDate,
    summary: bool,
) -> Result<WorkdayBoard, String> {
    let board = if summary {
        service::workday_board_summary(&pool, from, to).await
    } else {
        service::workday_board(&pool, from, to).await
    };
    board.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_worker_sales(
    pool: State<'_, DbPool>,
    months: i32,
) -> Result<Vec<WorkerSales>, String> {
    service::worker_sales(&pool, months)
        .await
        .map_err(|e| e.to_string())
}
