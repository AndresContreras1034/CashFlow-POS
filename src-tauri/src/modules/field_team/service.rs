use std::collections::HashSet;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgPool;

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;
use crate::modules::drive_sync::publish::file_slug;
use crate::modules::drive_sync::scanner::vendor_folder;

use crate::modules::sales::workday_import::{ALREADY_RECEIVED, DISMISSED};

#[derive(Debug, PartialEq, Serialize, sqlx::FromRow)]
pub struct FieldWorker {
    pub id: String,
    pub name: String,
    pub role: String,
    pub is_active: bool,
    /// Día (hora del negocio) en que quedó en el equipo: antes no se le piden jornadas.
    #[sqlx(default)]
    pub since: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SaveFieldWorkerDto {
    pub id: String,
    pub name: String,
    pub role: String,
    pub is_active: bool,
}

/// Cliente activo visto como parada de ruta.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RouteStore {
    pub customer_id: i32,
    pub name: String,
    pub address: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub worker_id: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Absence {
    pub worker_id: String,
    pub day: NaiveDate,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ReceivedWorkday {
    pub payload: Value,
    /// Día (Bogotá) en que se cargó el archivo.
    pub received_on: NaiveDate,
    /// `false`: quedaron ventas por fuera que se pueden reintentar.
    pub complete: bool,
    /// Ventas rechazadas en firme: no están en Ventas ni en el inventario.
    pub not_saved: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct WorkdayBoard {
    /// Fecha de hoy en Bogotá, según la base de datos.
    pub today: NaiveDate,
    pub workdays: Vec<ReceivedWorkday>,
    pub absences: Vec<Absence>,
}

const MAX_RANGE_DAYS: i64 = 400;

fn required(value: &str, label: &str, max: usize) -> Result<String, AppError> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > max {
        return Err(AppError::validation(&format!(
            "{label} es obligatorio y admite hasta {max} caracteres"
        )));
    }
    Ok(value.to_string())
}

fn team_event(
    action: &str,
    entity_type: &str,
    entity_id: String,
    summary: String,
    metadata: Value,
) -> NewAuditEvent {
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

pub async fn list_workers(pool: &PgPool) -> Result<Vec<FieldWorker>, AppError> {
    Ok(sqlx::query_as(
        "SELECT id, name, role, is_active,
                to_char(created_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD') AS since
         FROM field_workers ORDER BY NOT is_active, name, id",
    )
    .fetch_all(pool)
    .await?)
}

/// Clave con la que dos IDs se consideran el mismo: la carpeta que usan en Drive y
/// en el celular (sin distinguir mayúsculas, como Windows). Dos IDs con la misma
/// clave compartirían inventario, tiendas y jornadas.
fn id_key(id: &str) -> String {
    vendor_folder(id).to_lowercase()
}

/// Clave de un nombre: sin tildes, mayúsculas ni signos («Ana López» = «ana lopez»).
fn name_key(name: &str) -> String {
    file_slug(name).to_lowercase()
}

/// Para un trabajador NUEVO: si su ID o su nombre ya los usa otro, les pone un
/// número (`ana` → `ana-2`, «Ana» → «Ana 2») hasta que dejen de coincidir.
/// Devuelve (id, nombre) finales.
pub(crate) fn unique_identity(id: &str, name: &str, others: &[(String, String)]) -> (String, String) {
    let taken_id = |candidate: &str| others.iter().any(|(other, _)| id_key(other) == id_key(candidate));
    let taken_name = |candidate: &str| others.iter().any(|(_, other)| name_key(other) == name_key(candidate));

    let mut final_id = id.to_string();
    let mut n = 1;
    while taken_id(&final_id) {
        n += 1;
        let suffix = format!("-{n}");
        let keep: String = id.chars().take(100usize.saturating_sub(suffix.chars().count())).collect();
        final_id = format!("{keep}{suffix}");
    }
    let mut final_name = name.to_string();
    let mut n = 1;
    while taken_name(&final_name) {
        n += 1;
        let suffix = format!(" {n}");
        let keep: String = name.chars().take(100usize.saturating_sub(suffix.chars().count())).collect();
        final_name = format!("{keep}{suffix}");
    }
    (final_id, final_name)
}

/// Crea el trabajador o actualiza el que ya tenga ese ID.
///
/// Al CREAR, si el ID o el nombre ya los usa otro trabajador, se les añade un
/// número (`ana-2`, «Ana 2») en lugar de pisar al existente. Al EDITAR, si el
/// nombre nuevo ya lo usa otro, se pide cambiarlo.
pub async fn save_worker(pool: &PgPool, dto: SaveFieldWorkerDto) -> Result<FieldWorker, AppError> {
    let mut id = required(&dto.id, "El ID", 100)?;
    let mut name = required(&dto.name, "El nombre", 100)?;
    let role = required(&dto.role, "El cargo", 100)?;
    let mut tx = pool.begin().await?;
    // Dos altas simultáneas no pueden elegir el mismo número.
    sqlx::query("LOCK TABLE field_workers IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let before: Option<FieldWorker> = sqlx::query_as(
        "SELECT id, name, role, is_active FROM field_workers WHERE id = $1 FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;
    let others: Vec<(String, String)> =
        sqlx::query_as("SELECT id, name FROM field_workers WHERE id <> $1")
            .bind(&id)
            .fetch_all(&mut *tx)
            .await?;
    if before.is_some() {
        if others.iter().any(|(_, other)| name_key(other) == name_key(&name)) {
            return Err(AppError::Validation(format!(
                "Ya hay otro trabajador llamado «{name}». Cambia el nombre (por ejemplo «{name} 2»)."
            )));
        }
    } else {
        (id, name) = unique_identity(&id, &name, &others);
    }
    let saved: FieldWorker = sqlx::query_as(
        "INSERT INTO field_workers (id, name, role, is_active) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name, role = EXCLUDED.role,
             is_active = EXCLUDED.is_active, updated_at = NOW()
         RETURNING id, name, role, is_active",
    )
    .bind(id)
    .bind(name)
    .bind(role)
    .bind(dto.is_active)
    .fetch_one(&mut *tx)
    .await?;
    // Guardar sin cambiar nada no deja rastro.
    if before.as_ref() != Some(&saved) {
        let (action, verb) = match before {
            None => ("field_worker.create", "creado"),
            Some(_) => ("field_worker.update", "actualizado"),
        };
        audit_repository::insert_event(
            &mut tx,
            team_event(
                action,
                "field_worker",
                saved.id.clone(),
                format!("Trabajador {} {verb}", saved.name),
                json!({ "name": saved.name, "role": saved.role, "is_active": saved.is_active }),
            ),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(saved)
}

/// Registra un celular con su propio ID. No toca a un trabajador que ya exista
/// (tampoco lo reactiva). Devuelve true si lo creó.
pub async fn register_phone(pool: &PgPool, id: &str, name: &str) -> Result<bool, AppError> {
    let mut tx = pool.begin().await?;
    sqlx::query("LOCK TABLE field_workers IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let others: Vec<(String, String)> = sqlx::query_as("SELECT id, name FROM field_workers")
        .fetch_all(&mut *tx)
        .await?;
    if others.iter().any(|(other, _)| id_key(other) == id_key(id)) {
        return Ok(false);
    }
    // El ID no se cambia (es el del celular); el nombre sí se numera si ya existe.
    let (_, name) = unique_identity(id, name, &others);
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ($1, $2)")
        .bind(id)
        .bind(&name)
        .execute(&mut *tx)
        .await?;
    audit_repository::insert_event(
        &mut tx,
        team_event(
            "field_worker.create",
            "field_worker",
            id.to_string(),
            format!("Trabajador {name} registrado desde su celular"),
            json!({ "name": name }),
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(true)
}

#[derive(Debug, PartialEq, Serialize)]
pub struct WorkerRemoval {
    /// False: tenía jornadas recibidas y solo se dio de baja, para no perder el historial.
    pub deleted: bool,
    pub moved_stores: u64,
}

/// Elimina un trabajador pasando antes sus tiendas a otro.
pub async fn delete_worker(
    pool: &PgPool,
    id: &str,
    transfer_to: Option<&str>,
) -> Result<WorkerRemoval, AppError> {
    let mut tx = pool.begin().await?;
    sqlx::query("LOCK TABLE field_workers IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM field_workers WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(name) = name else {
        return Err(AppError::validation("El trabajador no existe"));
    };
    let stores: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM route_assignments WHERE worker_id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let mut moved_stores = 0;
    if stores > 0 {
        let target: Option<String> = sqlx::query_scalar(
            "SELECT id FROM field_workers WHERE id = $1 AND id <> $2 AND is_active",
        )
        .bind(transfer_to)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(target) = target else {
            return Err(AppError::validation("Elige a qué trabajador activo pasan sus tiendas"));
        };
        moved_stores = sqlx::query(
            "UPDATE route_assignments SET worker_id = $1, assigned_at = NOW() WHERE worker_id = $2",
        )
        .bind(&target)
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    }
    // Sus rutas de entrega quedan «sin quién entrega», a la vista; antes seguían ligadas a un celular que ya no recibe.
    sqlx::query(
        "UPDATE delivery_routes SET driver_id = NULL
          WHERE driver_id IN (SELECT driver_id FROM agenda_driver_links WHERE worker_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM agenda_driver_links WHERE worker_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let has_history: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM workday_sales_imports WHERE payload -> 'worker' ->> 'id' = $1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if has_history {
        sqlx::query("UPDATE field_workers SET is_active = FALSE, updated_at = NOW() WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("DELETE FROM field_absences WHERE worker_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM field_workers WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    let verb = if has_history { "dado de baja" } else { "eliminado" };
    audit_repository::insert_event(
        &mut tx,
        team_event(
            "field_worker.delete",
            "field_worker",
            id.to_string(),
            format!("Trabajador {name} {verb}"),
            json!({ "name": name, "moved_stores": moved_stores, "transfer_to": transfer_to }),
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(WorkerRemoval { deleted: !has_history, moved_stores })
}

pub async fn list_route_stores(pool: &PgPool) -> Result<Vec<RouteStore>, AppError> {
    Ok(sqlx::query_as(
        "SELECT c.id AS customer_id, c.name, c.address, COALESCE(c.latitude, l.latitude) AS latitude,
                COALESCE(c.longitude, l.longitude) AS longitude, a.worker_id
         FROM customers c
         LEFT JOIN route_assignments a ON a.customer_id = c.id
         LEFT JOIN LATERAL (
             SELECT latitude, longitude FROM workday_customers
             WHERE customer_id = c.id AND latitude IS NOT NULL AND longitude IS NOT NULL
             ORDER BY created_at DESC LIMIT 1
         ) l ON TRUE
         WHERE c.is_active
         ORDER BY c.name, c.id",
    )
    .fetch_all(pool)
    .await?)
}

/// `worker_id = None` deja la tienda sin asignar.
pub async fn assign_store(
    pool: &PgPool,
    customer_id: i32,
    worker_id: Option<String>,
) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    let previous: Option<String> = sqlx::query_scalar(
        "SELECT worker_id FROM route_assignments WHERE customer_id = $1 FOR UPDATE",
    )
    .bind(customer_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(worker_id) = &worker_id {
        let result = sqlx::query(
            "INSERT INTO route_assignments (customer_id, worker_id)
             SELECT c.id, w.id FROM customers c, field_workers w
             WHERE c.id = $1 AND c.is_active AND w.id = $2 AND w.is_active
             ON CONFLICT (customer_id) DO UPDATE SET
                 worker_id = EXCLUDED.worker_id, assigned_at = NOW()",
        )
        .bind(customer_id)
        .bind(worker_id)
        .execute(&mut *tx)
        .await?;
        if result.rows_affected() == 0 {
            return Err(AppError::validation(
                "La tienda o el trabajador no existen o están inactivos",
            ));
        }
    } else {
        sqlx::query("DELETE FROM route_assignments WHERE customer_id = $1")
            .bind(customer_id)
            .execute(&mut *tx)
            .await?;
    }
    if previous != worker_id {
        let (action, summary) = match &worker_id {
            Some(worker_id) => (
                "route_store.assign",
                format!("Tienda {customer_id} asignada a {worker_id}"),
            ),
            None => (
                "route_store.unassign",
                format!("Tienda {customer_id} sin asignar"),
            ),
        };
        audit_repository::insert_event(
            &mut tx,
            team_event(
                action,
                "route_store",
                customer_id.to_string(),
                summary,
                json!({ "previous_worker_id": previous, "worker_id": worker_id }),
            ),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn set_absence(
    pool: &PgPool,
    worker_id: &str,
    day: NaiveDate,
    absent: bool,
) -> Result<(), AppError> {
    let sql = if absent {
        "INSERT INTO field_absences (worker_id, day)
         SELECT id, $2 FROM field_workers WHERE id = $1
         ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM field_absences WHERE worker_id = $1 AND day = $2"
    };
    sqlx::query(sql)
        .bind(worker_id)
        .bind(day)
        .execute(pool)
        .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct BoardRow {
    device_id: String,
    payload: Value,
    result: Value,
    received_on: NaiveDate,
    complete: bool,
}

fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// Quita del panel las ventas descartadas o ya recibidas en otro cierre, y las
/// visitas repetidas que se quedan sin ventas, para no contarlas dos veces.
fn without_left_out(rows: Vec<BoardRow>) -> Vec<ReceivedWorkday> {
    let mut seen_visits = HashSet::new();
    rows.into_iter()
        .map(|row| {
            let mut payload = row.payload;
            let left_out: HashSet<&str> = row.result["skipped"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| {
                    let reason = field(item, "reason");
                    reason.starts_with(ALREADY_RECEIVED) || reason.starts_with(DISMISSED)
                })
                .map(|item| field(item, "source_sale_id"))
                .collect();
            if let Some(sales) = payload.get_mut("sales").and_then(Value::as_array_mut) {
                sales.retain(|sale| !left_out.contains(field(sale, "id")));
            }
            let with_sales: HashSet<String> = payload["sales"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|sale| field(sale, "visit_id").to_string())
                .collect();
            if let Some(visits) = payload.get_mut("visits").and_then(Value::as_array_mut) {
                visits.retain(|visit| {
                    let new = seen_visits.insert((
                        row.device_id.clone(),
                        field(visit, "customer_key").to_string(),
                        field(visit, "arrived_at").to_string(),
                    ));
                    new || with_sales.contains(field(visit, "id"))
                });
            }
            let not_saved = row.result["rejected"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| item["retryable"] == Value::Bool(false))
                .map(|item| field(item, "source_sale_id").to_string())
                .collect();
            ReceivedWorkday {
                not_saved,
                payload,
                received_on: row.received_on,
                complete: row.complete,
            }
        })
        .collect()
}

/// La jornada guarda lo que mandó el celular; en el PC la venta pudo anularse o corregirse.
async fn with_current_sales(
    pool: &PgPool,
    mut workdays: Vec<ReceivedWorkday>,
) -> Result<Vec<ReceivedWorkday>, AppError> {
    let ids: Vec<String> = workdays
        .iter()
        .flat_map(|day| day.payload["sales"].as_array().into_iter().flatten())
        .map(|sale| field(sale, "id").to_string())
        .collect();
    let changed: Vec<(String, String, bool, i64)> = sqlx::query_as(
        "SELECT i.device_id, i.source_sale_id, s.status <> 'completed', s.total
           FROM imported_workday_sales i JOIN sales s ON s.id = i.sale_id
          WHERE i.source_sale_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;
    // Venta corregida: su fiado vigente manda sobre el que venía en la jornada.
    let credits: Vec<(String, String, Option<i64>)> = sqlx::query_as(
        "SELECT i.device_id, i.source_sale_id,
                (SELECT SUM(f.total)::bigint FROM fiados f
                  WHERE f.device_id = i.device_id AND f.source_sale_id = i.source_sale_id AND f.status = 'active')
           FROM imported_workday_sales i
          WHERE i.source_sale_id = ANY($1) AND i.revision > 0",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;
    let current: std::collections::HashMap<(&str, &str), (bool, i64)> = changed
        .iter()
        .map(|(device, sale, voided, total)| ((device.as_str(), sale.as_str()), (*voided, *total)))
        .collect();
    for day in &mut workdays {
        let device = day.payload["source"]["device_id"].as_str().unwrap_or_default().to_string();
        let in_day: HashSet<String> = day.payload["sales"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|sale| field(sale, "id").to_string())
            .collect();
        for (_, sale, credit) in credits.iter().filter(|(d, sale, _)| *d == device && in_day.contains(sale)) {
            let Some(payload) = day.payload.as_object_mut() else { break };
            let list = payload.entry("creditSales").or_insert_with(|| Value::Array(Vec::new()));
            let Some(list) = list.as_array_mut() else { continue };
            list.retain(|entry| field(entry, "saleId") != sale);
            if let Some(amount) = credit.filter(|amount| *amount > 0) {
                list.push(serde_json::json!({ "id": format!("pc-{sale}"), "saleId": sale, "amount": amount }));
            }
        }
        if let Some(sales) = day.payload.get_mut("sales").and_then(Value::as_array_mut) {
            sales.retain_mut(|sale| {
                match current.get(&(device.as_str(), field(sale, "id"))) {
                    Some((true, _)) => false,
                    Some((false, total)) => {
                        sale["total"] = (*total).into();
                        true
                    }
                    None => true,
                }
            });
        }
    }
    Ok(workdays)
}

/// Lo que la pantalla usa de todas las jornadas del panel. Sin las líneas ni
/// los pagos de cada venta, que solo hacen falta al abrir un día: con ellos
/// viajaban más de 10 MB. Conserva la forma de la jornada.
const SUMMARY_PAYLOAD: &str = "payload || jsonb_build_object(
    'route', NULL,
    'cash', NULL,
    'customers_registered', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('key', c -> 'key')), '[]'::JSONB)
        FROM jsonb_array_elements(payload -> 'customers_registered') AS c),
    'visits', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id', v -> 'id',
            'sequence', v -> 'sequence',
            'planned_stop', v -> 'planned_stop',
            'customer_key', v -> 'customer_key',
            'customer_name', v -> 'customer_name',
            'arrived_at', v -> 'arrived_at',
            'departed_at', v -> 'departed_at',
            'outcome', v -> 'outcome',
            'no_sale_reason', v -> 'no_sale_reason',
            'location', NULL) ORDER BY n), '[]'::JSONB)
        FROM jsonb_array_elements(payload -> 'visits') WITH ORDINALITY AS x(v, n)),
    'sales', (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'id', s -> 'id',
            'visit_id', s -> 'visit_id',
            'customer_key', s -> 'customer_key',
            'created_at', s -> 'created_at',
            'status', s -> 'status',
            'total', s -> 'total',
            'items', '[]'::JSONB,
            'payments', '[]'::JSONB) ORDER BY n), '[]'::JSONB)
        FROM jsonb_array_elements(payload -> 'sales') WITH ORDINALITY AS x(s, n))
)";

/// Jornadas cuyo turno abrió entre `from` y `to`, completas. Si un turno llegó
/// en más de un archivo, vale el último.
pub async fn workday_board(
    pool: &PgPool,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<WorkdayBoard, AppError> {
    board(pool, from, to, "payload").await
}

/// Las mismas jornadas, resumidas (ver `SUMMARY_PAYLOAD`).
pub async fn workday_board_summary(
    pool: &PgPool,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<WorkdayBoard, AppError> {
    board(pool, from, to, SUMMARY_PAYLOAD).await
}

async fn board(
    pool: &PgPool,
    from: NaiveDate,
    to: NaiveDate,
    payload: &str,
) -> Result<WorkdayBoard, AppError> {
    if to < from || (to - from).num_days() > MAX_RANGE_DAYS {
        return Err(AppError::validation("Rango de fechas no válido"));
    }
    let today = sqlx::query_scalar("SELECT (NOW() AT TIME ZONE 'America/Bogota')::DATE")
        .fetch_one(pool)
        .await?;
    // En orden de llegada: de dos cierres de la misma venta vale el primero.
    let query = format!(
        "SELECT device_id, {payload} AS payload, result, received_on, complete FROM (
             SELECT DISTINCT ON (device_id, shift_id)
                    id, device_id, payload, result,
                    (created_at AT TIME ZONE 'America/Bogota')::DATE AS received_on,
                    NOT jsonb_path_exists(result, '$.rejected[*] ? (@.retryable != false)') AS complete
             FROM workday_sales_imports
             WHERE payload IS NOT NULL
               AND left(payload -> 'shift' ->> 'opened_at', 10) BETWEEN $1 AND $2
             ORDER BY device_id, shift_id, id DESC
         ) latest ORDER BY id"
    );
    let rows: Vec<BoardRow> = sqlx::query_as(&query)
        .bind(from.to_string())
        .bind(to.to_string())
        .fetch_all(pool)
        .await?;
    let workdays = with_current_sales(pool, without_left_out(rows)).await?;
    let absences = sqlx::query_as(
        "SELECT worker_id, day FROM field_absences WHERE day BETWEEN $1 AND $2 ORDER BY day",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await?;
    Ok(WorkdayBoard {
        today,
        workdays,
        absences,
    })
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct WorkerSales {
    /// Mes `AAAA-MM` en la zona horaria del negocio.
    pub month: String,
    pub worker_id: String,
    pub name: String,
    pub sales_count: i64,
    pub total: i64,
}

/// Ventas recibidas de cada vendedor en los últimos `months` meses, sin las
/// anuladas ni devueltas.
pub async fn worker_sales(pool: &PgPool, months: i32) -> Result<Vec<WorkerSales>, AppError> {
    let months = months.clamp(1, 36);
    Ok(sqlx::query_as(
        "SELECT to_char(s.created_at AT TIME ZONE cfg.timezone, 'YYYY-MM') AS month,
                w.id AS worker_id, w.name,
                COUNT(*)::BIGINT AS sales_count,
                COALESCE(SUM(s.total), 0)::BIGINT AS total
         FROM imported_workday_sales i
         JOIN workday_sales_imports x
           ON x.device_id = i.device_id AND x.export_id = i.source_export_id
         JOIN field_workers w ON w.id = x.worker_id
         JOIN sales s ON s.id = i.sale_id
         CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
         WHERE s.status = 'completed'
           AND s.created_at AT TIME ZONE cfg.timezone >=
               date_trunc('month', NOW() AT TIME ZONE cfg.timezone)
               - make_interval(months => $1 - 1)
         GROUP BY 1, 2, 3
         ORDER BY 1, 3",
    )
    .bind(months)
    .fetch_all(pool)
    .await?)
}

#[cfg(test)]
mod identity_tests {
    use super::unique_identity;

    fn others(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn sin_choque_no_cambia_nada() {
        let (id, name) = unique_identity("luis", "Luis Pérez", &others(&[("ana", "Ana López")]));
        assert_eq!((id.as_str(), name.as_str()), ("luis", "Luis Pérez"));
    }

    #[test]
    fn nombre_repetido_recibe_numero_sin_importar_tildes_ni_mayusculas() {
        let (id, name) = unique_identity("ana2", "ANA LOPEZ", &others(&[("ana", "Ana López")]));
        assert_eq!(id, "ana2");
        assert_eq!(name, "ANA LOPEZ 2");
    }

    #[test]
    fn id_que_da_la_misma_carpeta_recibe_numero() {
        // «Ana» y «ana» son la misma carpeta en Windows.
        let (id, _) = unique_identity("Ana", "Otra Ana", &others(&[("ana", "Ana López")]));
        assert_eq!(id, "Ana-2");
        // «a b» y «a_b» también: el espacio pasa a «_».
        let (id, _) = unique_identity("a b", "X", &others(&[("a_b", "Y")]));
        assert_eq!(id, "a b-2");
    }

    #[test]
    fn busca_el_primer_numero_libre() {
        let existing = others(&[("ana", "Ana"), ("ana-2", "Ana 2"), ("ana-3", "Ana 3")]);
        let (id, name) = unique_identity("ana", "Ana", &existing);
        assert_eq!((id.as_str(), name.as_str()), ("ana-4", "Ana 4"));
    }

    #[test]
    fn respeta_el_maximo_de_100_caracteres() {
        let long = "x".repeat(100);
        let (id, _) = unique_identity(&long, "N", &others(&[(&long, "M")]));
        assert_eq!(id.chars().count(), 100);
        assert!(id.ends_with("-2"));
    }
}

/// Resultado de reasignar varias tiendas de una vez.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BatchAssignResult {
    /// Tiendas que cambiaron de encargado.
    pub moved: usize,
    /// Tiendas que ya tenían ese encargado (no se tocan).
    pub unchanged: usize,
}

/// ADM-13: asigna (o con `None`, deja sin encargado) varias tiendas en **una** transacción: o pasan todas
/// o ninguna. Un solo evento de auditoría con las tiendas movidas y su encargado anterior. Las visitas de
/// la agenda del encargado anterior ya no se publican (la tienda dejó de ser suya), igual que al
/// reasignar de una en una.
pub async fn assign_stores_batch(
    pool: &PgPool,
    customer_ids: Vec<i32>,
    worker_id: Option<String>,
) -> Result<BatchAssignResult, AppError> {
    let mut ids = customer_ids;
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Err(AppError::validation("Elige al menos una tienda"));
    }
    if ids.len() > 1000 {
        return Err(AppError::validation("Se pueden mover hasta 1000 tiendas a la vez"));
    }
    let mut tx = pool.begin().await?;
    if let Some(worker) = &worker_id {
        let active: Option<bool> = sqlx::query_scalar("SELECT is_active FROM field_workers WHERE id = $1 FOR SHARE")
            .bind(worker)
            .fetch_optional(&mut *tx)
            .await?;
        if active != Some(true) {
            return Err(AppError::validation("El trabajador no existe o está inactivo"));
        }
    }
    let found: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM customers WHERE id = ANY($1) AND is_active")
        .bind(&ids)
        .fetch_one(&mut *tx)
        .await?;
    if found != i64::try_from(ids.len()).unwrap_or(i64::MAX) {
        return Err(AppError::validation("Alguna tienda no existe o está inactiva; no se movió ninguna"));
    }
    // Quién la tenía (bloqueando las filas para que dos lotes a la vez no se pisen).
    let before: Vec<(i32, String)> = sqlx::query_as(
        "SELECT customer_id, worker_id FROM route_assignments WHERE customer_id = ANY($1) ORDER BY customer_id FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    let previous: std::collections::HashMap<i32, String> = before.into_iter().collect();
    let changing: Vec<i32> = ids
        .iter()
        .copied()
        .filter(|id| previous.get(id).map(String::as_str) != worker_id.as_deref())
        .collect();
    match &worker_id {
        Some(worker) => {
            sqlx::query(
                "INSERT INTO route_assignments (customer_id, worker_id)
                 SELECT c, $2 FROM unnest($1::int[]) AS c
                 ON CONFLICT (customer_id) DO UPDATE SET worker_id = EXCLUDED.worker_id, assigned_at = NOW()
                 WHERE route_assignments.worker_id <> EXCLUDED.worker_id",
            )
            .bind(&changing)
            .bind(worker)
            .execute(&mut *tx)
            .await?;
        }
        None => {
            sqlx::query("DELETE FROM route_assignments WHERE customer_id = ANY($1)").bind(&changing).execute(&mut *tx).await?;
        }
    }
    if !changing.is_empty() {
        let moves: Vec<Value> = changing
            .iter()
            .map(|id| json!({ "customer_id": id, "previous_worker_id": previous.get(id) }))
            .collect();
        audit_repository::insert_event(
            &mut tx,
            team_event(
                "route_store.assign_batch",
                "route_store",
                worker_id.clone().unwrap_or_else(|| "sin-asignar".into()),
                format!(
                    "{} tienda(s) {} ",
                    changing.len(),
                    match &worker_id {
                        Some(worker) => format!("asignadas a {worker}"),
                        None => "dejadas sin encargado".to_string(),
                    }
                ),
                json!({ "worker_id": worker_id, "moves": moves }),
            ),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(BatchAssignResult { moved: changing.len(), unchanged: ids.len() - changing.len() })
}
