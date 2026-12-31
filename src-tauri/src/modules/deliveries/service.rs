use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool};

use super::week::{build_week, monday_of, DeliveryRow, TemplateRoute, WeekPlan};
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;

const WEEKDAYS: [&str; 7] = [
    "lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo",
];
const MAX_STOPS: usize = 500;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DeliveryDriver {
    pub id: i32,
    pub name: String,
    pub phone: Option<String>,
    pub vehicle: Option<String>,
    pub notes: Option<String>,
    pub is_active: bool,
    pub routes: i64,
}

#[derive(Debug, Deserialize)]
pub struct SaveDriverDto {
    pub id: Option<i32>,
    pub name: String,
    pub phone: Option<String>,
    pub vehicle: Option<String>,
    pub notes: Option<String>,
    pub is_active: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RouteStop {
    pub customer_id: i32,
    pub name: String,
    pub address: Option<String>,
    pub position: i32,
}

#[derive(Debug, Serialize)]
pub struct DeliveryRoute {
    pub id: i32,
    pub weekday: i16,
    pub name: String,
    pub driver_id: Option<i32>,
    pub driver_name: Option<String>,
    pub is_active: bool,
    pub stops: Vec<RouteStop>,
}

#[derive(Debug, sqlx::FromRow)]
struct RouteRow {
    id: i32,
    weekday: i16,
    name: String,
    driver_id: Option<i32>,
    driver_name: Option<String>,
    is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct SaveRouteDto {
    pub id: Option<i32>,
    pub weekday: i16,
    pub name: String,
    pub driver_id: Option<i32>,
    pub is_active: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SaleForDelivery {
    pub sale_id: i32,
    pub created_at: DateTime<Utc>,
    pub customer_name: Option<String>,
    pub total: i64,
    pub delivery_date: Option<NaiveDate>,
    pub route_id: Option<i32>,
}

fn event(action: &str, entity_type: &str, entity_id: String, summary: String, metadata: Value) -> NewAuditEvent {
    NewAuditEvent {
        correlation_id: None,
        category: AuditCategory::Business,
        module: AuditModule::Sales,
        action: action.to_string(),
        outcome: AuditOutcome::Success,
        actor: session::current_actor(),
        entity_type: Some(entity_type.to_string()),
        entity_id: Some(entity_id),
        summary,
        changes: None,
        metadata: Some(metadata),
        error_message: None,
    }
}

async fn audit(conn: &mut PgConnection, ev: NewAuditEvent) -> Result<(), AppError> {
    audit_repository::insert_event(conn, ev).await?;
    Ok(())
}

fn required(value: &str, label: &str, max: usize) -> Result<String, AppError> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max {
        return Err(AppError::validation(&format!(
            "{label} es obligatorio y admite hasta {max} caracteres"
        )));
    }
    Ok(value.to_string())
}

fn optional(value: Option<String>, label: &str, max: usize) -> Result<Option<String>, AppError> {
    let value = value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    if value.as_ref().is_some_and(|v| v.chars().count() > max) {
        return Err(AppError::validation(&format!(
            "{label} admite hasta {max} caracteres"
        )));
    }
    Ok(value)
}

fn weekday_name(weekday: i16) -> &'static str {
    WEEKDAYS[(weekday.clamp(1, 7) - 1) as usize]
}

// ───────────────────────── Entregadores ─────────────────────────

pub async fn list_drivers(pool: &PgPool) -> Result<Vec<DeliveryDriver>, AppError> {
    Ok(sqlx::query_as(
        "SELECT d.id, d.name, d.phone, d.vehicle, d.notes, d.is_active,
                (SELECT COUNT(*) FROM delivery_routes r WHERE r.driver_id = d.id AND r.is_active) AS routes
         FROM delivery_drivers d ORDER BY NOT d.is_active, lower(d.name), d.id",
    )
    .fetch_all(pool)
    .await?)
}

pub async fn save_driver(pool: &PgPool, dto: SaveDriverDto) -> Result<DeliveryDriver, AppError> {
    let name = required(&dto.name, "El nombre del entregador", 120)?;
    let phone = optional(dto.phone, "El teléfono", 40)?;
    let vehicle = optional(dto.vehicle, "El vehículo", 80)?;
    let notes = optional(dto.notes, "La nota", 1000)?;
    let mut tx = pool.begin().await?;
    let id = match dto.id {
        Some(id) => {
            let current: Option<bool> = sqlx::query_scalar(
                "SELECT is_active FROM delivery_drivers WHERE id = $1 FOR UPDATE",
            )
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
            if current.is_none() {
                return Err(AppError::not_found("El entregador no existe"));
            }
            if !dto.is_active {
                let routes: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM delivery_routes WHERE driver_id = $1 AND is_active",
                )
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
                if routes > 0 {
                    return Err(AppError::validation(&format!(
                        "No se puede desactivar: tiene {routes} ruta(s) activa(s). Reasigna esas rutas a otro entregador primero."
                    )));
                }
            }
            sqlx::query(
                "UPDATE delivery_drivers SET name = $2, phone = $3, vehicle = $4, notes = $5,
                        is_active = $6, updated_at = NOW() WHERE id = $1",
            )
            .bind(id)
            .bind(&name)
            .bind(&phone)
            .bind(&vehicle)
            .bind(&notes)
            .bind(dto.is_active)
            .execute(&mut *tx)
            .await
            .map_err(name_taken)?;
            audit(&mut tx, event("delivery_driver.update", "delivery_driver", id.to_string(),
                format!("Entregador «{name}» actualizado"), json!({ "is_active": dto.is_active }))).await?;
            id
        }
        None => {
            let id: i32 = sqlx::query_scalar(
                "INSERT INTO delivery_drivers (name, phone, vehicle, notes, is_active)
                 VALUES ($1, $2, $3, $4, $5) RETURNING id",
            )
            .bind(&name)
            .bind(&phone)
            .bind(&vehicle)
            .bind(&notes)
            .bind(dto.is_active)
            .fetch_one(&mut *tx)
            .await
            .map_err(name_taken)?;
            audit(&mut tx, event("delivery_driver.create", "delivery_driver", id.to_string(),
                format!("Entregador «{name}» creado"), json!({}))).await?;
            id
        }
    };
    tx.commit().await?;
    list_drivers(pool)
        .await?
        .into_iter()
        .find(|d| d.id == id)
        .ok_or_else(|| AppError::internal("No se pudo leer el entregador guardado"))
}

