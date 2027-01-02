use chrono::NaiveDate;
use tauri::State;

use super::service::{
    self, DeliveryDriver, DeliveryRoute, SaleForDelivery, SaveDriverDto, SaveRouteDto,
};
use super::week::WeekPlan;
use crate::db::DbPool;

// Como todos los comandos, exigen sesión iniciada (`modules::auth::gate`).

#[tauri::command]
pub async fn list_delivery_drivers(pool: State<'_, DbPool>) -> Result<Vec<DeliveryDriver>, String> {
    service::list_drivers(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_delivery_driver(
    pool: State<'_, DbPool>,
    dto: SaveDriverDto,
) -> Result<DeliveryDriver, String> {
    service::save_driver(&pool, dto).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_delivery_routes(pool: State<'_, DbPool>) -> Result<Vec<DeliveryRoute>, String> {
    service::list_routes(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_delivery_route(pool: State<'_, DbPool>, dto: SaveRouteDto) -> Result<i32, String> {
    service::save_route(&pool, dto).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_delivery_route_driver(
    pool: State<'_, DbPool>,
    route_id: i32,
    driver_id: Option<i32>,
) -> Result<(), String> {
    service::set_route_driver(&pool, route_id, driver_id).await.map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "agenda");
    Ok(())
}

#[tauri::command]
pub async fn set_delivery_route_stops(
    pool: State<'_, DbPool>,
    route_id: i32,
    customer_ids: Vec<i32>,
) -> Result<(), String> {
    service::set_route_stops(&pool, route_id, customer_ids).await.map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "agenda");
    Ok(())
}

#[tauri::command]
pub async fn delete_delivery_route(pool: State<'_, DbPool>, route_id: i32) -> Result<(), String> {
    service::delete_route(&pool, route_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_sale_delivery(
    pool: State<'_, DbPool>,
    sale_id: i32,
    delivery_date: Option<NaiveDate>,
    route_id: Option<i32>,
) -> Result<(), String> {
    service::set_sale_delivery(&pool, sale_id, delivery_date, route_id)
        .await
        .map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "agenda");
    Ok(())
}

#[tauri::command]
pub async fn schedule_deliveries_by_route(pool: State<'_, DbPool>) -> Result<u64, String> {
    let done = service::schedule_by_route(&pool).await.map_err(|e| e.to_string())?;
    if done > 0 {
        crate::modules::drive_sync::publish::publish_soon(&pool, "agenda");
    }
    Ok(done)
}

#[tauri::command]
pub async fn list_delivery_day_rules(pool: State<'_, DbPool>) -> Result<Vec<service::DayRule>, String> {
    service::list_day_rules(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_delivery_day_rule(
    pool: State<'_, DbPool>,
    sale_weekday: i16,
    delivery_weekday: Option<i16>,
) -> Result<(), String> {
    service::save_day_rule(&pool, sale_weekday, delivery_weekday).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_store_to_delivery_route(pool: State<'_, DbPool>, route_id: i32, sale_id: i32) -> Result<u64, String> {
    let done = service::add_store_to_route(&pool, route_id, sale_id).await.map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "agenda");
    Ok(done)
}

#[tauri::command]
pub async fn set_delivery_route_worker(pool: State<'_, DbPool>, route_id: i32, worker_id: String) -> Result<(), String> {
    service::set_route_worker(&pool, route_id, &worker_id).await.map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "agenda");
    Ok(())
}

#[tauri::command]
pub async fn list_sales_for_delivery(
    pool: State<'_, DbPool>,
    only_unscheduled: bool,
) -> Result<Vec<SaleForDelivery>, String> {
    service::list_sales_for_delivery(&pool, only_unscheduled).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_weekly_deliveries(pool: State<'_, DbPool>, date: NaiveDate) -> Result<WeekPlan, String> {
    service::weekly_deliveries(&pool, date).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_overdue_deliveries(pool: State<'_, DbPool>) -> Result<Vec<service::OverdueDelivery>, String> {
    service::overdue_deliveries(&pool, chrono::Local::now().date_naive()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mark_delivery_done(pool: State<'_, DbPool>, sale_id: i32) -> Result<(), String> {
    service::mark_delivered(&pool, sale_id).await.map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "agenda");
    Ok(())
}

#[tauri::command]
pub async fn get_delivery_load(pool: State<'_, DbPool>, date: NaiveDate) -> Result<Vec<service::LoadLine>, String> {
    service::delivery_load(&pool, date, chrono::Local::now().naive_local()).await.map_err(|e| e.to_string())
}
