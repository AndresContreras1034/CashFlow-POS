use chrono::{Local, NaiveDate};
use tauri::State;

use super::day_roles::{self, DayRoleSaved};
use super::plan::AgendaItemInput;
use super::rejections::{self, DeliveryResultRejection};
use super::service::{self, AgendaOverview, AgendaView, DeliveryResultView};
use crate::db::DbPool;
use crate::modules::drive_sync::publish::publish_soon;

// Como todos los comandos, exigen sesión iniciada (`modules::auth::gate`).

#[tauri::command]
pub async fn get_agenda_overview(pool: State<'_, DbPool>) -> Result<AgendaOverview, String> {
    service::overview(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_worker_agenda(
    pool: State<'_, DbPool>,
    worker_id: Option<String>,
    driver_id: Option<i32>,
) -> Result<AgendaView, String> {
    service::get_agenda(&pool, worker_id, driver_id, Local::now().date_naive())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_agenda_day(
    pool: State<'_, DbPool>,
    worker_id: String,
    weekday: i16,
    items: Vec<AgendaItemInput>,
) -> Result<(), String> {
    service::save_day(&pool, &worker_id, weekday, items).await.map_err(|e| e.to_string())?;
    publish_soon(&pool, "agenda");
    Ok(())
}

/// ROL-02: qué hace una persona un día (`seller`, `deliverer`, `both`; `None` = como siempre).
#[tauri::command]
pub async fn set_worker_day_role(
    pool: State<'_, DbPool>,
    worker_id: String,
    weekday: i16,
    role: Option<String>,
) -> Result<DayRoleSaved, String> {
    // Entregas ya programadas ese día de la semana (aviso si se pone «vendedor»).
    let upcoming: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sales s
           JOIN delivery_routes r ON r.id = s.delivery_route_id
           JOIN agenda_driver_links l ON l.driver_id = r.driver_id AND l.worker_id = $1
          WHERE s.status = 'completed' AND s.delivery_date >= CURRENT_DATE
            AND s.delivery_date < CURRENT_DATE + 7
            AND EXTRACT(ISODOW FROM s.delivery_date)::int = $2",
    )
    .bind(&worker_id)
    .bind(i32::from(weekday))
    .fetch_one(&*pool)
    .await
    .unwrap_or(0);
    let saved = day_roles::set_day_role(&pool, &worker_id, weekday, role.as_deref(), |_| upcoming)
        .await
        .map_err(|e| e.to_string())?;
    publish_soon(&pool, "agenda");
    Ok(saved)
}

#[tauri::command]
pub async fn copy_agenda_day(
    pool: State<'_, DbPool>,
    worker_id: String,
    from_weekday: i16,
    to_weekday: i16,
    replace: bool,
) -> Result<usize, String> {
    let count = service::copy_day(&pool, &worker_id, from_weekday, to_weekday, replace)
        .await
        .map_err(|e| e.to_string())?;
    publish_soon(&pool, "agenda");
    Ok(count)
}

#[tauri::command]
pub async fn link_agenda_driver(
    pool: State<'_, DbPool>,
    driver_id: i32,
    worker_id: Option<String>,
) -> Result<(), String> {
    service::link_driver(&pool, driver_id, worker_id).await.map_err(|e| e.to_string())?;
    publish_soon(&pool, "agenda");
    Ok(())
}

/// «Resultados por resolver» (H-05): entregas que el celular marcó y el PC no pudo guardar.
#[tauri::command]
pub async fn list_delivery_result_rejections(
    pool: State<'_, DbPool>,
    include_resolved: Option<bool>,
) -> Result<Vec<DeliveryResultRejection>, String> {
    rejections::list(&pool, include_resolved.unwrap_or(false)).await.map_err(|e| e.to_string())
}

/// Da por resuelto un resultado rechazado (nota obligatoria). El celular lo verá en su próxima agenda.
#[tauri::command]
pub async fn resolve_delivery_result_rejection(
    pool: State<'_, DbPool>,
    id: i64,
    note: String,
) -> Result<DeliveryResultRejection, String> {
    let resolved = rejections::resolve(&pool, id, &note).await.map_err(|e| e.to_string())?;
    publish_soon(&pool, "resultado de entrega resuelto");
    Ok(resolved)
}

#[tauri::command]
pub async fn list_delivery_results(
    pool: State<'_, DbPool>,
    week_start: NaiveDate,
) -> Result<Vec<DeliveryResultView>, String> {
    service::week_results(&pool, week_start).await.map_err(|e| e.to_string())
}
