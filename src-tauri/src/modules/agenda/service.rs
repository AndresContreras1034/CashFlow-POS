use std::collections::HashMap;

use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::plan::{self, AgendaItemInput, CleanItem, DeliveryDetail, DeliveryEntry, DeliveryItem, TemplateEntry};
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;

// ───────────────────────── Tipos para la pantalla ─────────────────────────

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AgendaWorker {
    pub id: String,
    pub name: String,
    /// Entregador vinculado a este trabajador (su celular recibe las entregas de sus rutas).
    pub driver_id: Option<i32>,
    pub driver_name: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AgendaDriver {
    pub id: i32,
    pub name: String,
    pub linked_worker_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AgendaOverview {
    pub workers: Vec<AgendaWorker>,
    pub drivers: Vec<AgendaDriver>,
}

#[derive(Debug, Serialize)]
pub struct AgendaEntry {
    pub id: Uuid,
    pub kind: String,
    pub store_id: Option<i32>,
    pub store_name: Option<String>,
    pub text: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct AgendaDelivery {
    pub sale_id: i32,
    pub date: NaiveDate,
    pub store_id: Option<i32>,
    pub store_name: Option<String>,
    pub sale_ref: String,
    pub amount_due: i64,
    /// Fiado que se cobra al entregar (id del celular que vendió).
    pub credit_id: Option<String>,
    pub route_name: String,
    /// `delivered`, `not_delivered` o `None` (pendiente).
    pub result_status: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AgendaDay {
    pub weekday: u8,
    pub items: Vec<AgendaEntry>,
    pub deliveries: Vec<AgendaDelivery>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AssignableStore {
    pub customer_id: i32,
    pub name: String,
    pub address: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AgendaView {
    pub worker_id: Option<String>,
    pub driver_id: Option<i32>,
    pub name: String,
    /// `seller` o `deliverer`.
    pub role: &'static str,
    /// ¿Se publica al celular? Un entregador sin trabajador vinculado no tiene celular.
    pub publishable: bool,
    /// Rol de cada día (1..7 → seller|deliverer|both); sin fila = el rol de siempre.
    pub day_roles: std::collections::BTreeMap<u8, &'static str>,
    pub days: Vec<AgendaDay>,
    pub assignable_stores: Vec<AssignableStore>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DeliveryResultView {
    pub sale_id: i32,
    pub status: String,
    pub reason: Option<String>,
    pub note: Option<String>,
    pub at: DateTime<Utc>,
    pub collected: Option<i64>,
    pub worker_name: String,
    /// Entrega parcial (solo registro) y el detalle por renglón: `[{lineId, name, ordered_milli, delivered_milli}]`.
    pub partial: bool,
    pub partial_items: Option<Value>,
}

// ───────────────────────── Auditoría ─────────────────────────

async fn audit(conn: &mut PgConnection, action: &str, entity: String, summary: String, metadata: Value) -> Result<(), AppError> {
    audit_repository::insert_event(
        conn,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: action.to_string(),
            outcome: AuditOutcome::Success,
            actor: session::current_actor(),
            entity_type: Some("worker_agenda".to_string()),
            entity_id: Some(entity),
            summary,
            changes: None,
            metadata: Some(metadata),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

fn check_weekday(weekday: i16) -> Result<(), AppError> {
    if (1..=7).contains(&weekday) {
        Ok(())
    } else {
        Err(AppError::validation("El día debe estar entre 1 (lunes) y 7 (domingo)"))
    }
}

// ───────────────────────── Lecturas ─────────────────────────

pub async fn overview(pool: &PgPool) -> Result<AgendaOverview, AppError> {
    let workers = sqlx::query_as(
        "SELECT w.id, w.name, l.driver_id, d.name AS driver_name
         FROM field_workers w
         LEFT JOIN agenda_driver_links l ON l.worker_id = w.id
         LEFT JOIN delivery_drivers d ON d.id = l.driver_id
         WHERE w.is_active ORDER BY lower(w.name), w.id",
    )
    .fetch_all(pool)
    .await?;
    let drivers = sqlx::query_as(
        "SELECT d.id, d.name, l.worker_id AS linked_worker_id
         FROM delivery_drivers d LEFT JOIN agenda_driver_links l ON l.driver_id = d.id
         WHERE d.is_active ORDER BY lower(d.name), d.id",
    )
    .fetch_all(pool)
    .await?;
    Ok(AgendaOverview { workers, drivers })
}

/// Cuántos días sigue saliendo en el celular una entrega vencida que nadie marcó.
pub const LATE_DAYS: i64 = 30;

/// Día en que se muestra lo vencido: hoy, o mañana si ya es de noche. En domingo solo si hay rutas de domingo.
pub async fn late_target(pool: &PgPool, now: chrono::NaiveDateTime) -> Result<NaiveDate, AppError> {
    use chrono::Timelike;
    let mut day = if now.time().hour() >= 18 { now.date() + chrono::Duration::days(1) } else { now.date() };
    if day.weekday() == chrono::Weekday::Sun {
        let sunday_route: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM delivery_routes WHERE weekday = 7 AND is_active)",
        )
        .fetch_one(pool)
        .await?;
        if !sunday_route {
            day += chrono::Duration::days(1);
        }
    }
    Ok(day)
}

/// Entregas (ventas con día y ruta) de un entregador entre dos fechas, en orden de ruta.
pub async fn driver_deliveries(
    pool: &PgPool,
    driver_id: i32,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<Vec<AgendaDelivery>, AppError> {
    Ok(sqlx::query_as(
        "SELECT s.id AS sale_id, s.delivery_date AS date, s.customer_id AS store_id, c.name AS store_name,
                COALESCE(iw.source_invoice, '#' || s.id::text) AS sale_ref,
                -- Por cobrar = total − pagado − fiado activo: lo fiado ya está acordado (va a Fiados),
                -- no se le pide cobrar al entregador. Un fiado anulado vuelve a contar como deuda.
                -- El fiado «al entregar» sí se cobra: de él solo se resta lo ya abonado o devuelto.
                GREATEST(s.total
                    - COALESCE((SELECT SUM(p.amount) FROM sale_payments p WHERE p.sale_id = s.id), 0)
                    - COALESCE((SELECT SUM(CASE WHEN f.on_delivery THEN f.returned + COALESCE((
                                        SELECT SUM(fp.amount) FROM fiado_payments fp
                                        WHERE fp.fiado_id = f.id AND fp.status = 'active'), 0)
                                    ELSE f.total END) FROM fiados f
                                JOIN imported_workday_sales iwf
                                  ON iwf.device_id = f.device_id AND iwf.source_sale_id = f.source_sale_id
                                WHERE iwf.sale_id = s.id AND f.status = 'active'), 0), 0)::BIGINT
                    AS amount_due,
                (SELECT f.source_credit_id FROM fiados f
                   JOIN imported_workday_sales iwc
                     ON iwc.device_id = f.device_id AND iwc.source_sale_id = f.source_sale_id
                  WHERE iwc.sale_id = s.id AND f.status = 'active' AND f.on_delivery LIMIT 1) AS credit_id,
                r.name AS route_name,
                -- Una entrega parcial reprogramada a un día posterior vuelve a estar pendiente: falta el resto.
                (SELECT CASE WHEN dr.partial AND (dr.at AT TIME ZONE 'America/Bogota')::DATE < s.delivery_date
                             THEN NULL ELSE dr.status END
                   FROM delivery_results dr WHERE dr.sale_id = s.id
                  ORDER BY dr.at DESC, dr.received_at DESC LIMIT 1) AS result_status
         FROM sales s
         JOIN delivery_routes r ON r.id = s.delivery_route_id AND r.driver_id = $1
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN delivery_route_stops st ON st.route_id = r.id AND st.customer_id = s.customer_id
         LEFT JOIN LATERAL (SELECT source_invoice FROM imported_workday_sales WHERE sale_id = s.id LIMIT 1) iw ON TRUE
         WHERE s.status = 'completed' AND s.delivery_date BETWEEN $2 AND $3
         ORDER BY s.delivery_date, COALESCE(st.position, 2147483647), s.id",
    )
    .bind(driver_id)
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await?)
}

#[derive(Debug, sqlx::FromRow)]
struct TemplateRow {
    id: Uuid,
    weekday: i16,
    kind: String,
    store_id: Option<i32>,
    store_name: Option<String>,
    text: Option<String>,
    active: bool,
}

/// Plantilla de un trabajador, con el nombre de la tienda.
async fn template_rows(pool: &PgPool, worker_id: &str) -> Result<Vec<TemplateRow>, AppError> {
    Ok(sqlx::query_as(
        "SELECT i.id, i.weekday, i.kind, i.store_id, c.name AS store_name, i.text, i.active
         FROM worker_agenda_items i LEFT JOIN customers c ON c.id = i.store_id
         WHERE i.worker_id = $1 ORDER BY i.weekday, i.position, i.id",
    )
    .bind(worker_id)
    .fetch_all(pool)
    .await?)
}

/// Agenda de un trabajador (con su plantilla) o de un entregador sin trabajador (solo entregas).
pub async fn get_agenda(
    pool: &PgPool,
    worker_id: Option<String>,
    driver_id: Option<i32>,
    today: NaiveDate,
) -> Result<AgendaView, AppError> {
    let (name, worker_id, driver_id) = match (&worker_id, driver_id) {
        (Some(id), _) => {
            let row: Option<(String, Option<i32>)> = sqlx::query_as(
                "SELECT w.name, l.driver_id FROM field_workers w
                 LEFT JOIN agenda_driver_links l ON l.worker_id = w.id WHERE w.id = $1",
            )
            .bind(id)
            .fetch_optional(pool)
            .await?;
            let (name, driver) = row.ok_or_else(|| AppError::not_found("El trabajador no existe"))?;
            (name, Some(id.clone()), driver)
        }
        (None, Some(driver)) => {
            let row: Option<(String, Option<String>)> = sqlx::query_as(
                "SELECT d.name, l.worker_id FROM delivery_drivers d
                 LEFT JOIN agenda_driver_links l ON l.driver_id = d.id WHERE d.id = $1",
            )
            .bind(driver)
            .fetch_optional(pool)
            .await?;
            let (name, linked) = row.ok_or_else(|| AppError::not_found("El entregador no existe"))?;
            (name, linked, Some(driver))
        }
        (None, None) => return Err(AppError::validation("Elige un trabajador o un entregador")),
    };
    let mut days: Vec<AgendaDay> = (1..=7u8).map(|weekday| AgendaDay { weekday, items: Vec::new(), deliveries: Vec::new() }).collect();
    let mut assignable_stores = Vec::new();
    if let Some(worker) = &worker_id {
        for row in template_rows(pool, worker).await? {
            if let Some(day) = days.get_mut(usize::try_from(row.weekday - 1).unwrap_or(usize::MAX)) {
                day.items.push(AgendaEntry {
                    id: row.id,
                    kind: row.kind,
                    store_id: row.store_id,
                    store_name: row.store_name,
                    text: row.text,
                    active: row.active,
                });
            }
        }
        assignable_stores = sqlx::query_as(
            "SELECT c.id AS customer_id, c.name, c.address FROM route_assignments a
             JOIN customers c ON c.id = a.customer_id AND c.is_active
             WHERE a.worker_id = $1 ORDER BY lower(c.name), c.id",
        )
        .bind(worker)
        .fetch_all(pool)
        .await?;
    }
    if let Some(driver) = driver_id {
        for delivery in driver_deliveries(pool, driver, today, today + Duration::days(6)).await? {
            let index = usize::try_from(delivery.date.weekday().num_days_from_monday()).unwrap_or(0);
            days[index].deliveries.push(delivery);
        }
    }
    let deliverer = driver_id.is_some();
    Ok(AgendaView {
        publishable: worker_id.is_some(),
        role: if deliverer { "deliverer" } else { "seller" },
        day_roles: match &worker_id {
            Some(worker) => super::day_roles::list(pool, worker).await?,
            None => Default::default(),
        },
        worker_id,
        driver_id,
        name,
        days,
        assignable_stores,
    })
}

#[derive(Debug, sqlx::FromRow)]
struct PublishRow {
    worker_id: String,
    id: Uuid,
    weekday: i16,
    kind: String,
    store_id: Option<i32>,
    store_name: Option<String>,
    text: Option<String>,
    position: i32,
}

/// Entradas de plantilla listas para publicar (activas, con tienda activa y asignada).
pub async fn publishable_template(pool: &PgPool) -> Result<Vec<(String, TemplateEntry)>, AppError> {
    let rows: Vec<PublishRow> = sqlx::query_as(
        "SELECT i.worker_id, i.id, i.weekday, i.kind, i.store_id, c.name AS store_name, i.text, i.position
         FROM worker_agenda_items i
         JOIN field_workers w ON w.id = i.worker_id AND w.is_active
         LEFT JOIN customers c ON c.id = i.store_id
         WHERE i.active
           AND (i.kind = 'task' OR (c.is_active AND EXISTS (
                SELECT 1 FROM route_assignments a WHERE a.customer_id = i.store_id AND a.worker_id = i.worker_id)))
         ORDER BY i.worker_id, i.weekday, i.position, i.id",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            (
                r.worker_id,
                TemplateEntry {
                    id: r.id,
                    weekday: u8::try_from(r.weekday).unwrap_or(0),
                    kind: r.kind,
                    store_id: r.store_id,
                    store_name: r.store_name.map(|n| n.chars().take(120).collect()),
                    text: r.text,
                    position: r.position,
                },
            )
        })
        .collect())
}

/// (cliente, teléfono, dirección, latitud, longitud)
type ContactRow = (i32, Option<String>, Option<String>, Option<f64>, Option<f64>);
/// (venta, renglón, producto, nombre, atributos, milésimas)
type LineRow = (i32, i32, Option<i32>, String, Option<String>, i64);

/// Contacto, mapa y renglones de las entregas (QOE-10), en **dos** consultas para todas.
/// Los renglones solo van para hoy y mañana; las demás entregas llevan contacto sin pedido.
pub async fn delivery_details(
    pool: &PgPool,
    deliveries: &[AgendaDelivery],
    today: NaiveDate,
) -> Result<HashMap<i32, DeliveryDetail>, AppError> {
    let stores: Vec<i32> = deliveries.iter().filter_map(|d| d.store_id).collect();
    let contacts: Vec<ContactRow> = sqlx::query_as(
        "SELECT c.id, c.phone, c.address,
                COALESCE(c.latitude, w.latitude), COALESCE(c.longitude, w.longitude)
           FROM customers c
           LEFT JOIN LATERAL (SELECT latitude, longitude FROM workday_customers
                               WHERE customer_id = c.id AND latitude IS NOT NULL AND longitude IS NOT NULL
                               ORDER BY created_at DESC LIMIT 1) w ON c.latitude IS NULL OR c.longitude IS NULL
          WHERE c.id = ANY($1)",
    )
    .bind(&stores)
    .fetch_all(pool)
    .await?;
    let contacts: HashMap<i32, _> = contacts.into_iter().map(|c| (c.0, c)).collect();
    // Los siete días: el PC casi siempre está apagado y el celular necesita el pedido desde que se publica.
    // Si el archivo no cabe, `fit_detail` recorta primero lo más lejano.
    let near: Vec<i32> = deliveries.iter().map(|d| d.sale_id).collect();
    let lines: Vec<LineRow> = sqlx::query_as(
        "SELECT si.sale_id, si.id, v.product_id, p.name,
                (SELECT string_agg(a.value, ', ' ORDER BY a.key)
                   FROM jsonb_each_text(v.attributes) a WHERE a.value <> ''),
                -- De una parcial reprogramada viaja solo lo que falta.
                COALESCE(si.quantity_milli, si.quantity::BIGINT * 1000)
                  - COALESCE((SELECT (e->>'delivered_milli')::BIGINT
                                FROM (SELECT r.partial_items FROM delivery_results r
                                       WHERE r.sale_id = si.sale_id AND r.partial ORDER BY r.at DESC, r.received_at DESC LIMIT 1) last,
                                     jsonb_array_elements(last.partial_items) e
                               WHERE e->>'lineId' = si.id::text), 0)
           FROM sale_items si
           JOIN product_variants v ON v.id = si.variant_id
           JOIN products p ON p.id = v.product_id
          WHERE si.sale_id = ANY($1) ORDER BY si.sale_id, si.id",
    )
    .bind(&near)
    .fetch_all(pool)
    .await?;
    let mut items: HashMap<i32, Vec<DeliveryItem>> = HashMap::new();
    for (sale_id, line_id, product_id, name, attributes, milli) in lines {
        let label = match attributes.filter(|a| !a.is_empty()) {
            Some(attributes) => format!("{name} ({attributes})"),
            None => name,
        };
        if let Some(item) = DeliveryItem::new(line_id, product_id, &label, milli) {
            items.entry(sale_id).or_default().push(item);
        }
    }
    let mut out = HashMap::new();
    for delivery in deliveries {
        let contact = delivery.store_id.and_then(|id| contacts.get(&id));
        let day_offset = (delivery.date - today).num_days().clamp(0, 6) as u8;
        let detail = DeliveryDetail {
            phone: contact.and_then(|c| c.1.clone()),
            address: contact.and_then(|c| c.2.clone()),
            latitude: contact.and_then(|c| c.3),
            longitude: contact.and_then(|c| c.4),
            items: Some(items.remove(&delivery.sale_id).unwrap_or_default()),
            items_truncated: false,
            day_offset,
        };
        out.insert(delivery.sale_id, detail.clean());
    }
    Ok(out)
}

pub fn to_delivery_entry(delivery: &AgendaDelivery) -> DeliveryEntry {
    DeliveryEntry {
        sale_id: delivery.sale_id,
        weekday: u8::try_from(delivery.date.weekday().number_from_monday()).unwrap_or(0),
        store_id: delivery.store_id,
        // Los topes del celular: un nombre más largo hacía que la entrega no llegara.
        store_name: delivery.store_name.as_ref().map(|n| n.chars().take(120).collect()),
        sale_ref: delivery.sale_ref.chars().take(60).collect(),
        amount_due: delivery.amount_due,
        credit_id: delivery.credit_id.clone(),
        detail: None,
    }
}

/// Último resultado de cada venta con entrega en la semana que empieza en `monday`.
pub async fn week_results(pool: &PgPool, monday: NaiveDate) -> Result<Vec<DeliveryResultView>, AppError> {
    Ok(sqlx::query_as(
        "SELECT DISTINCT ON (r.sale_id) r.sale_id, r.status, r.reason, r.note, r.at, r.collected, r.worker_name,
                r.partial, r.partial_items
         FROM delivery_results r JOIN sales s ON s.id = r.sale_id
         WHERE (r.status = 'delivered' AND s.delivery_date BETWEEN $1 AND $2
                AND NOT EXISTS (SELECT 1 FROM delivery_results l WHERE l.sale_id = r.sale_id
                                  AND l.status = 'not_delivered' AND l.at > r.at))
            OR (r.status = 'not_delivered' AND (r.at AT TIME ZONE 'America/Bogota')::DATE BETWEEN $1 AND $2)
         ORDER BY r.sale_id, r.at DESC, r.received_at DESC",
    )
    .bind(monday)
    .bind(monday + Duration::days(6))
    .fetch_all(pool)
    .await?)
}

// ───────────────────────── Escrituras ─────────────────────────

async fn lock_worker(conn: &mut PgConnection, worker_id: &str) -> Result<String, AppError> {
    sqlx::query_scalar("SELECT name FROM field_workers WHERE id = $1 FOR UPDATE")
        .bind(worker_id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| AppError::not_found("El trabajador no existe"))
}

#[derive(Debug, sqlx::FromRow)]
struct DayRow {
    id: Uuid,
    kind: String,
    store_id: Option<i32>,
    text: Option<String>,
    active: bool,
    position: i32,
}

async fn day_items(conn: &mut PgConnection, worker_id: &str, weekday: i16) -> Result<Vec<CleanItem>, AppError> {
    let rows: Vec<DayRow> = sqlx::query_as(
        "SELECT id, kind, store_id, text, active, position FROM worker_agenda_items
         WHERE worker_id = $1 AND weekday = $2 ORDER BY position, id",
    )
    .bind(worker_id)
    .bind(weekday)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| CleanItem {
            id: r.id,
            kind: if r.kind == "visit" { "visit" } else { "task" },
            store_id: r.store_id,
            text: r.text,
            active: r.active,
            position: r.position,
        })
        .collect())
}

/// Reemplaza el día completo (el orden de la lista es el del día). Cada visita debe ser
/// una tienda activa asignada al trabajador.
async fn write_day(conn: &mut PgConnection, worker_id: &str, weekday: i16, items: &[CleanItem]) -> Result<(), AppError> {
    let stores: Vec<i32> = items.iter().filter_map(|i| i.store_id).collect();
    if !stores.is_empty() {
        let ok: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM route_assignments a JOIN customers c ON c.id = a.customer_id AND c.is_active
             WHERE a.worker_id = $1 AND a.customer_id = ANY($2)",
        )
        .bind(worker_id)
        .bind(&stores)
        .fetch_one(&mut *conn)
        .await?;
        if ok != i64::try_from(stores.len()).unwrap_or(-1) {
            return Err(AppError::validation(
                "Alguna tienda no está asignada a este trabajador o está inactiva. Asígnala primero en Trabajadores.",
            ));
        }
    }
    sqlx::query("DELETE FROM worker_agenda_items WHERE worker_id = $1 AND weekday = $2")
        .bind(worker_id)
        .bind(weekday)
        .execute(&mut *conn)
        .await?;
    for item in items {
        sqlx::query(
            "INSERT INTO worker_agenda_items (id, worker_id, weekday, kind, store_id, text, position, active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(item.id)
        .bind(worker_id)
        .bind(weekday)
        .bind(item.kind)
        .bind(item.store_id)
        .bind(&item.text)
        .bind(item.position)
        .bind(item.active)
        .execute(&mut *conn)
        .await
        .map_err(|e| match e {
            sqlx::Error::Database(ref db) if db.is_unique_violation() => {
                AppError::validation("Una tienda no puede estar dos veces el mismo día")
            }
            other => other.into(),
        })?;
    }
    Ok(())
}

pub async fn save_day(
    pool: &PgPool,
    worker_id: &str,
    weekday: i16,
    items: Vec<AgendaItemInput>,
) -> Result<(), AppError> {
    check_weekday(weekday)?;
    let clean = plan::validate_day(&items).map_err(|m| AppError::validation(&m))?;
    let mut tx = pool.begin().await?;
    let name = lock_worker(&mut tx, worker_id).await?;
    write_day(&mut tx, worker_id, weekday, &clean).await?;
    audit(&mut tx, "agenda.save_day", worker_id.to_string(),
        format!("Agenda de {name}: día {weekday} guardado con {} elemento(s)", clean.len()),
        json!({ "weekday": weekday, "items": clean.len() })).await?;
    tx.commit().await?;
    Ok(())
}

/// Copia un día a otro. Con `replace` el destino queda igual al origen; sin él, se
/// agregan al final los elementos que el destino no tenga (una tienda no se repite).
pub async fn copy_day(
    pool: &PgPool,
    worker_id: &str,
    from_weekday: i16,
    to_weekday: i16,
    replace: bool,
) -> Result<usize, AppError> {
    check_weekday(from_weekday)?;
    check_weekday(to_weekday)?;
    if from_weekday == to_weekday {
        return Err(AppError::validation("Elige un día de destino distinto al de origen"));
    }
    let mut tx = pool.begin().await?;
    let name = lock_worker(&mut tx, worker_id).await?;
    let source = day_items(&mut tx, worker_id, from_weekday).await?;
    let keep = if replace { Vec::new() } else { day_items(&mut tx, worker_id, to_weekday).await? };
    let merged = plan::copy_items(&source, &keep, true);
    if merged.len() > plan::MAX_ITEMS_PER_DAY {
        return Err(AppError::validation(&format!("Un día admite hasta {} elementos", plan::MAX_ITEMS_PER_DAY)));
    }
    write_day(&mut tx, worker_id, to_weekday, &merged).await?;
    audit(&mut tx, "agenda.copy_day", worker_id.to_string(),
        format!("Agenda de {name}: día {from_weekday} copiado al {to_weekday}"),
        json!({ "from": from_weekday, "to": to_weekday, "replace": replace, "items": merged.len() })).await?;
    tx.commit().await?;
    Ok(merged.len())
}

/// Vincula (o desvincula, con `None`) un entregador a un trabajador del celular.
pub async fn link_driver(pool: &PgPool, driver_id: i32, worker_id: Option<String>) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    let exists: Option<i32> = sqlx::query_scalar("SELECT id FROM delivery_drivers WHERE id = $1 FOR UPDATE")
        .bind(driver_id)
        .fetch_optional(&mut *tx)
        .await?;
    if exists.is_none() {
        return Err(AppError::not_found("El entregador no existe"));
    }
    // Quien deja de ser el trabajador de este entregador ya no puede repartir ningún día.
    let previous: Option<String> = sqlx::query_scalar("SELECT worker_id FROM agenda_driver_links WHERE driver_id = $1")
        .bind(driver_id)
        .fetch_optional(&mut *tx)
        .await?;
    if let Some(previous) = previous.filter(|p| Some(p) != worker_id.as_ref()) {
        super::day_roles::clear_delivery_roles(&mut tx, &previous).await?;
    }
    match &worker_id {
        None => {
            sqlx::query("DELETE FROM agenda_driver_links WHERE driver_id = $1")
                .bind(driver_id)
                .execute(&mut *tx)
                .await?;
        }
        Some(worker) => {
            lock_worker(&mut tx, worker).await?;
            let taken: Option<i32> = sqlx::query_scalar(
                "SELECT driver_id FROM agenda_driver_links WHERE worker_id = $1 AND driver_id <> $2",
            )
            .bind(worker)
            .bind(driver_id)
            .fetch_optional(&mut *tx)
            .await?;
            if taken.is_some() {
                return Err(AppError::validation("Ese trabajador ya está vinculado a otro entregador"));
            }
            sqlx::query(
                "INSERT INTO agenda_driver_links (driver_id, worker_id) VALUES ($1, $2)
                 ON CONFLICT (driver_id) DO UPDATE SET worker_id = EXCLUDED.worker_id, linked_at = NOW()",
            )
            .bind(driver_id)
            .bind(worker)
            .execute(&mut *tx)
            .await?;
        }
    }
    audit(&mut tx, "agenda.link_driver", driver_id.to_string(),
        format!("Entregador {driver_id} vinculado a {}", worker_id.as_deref().unwrap_or("nadie")),
        json!({ "driver_id": driver_id, "worker_id": worker_id })).await?;
    tx.commit().await?;
    Ok(())
}
