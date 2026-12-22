//! Lista y atención de los informes de devolución de vendedores (solo administrador).

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{types::Json, PgPool};

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;

const STATUSES: [&str; 3] = ["pendiente", "atendido", "descartado"];
const MAX_PAGE_SIZE: i64 = 100;

#[derive(Debug, Default, Deserialize)]
pub struct ReportFilter {
    pub status: Option<String>,
    pub worker_id: Option<String>,
    /// Texto contenido en el nombre de la tienda.
    pub store: Option<String>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ReportItem {
    pub product_id: Option<String>,
    pub name: String,
    pub quantity: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SellerReport {
    pub id: i64,
    pub report_id: String,
    pub worker_id: String,
    pub worker_name: String,
    pub store_id: Option<String>,
    pub store_name: String,
    /// Cliente del PC al que corresponde la tienda, si se puede deducir.
    pub customer_id: Option<i32>,
    pub report_date: NaiveDate,
    pub reported_at: DateTime<Utc>,
    pub reason_code: String,
    pub note: Option<String>,
    pub status: String,
    pub sale_return_id: Option<i64>,
    pub handled_by: Option<String>,
    pub handled_at: Option<DateTime<Utc>>,
    pub handled_note: Option<String>,
    pub items: Json<Vec<ReportItem>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ReportWorker {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct ReportList {
    pub data: Vec<SellerReport>,
    pub total: i64,
    pub page: i64,
    pub total_pages: i64,
    /// Pendientes en total (sin filtros): el contador de la sección.
    pub pending_total: i64,
    pub workers: Vec<ReportWorker>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RejectedReport {
    pub id: i64,
    pub worker_name: String,
    pub export_id: String,
    pub report_id: String,
    pub reason: String,
    pub received_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct ResolveDto {
    /// `atendido` o `descartado`.
    pub action: String,
    pub note: Option<String>,
    /// Devolución creada a partir del informe (solo con `atendido`).
    pub sale_return_id: Option<i64>,
    pub performed_by: Option<String>,
}

const SELECT: &str = "SELECT r.id, r.report_id::text AS report_id, r.worker_id, r.worker_name,
        r.store_id, r.store_name,
        CASE WHEN r.store_id ~ '^TDA:[0-9]{1,9}$' THEN substr(r.store_id, 5)::int
             ELSE (SELECT w.customer_id FROM workday_customers w
                   WHERE w.device_id = r.device_id AND w.customer_key = r.store_id LIMIT 1)
        END AS customer_id,
        r.report_date, r.reported_at, r.reason_code, r.note, r.status, r.sale_return_id,
        r.handled_by, r.handled_at, r.handled_note,
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'product_id', i.product_id, 'name', i.name, 'quantity', i.quantity)
                  ORDER BY i.id)
                  FROM seller_return_report_items i WHERE i.report_pk = r.id), '[]'::jsonb) AS items
     FROM seller_return_reports r";

pub async fn list(pool: &PgPool, filter: ReportFilter) -> Result<ReportList, AppError> {
    let status = filter.status.filter(|s| !s.is_empty());
    if let Some(status) = &status {
        if !STATUSES.contains(&status.as_str()) {
            return Err(AppError::validation("Estado de informe no válido"));
        }
    }
    let worker = filter.worker_id.filter(|s| !s.is_empty());
    let store = filter
        .store
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let (Some(from), Some(to)) = (filter.date_from, filter.date_to) {
        if from > to {
            return Err(AppError::validation(
                "La fecha inicial no puede ser posterior a la final",
            ));
        }
    }
    let page_size = filter.page_size.unwrap_or(20).clamp(1, MAX_PAGE_SIZE);
    let page = filter.page.unwrap_or(1).max(1);

    const WHERE: &str = " WHERE ($1::text IS NULL OR r.status = $1)
          AND ($2::text IS NULL OR r.worker_id = $2)
          AND ($3::text IS NULL OR r.store_name ILIKE '%' || replace(replace(replace($3, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')
          AND ($4::date IS NULL OR r.report_date >= $4)
          AND ($5::date IS NULL OR r.report_date <= $5)";
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM seller_return_reports r{WHERE}"
    ))
    .bind(&status)
    .bind(&worker)
    .bind(&store)
    .bind(filter.date_from)
    .bind(filter.date_to)
    .fetch_one(pool)
    .await?;
    let data: Vec<SellerReport> = sqlx::query_as(&format!(
        "{SELECT}{WHERE} ORDER BY (r.status = 'pendiente') DESC, r.report_date DESC, r.id DESC
         LIMIT $6 OFFSET $7"
    ))
    .bind(&status)
    .bind(&worker)
    .bind(&store)
    .bind(filter.date_from)
    .bind(filter.date_to)
    .bind(page_size)
    .bind((page - 1) * page_size)
    .fetch_all(pool)
    .await?;
    let pending_total = pending_count(pool).await?;
    let workers = sqlx::query_as(
        "SELECT worker_id AS id, MAX(worker_name) AS name FROM seller_return_reports
         GROUP BY worker_id ORDER BY MAX(worker_name)",
    )
    .fetch_all(pool)
    .await?;
    Ok(ReportList {
        data,
        total,
        page,
        total_pages: (total + page_size - 1) / page_size,
        pending_total,
        workers,
    })
}

pub async fn pending_count(pool: &PgPool) -> Result<i64, AppError> {
    Ok(
        sqlx::query_scalar("SELECT COUNT(*) FROM seller_return_reports WHERE status = 'pendiente'")
            .fetch_one(pool)
            .await?,
    )
}

pub async fn list_rejected(pool: &PgPool) -> Result<Vec<RejectedReport>, AppError> {
    Ok(sqlx::query_as(
        "SELECT id, worker_name, export_id, report_id, reason, received_at
         FROM seller_return_report_rejections ORDER BY id DESC LIMIT 50",
    )
    .fetch_all(pool)
    .await?)
}

fn clean_note(note: Option<String>) -> Result<Option<String>, AppError> {
    let Some(note) = note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) else {
        return Ok(None);
    };
    if note.chars().count() > 500 {
        return Err(AppError::validation("La nota admite hasta 500 caracteres"));
    }
    if note.contains(['<', '>']) {
        return Err(AppError::validation(
            "La nota no puede llevar etiquetas HTML",
        ));
    }
    Ok(Some(note))
}

pub async fn resolve(pool: &PgPool, id: i64, dto: ResolveDto) -> Result<SellerReport, AppError> {
    if !matches!(dto.action.as_str(), "atendido" | "descartado") {
        return Err(AppError::validation(
            "La acción debe ser atendido o descartado",
        ));
    }
    let note = clean_note(dto.note)?;
    if dto.action == "descartado" && note.is_none() {
        return Err(AppError::validation(
            "Para descartar un informe escribe el motivo",
        ));
    }
    if dto.sale_return_id.is_some() && dto.action != "atendido" {
        return Err(AppError::validation(
            "Solo un informe atendido puede enlazar una devolución",
        ));
    }
    let actor = session::current_actor()
        .or_else(|| {
            dto.performed_by
                .map(|a| a.trim().chars().take(100).collect())
        })
        .filter(|a: &String| !a.is_empty())
        .unwrap_or_else(|| "administrador".to_string());

    let mut tx = pool.begin().await?;
    let updated: Option<(String, String)> = sqlx::query_as(
        "UPDATE seller_return_reports
            SET status = $2, handled_by = $3, handled_at = NOW(), handled_note = $4,
                sale_return_id = $5
          WHERE id = $1 AND status = 'pendiente'
          RETURNING worker_name, store_name",
    )
    .bind(id)
    .bind(&dto.action)
    .bind(&actor)
    .bind(&note)
    .bind(dto.sale_return_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((worker_name, store_name)) = updated else {
        let current: Option<String> =
            sqlx::query_scalar("SELECT status FROM seller_return_reports WHERE id = $1")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        return Err(match current {
            None => AppError::not_found("El informe no existe"),
            Some(status) => AppError::conflict(&format!("Este informe ya está {status}")),
        });
    };
    audit_repository::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: format!("seller_return_report.{}", dto.action),
            outcome: AuditOutcome::Success,
            actor: Some(actor),
            entity_type: Some("seller_return_report".into()),
            entity_id: Some(id.to_string()),
            summary: format!(
                "Informe de devolución de {worker_name} ({store_name}) marcado {}",
                dto.action
            ),
            changes: None,
            metadata: Some(json!({ "note": note, "sale_return_id": dto.sale_return_id })),
            error_message: None,
        },
    )
    .await?;
    tx.commit().await?;
    let report = sqlx::query_as(&format!("{SELECT} WHERE r.id = $1"))
        .bind(id)
        .fetch_one(pool)
        .await?;
    Ok(report)
}