fn name_taken(error: sqlx::Error) -> AppError {
    if error.as_database_error().is_some_and(|e| e.is_unique_violation()) {
        AppError::conflict("Ya existe un registro con ese nombre")
    } else {
        error.into()
    }
}

// ───────────────────────── Rutas ─────────────────────────

pub async fn list_routes(pool: &PgPool) -> Result<Vec<DeliveryRoute>, AppError> {
    let rows: Vec<RouteRow> = sqlx::query_as(
        "SELECT r.id, r.weekday, r.name, r.driver_id, d.name AS driver_name, r.is_active
         FROM delivery_routes r LEFT JOIN delivery_drivers d ON d.id = r.driver_id
         ORDER BY r.weekday, lower(r.name), r.id",
    )
    .fetch_all(pool)
    .await?;
    let stops: Vec<(i32, i32, String, Option<String>, i32)> = sqlx::query_as(
        "SELECT s.route_id, s.customer_id, c.name, c.address, s.position
         FROM delivery_route_stops s JOIN customers c ON c.id = s.customer_id
         ORDER BY s.route_id, s.position, s.customer_id",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| DeliveryRoute {
            stops: stops
                .iter()
                .filter(|s| s.0 == row.id)
                .map(|s| RouteStop { customer_id: s.1, name: s.2.clone(), address: s.3.clone(), position: s.4 })
                .collect(),
            id: row.id,
            weekday: row.weekday,
            name: row.name,
            driver_id: row.driver_id,
            driver_name: row.driver_name,
            is_active: row.is_active,
        })
        .collect())
}

async fn require_active_driver(conn: &mut PgConnection, driver_id: Option<i32>) -> Result<(), AppError> {
    if let Some(id) = driver_id {
        let ok: Option<bool> = sqlx::query_scalar("SELECT is_active FROM delivery_drivers WHERE id = $1")
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
        match ok {
            None => return Err(AppError::validation("El entregador no existe")),
            Some(false) => {
                return Err(AppError::validation("El entregador está inactivo; elige uno activo"))
            }
            Some(true) => {}
        }
    }
    Ok(())
}

pub async fn save_route(pool: &PgPool, dto: SaveRouteDto) -> Result<i32, AppError> {
    if !(1..=7).contains(&dto.weekday) {
        return Err(AppError::validation("El día de la semana debe estar entre lunes y domingo"));
    }
    let name = required(&dto.name, "El nombre de la ruta", 120)?;
    let mut tx = pool.begin().await?;
    require_active_driver(&mut tx, dto.driver_id).await?;
    let id = match dto.id {
        Some(id) => {
            let result = sqlx::query(
                "UPDATE delivery_routes SET weekday = $2, name = $3, driver_id = $4, is_active = $5,
                        updated_at = NOW() WHERE id = $1",
            )
            .bind(id)
            .bind(dto.weekday)
            .bind(&name)
            .bind(dto.driver_id)
            .bind(dto.is_active)
            .execute(&mut *tx)
            .await
            .map_err(name_taken)?;
            if result.rows_affected() == 0 {
                return Err(AppError::not_found("La ruta no existe"));
            }
            audit(&mut tx, event("delivery_route.update", "delivery_route", id.to_string(),
                format!("Ruta «{name}» ({}) actualizada", weekday_name(dto.weekday)),
                json!({ "weekday": dto.weekday, "driver_id": dto.driver_id, "is_active": dto.is_active }))).await?;
            id
        }
        None => {
            let id: i32 = sqlx::query_scalar(
                "INSERT INTO delivery_routes (weekday, name, driver_id, is_active)
                 VALUES ($1, $2, $3, $4) RETURNING id",
            )
            .bind(dto.weekday)
            .bind(&name)
            .bind(dto.driver_id)
            .bind(dto.is_active)
            .fetch_one(&mut *tx)
            .await
            .map_err(name_taken)?;
            audit(&mut tx, event("delivery_route.create", "delivery_route", id.to_string(),
                format!("Ruta «{name}» creada para el {}", weekday_name(dto.weekday)),
                json!({ "weekday": dto.weekday, "driver_id": dto.driver_id }))).await?;
            id
        }
    };
    tx.commit().await?;
    Ok(id)
}

/// Reasigna (o quita, con `None`) el entregador de una ruta.
pub async fn set_route_driver(pool: &PgPool, route_id: i32, driver_id: Option<i32>) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    require_active_driver(&mut tx, driver_id).await?;
    let previous: Option<Option<i32>> =
        sqlx::query_scalar("SELECT driver_id FROM delivery_routes WHERE id = $1 FOR UPDATE")
            .bind(route_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some(previous) = previous else {
        return Err(AppError::not_found("La ruta no existe"));
    };
    if previous != driver_id {
        sqlx::query("UPDATE delivery_routes SET driver_id = $2, updated_at = NOW() WHERE id = $1")
            .bind(route_id)
            .bind(driver_id)
            .execute(&mut *tx)
            .await?;
        audit(&mut tx, event("delivery_route.reassign_driver", "delivery_route", route_id.to_string(),
            format!("Ruta {route_id}: entregador cambiado"),
            json!({ "previous_driver_id": previous, "driver_id": driver_id }))).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Reemplaza las tiendas de la ruta; el orden de `customer_ids` es el de visita.
pub async fn set_route_stops(pool: &PgPool, route_id: i32, customer_ids: Vec<i32>) -> Result<(), AppError> {
    if customer_ids.len() > MAX_STOPS {
        return Err(AppError::validation(&format!("Una ruta admite hasta {MAX_STOPS} tiendas")));
    }
    let mut seen = std::collections::HashSet::new();
    if !customer_ids.iter().all(|id| seen.insert(*id)) {
        return Err(AppError::validation("Una tienda aparece dos veces en la ruta"));
    }
    let mut tx = pool.begin().await?;
    let exists: Option<i32> = sqlx::query_scalar("SELECT id FROM delivery_routes WHERE id = $1 FOR UPDATE")
        .bind(route_id)
        .fetch_optional(&mut *tx)
        .await?;
    if exists.is_none() {
        return Err(AppError::not_found("La ruta no existe"));
    }
    let active: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM customers WHERE id = ANY($1) AND is_active")
        .bind(&customer_ids)
        .fetch_one(&mut *tx)
        .await?;
    if active != customer_ids.len() as i64 {
        return Err(AppError::validation("Alguna tienda no existe o está inactiva"));
    }
    sqlx::query("DELETE FROM delivery_route_stops WHERE route_id = $1")
        .bind(route_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO delivery_route_stops (route_id, customer_id, position)
         SELECT $1, c, p::int FROM unnest($2::int[]) WITH ORDINALITY AS t(c, p)",
    )
    .bind(route_id)
    .bind(&customer_ids)
    .execute(&mut *tx)
    .await?;
    audit(&mut tx, event("delivery_route.set_stops", "delivery_route", route_id.to_string(),
        format!("Ruta {route_id}: {} tienda(s) en orden", customer_ids.len()),
        json!({ "customer_ids": customer_ids }))).await?;
    tx.commit().await?;
    Ok(())
}

/// Una ruta con ventas asignadas no se borra (se desactiva, para no perder el historial).
pub async fn delete_route(pool: &PgPool, route_id: i32) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM delivery_routes WHERE id = $1 FOR UPDATE")
        .bind(route_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(name) = name else {
        return Err(AppError::not_found("La ruta no existe"));
    };
    let used: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales WHERE delivery_route_id = $1")
        .bind(route_id)
        .fetch_one(&mut *tx)
        .await?;
    if used > 0 {
        return Err(AppError::conflict(&format!(
            "La ruta tiene {used} venta(s) asignada(s); desactívala en vez de borrarla"
        )));
    }
    let returned: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns WHERE route_id = $1")
        .bind(route_id)
        .fetch_one(&mut *tx)
        .await?;
    if returned > 0 {
        return Err(AppError::conflict(&format!(
            "La ruta tiene {returned} devolución(es) registrada(s); desactívala en vez de borrarla"
        )));
    }
    sqlx::query("DELETE FROM delivery_routes WHERE id = $1")
        .bind(route_id)
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, event("delivery_route.delete", "delivery_route", route_id.to_string(),
        format!("Ruta «{name}» borrada"), json!({}))).await?;
    tx.commit().await?;
    Ok(())
}

// ───────────────────────── Ventas ─────────────────────────

/// Fija o quita (`None`) el día y la ruta de entrega de una venta. No toca ninguna cifra.
pub async fn set_sale_delivery(
    pool: &PgPool,
    sale_id: i32,
    delivery_date: Option<NaiveDate>,
    route_id: Option<i32>,
) -> Result<(), AppError> {
    if delivery_date.is_none() && route_id.is_some() {
        return Err(AppError::validation("Para asignar una ruta hay que elegir el día de entrega"));
    }
    let mut tx = pool.begin().await?;
    let sale: Option<(String, Option<NaiveDate>, Option<i32>)> = sqlx::query_as(
        "SELECT status::text, delivery_date, delivery_route_id FROM sales WHERE id = $1 FOR UPDATE",
    )
    .bind(sale_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((status, prev_date, prev_route)) = sale else {
        return Err(AppError::not_found("La venta no existe"));
    };
    if status != "completed" {
        return Err(AppError::validation("No se puede programar la entrega de una venta anulada"));
    }
    if let Some(route_id) = route_id {
        let route: Option<(i16, bool)> =
            sqlx::query_as("SELECT weekday, is_active FROM delivery_routes WHERE id = $1")
                .bind(route_id)
                .fetch_optional(&mut *tx)
                .await?;
        let Some((weekday, active)) = route else {
            return Err(AppError::validation("La ruta no existe"));
        };
        if !active {
            return Err(AppError::validation("La ruta está inactiva; elige otra"));
        }
        let date = delivery_date.expect("validado arriba");
        if date.weekday().number_from_monday() as i16 != weekday {
            return Err(AppError::validation(&format!(
                "Esa ruta es de los {}; el día elegido es {}",
                weekday_name(weekday),
                weekday_name(date.weekday().number_from_monday() as i16)
            )));
        }
    }
    if prev_date != delivery_date || prev_route != route_id {
        sqlx::query("UPDATE sales SET delivery_date = $2, delivery_route_id = $3 WHERE id = $1")
            .bind(sale_id)
            .bind(delivery_date)
            .bind(route_id)
            .execute(&mut *tx)
            .await?;
        audit(&mut tx, event("sale.delivery", "sale", sale_id.to_string(),
            format!("Entrega de la venta {sale_id} reprogramada"),
            json!({ "previous_date": prev_date, "previous_route_id": prev_route,
                    "date": delivery_date, "route_id": route_id }))).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Ventas completadas recientes para programarles entrega.
pub async fn list_sales_for_delivery(pool: &PgPool, only_unscheduled: bool) -> Result<Vec<SaleForDelivery>, AppError> {
    Ok(sqlx::query_as(
        "SELECT s.id AS sale_id, s.created_at, c.name AS customer_name, s.total,
                s.delivery_date, s.delivery_route_id AS route_id
         FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
         WHERE s.status = 'completed'
           AND s.created_at >= NOW() - INTERVAL '60 days'
           AND (NOT $1 OR s.delivery_date IS NULL)
         ORDER BY s.created_at DESC, s.id DESC LIMIT 3000",
    )
    .bind(only_unscheduled)
    .fetch_all(pool)
    .await?)
}

/// Entregas de la semana (lunes a domingo) que contiene `date`.
pub async fn weekly_deliveries(pool: &PgPool, date: NaiveDate) -> Result<WeekPlan, AppError> {
    let monday = monday_of(date);
    let sunday = monday + Duration::days(6);
    let routes: Vec<TemplateRoute> = sqlx::query_as(
        "SELECT r.id, r.weekday, r.name, r.driver_id, d.name AS driver_name,
                (SELECT COUNT(*) FROM delivery_route_stops s WHERE s.route_id = r.id) AS stops
         FROM delivery_routes r LEFT JOIN delivery_drivers d ON d.id = r.driver_id
         WHERE r.is_active ORDER BY lower(r.name), r.id",
    )
    .fetch_all(pool)
    .await?;
    let rows: Vec<DeliveryRow> = sqlx::query_as(
        "SELECT s.id AS sale_id, s.delivery_date, s.delivery_route_id AS route_id,
                c.name AS customer_name, s.total
         FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
         WHERE s.status = 'completed' AND s.delivery_date BETWEEN $1 AND $2
         ORDER BY s.delivery_date, s.id",
    )
    .bind(monday)
    .bind(sunday)
    .fetch_all(pool)
    .await?;
    Ok(build_week(monday, &routes, &rows))
}
