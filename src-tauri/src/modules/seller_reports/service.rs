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

use super::link;

const STATUSES: [&str; 3] = ["pendiente", "atendido", "descartado"];
const VALIDATIONS: [&str; 5] = ["por_validar", "accepted", "rejected", "adjusted", "legacy"];
const KINDS: [&str; 2] = ["return", "regret"];
const LINKS: [&str; 4] = ["none", "pending", "linked", "mismatch"];
const MAX_PAGE_SIZE: i64 = 100;

#[derive(Debug, Default, Deserialize)]
pub struct ReportFilter {
    pub status: Option<String>,
    /// `por_validar`, `accepted`, `rejected`, `adjusted` o `legacy`.
    pub validation: Option<String>,
    pub worker_id: Option<String>,
    /// Texto contenido en el nombre de la tienda.
    pub store: Option<String>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    /// `return` o `regret`.
    pub kind: Option<String>,
    /// `none`, `pending`, `linked` o `mismatch`.
    pub sale_link: Option<String>,
    /// Solo los informes atribuidos (vinculados) a esta venta del PC.
    pub sale_id: Option<i32>,
    /// Texto contenido en el nombre de un producto del informe.
    pub product: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ReportItem {
    #[serde(default)]
    pub id: Option<i64>,
    pub product_id: Option<String>,
    pub name: String,
    pub quantity: i32,
    /// Cantidades exactas en milésimas (iguales a `× 1000` en líneas enteras).
    #[serde(default)]
    pub quantity_milli: Option<i64>,
    /// Unidades aceptadas por el administrador (`None` = aún sin validar).
    #[serde(default)]
    pub accepted_qty: Option<i32>,
    #[serde(default)]
    pub accepted_qty_milli: Option<i64>,
    #[serde(default)]
    pub sold_qty_milli: Option<i64>,
    /// Producto del PC al que corresponde la línea (`None` = sin equivalencia).
    #[serde(default)]
    pub variant_id: Option<i32>,
    #[serde(default)]
    pub variant_name: Option<String>,
    /// Unidades base por cada unidad declarada (presentaciones).
    #[serde(default)]
    pub units_per: Option<i32>,
    /// Unidades vendidas de este producto en la venta vinculada (`None` = sin venta vinculada).
    #[serde(default)]
    pub sold_qty: Option<i32>,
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
    /// `por_validar`, `accepted`, `rejected`, `adjusted` o `legacy` (atendido antes de la validación).
    pub validation_status: String,
    pub validated_by: Option<String>,
    pub validated_at: Option<DateTime<Utc>>,
    pub validation_note: Option<String>,
    /// El stock ya volvió al inventario del PC por esta validación.
    pub stock_applied: bool,
    /// `return` (devolución de mercancía) o `regret` (el comprador se arrepintió).
    pub kind: String,
    /// Venta del PC a la que está atribuido (informativo salvo con `sale_link = 'linked'`).
    pub sale_id: Option<i32>,
    /// Número de factura de esa venta en el PC.
    pub sale_number: Option<String>,
    /// Lo que declaró el celular de la venta de origen.
    pub sale_local_id: Option<i64>,
    pub sale_invoice: Option<String>,
    pub sale_created_at: Option<DateTime<Utc>>,
    pub sale_total: Option<i64>,
    /// `none` | `pending` | `linked` | `mismatch`.
    pub sale_link: String,
    pub linked_by: Option<String>,
    pub linked_at: Option<DateTime<Utc>>,
    /// Ya existe una devolución de dinero (`sale_returns`) hecha desde este informe.
    pub money_returned: bool,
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

/// Aceptado de una venta fiada que aún no se descontó de la deuda: sigue pendiente de una acción.
const DEBT_PENDING: &str = "(r.validation_status IN ('accepted', 'adjusted') AND r.sale_return_id IS NULL
    AND r.sale_link = 'linked' AND EXISTS (
        SELECT 1 FROM imported_workday_sales iw
          JOIN fiados f ON f.device_id = iw.device_id AND f.source_sale_id = iw.source_sale_id AND f.status = 'active'
         WHERE iw.sale_id = r.sale_id AND f.total - f.returned > COALESCE(
               (SELECT SUM(p.amount) FROM fiado_payments p WHERE p.fiado_id = f.id AND p.status = 'active'), 0)))";

const SELECT: &str = "SELECT r.id, r.report_id::text AS report_id, r.worker_id, r.worker_name,
        r.store_id, r.store_name,
        CASE WHEN r.store_id ~ '^TDA:[0-9]{1,9}$' THEN substr(r.store_id, 5)::int
             ELSE (SELECT w.customer_id FROM workday_customers w
                   WHERE w.device_id = r.device_id AND w.customer_key = r.store_id LIMIT 1)
        END AS customer_id,
        r.report_date, r.reported_at, r.reason_code, r.note, r.status, r.sale_return_id,
        r.handled_by, r.handled_at, r.handled_note,
        r.validation_status, r.validated_by, r.validated_at, r.validation_note, r.stock_applied,
        r.kind, r.sale_id, (SELECT i.source_invoice FROM imported_workday_sales i WHERE i.sale_id = r.sale_id LIMIT 1) AS sale_number,
        r.sale_local_id, r.sale_invoice, r.sale_created_at, r.sale_total,
        r.sale_link, r.linked_by, r.linked_at, (r.sale_return_id IS NOT NULL) AS money_returned,
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'id', i.id, 'product_id', i.product_id, 'name', i.name, 'quantity', i.quantity, 'quantity_milli', i.quantity_milli,
                    'accepted_qty', i.accepted_qty, 'accepted_qty_milli', i.accepted_qty_milli, 'sold_qty_milli', i.sold_qty_milli, 'variant_id', i.variant_id, 'units_per', i.units_per, 'sold_qty', i.sold_qty,
                    'variant_name', (SELECT p.name FROM product_variants v
                                     JOIN products p ON p.id = v.product_id WHERE v.id = i.variant_id))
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
    let validation = filter.validation.filter(|s| !s.is_empty());
    if let Some(validation) = &validation {
        if !VALIDATIONS.contains(&validation.as_str()) {
            return Err(AppError::validation("Estado de validación no válido"));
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
    let kind = filter.kind.filter(|s| !s.is_empty());
    if kind.as_deref().is_some_and(|k| !KINDS.contains(&k)) {
        return Err(AppError::validation("Tipo de informe no válido"));
    }
    let sale_link = filter.sale_link.filter(|s| !s.is_empty());
    if sale_link.as_deref().is_some_and(|l| !LINKS.contains(&l)) {
        return Err(AppError::validation("Estado de vinculación no válido"));
    }
    let product = filter
        .product
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let page_size = filter.page_size.unwrap_or(20).clamp(1, MAX_PAGE_SIZE);
    let page = filter.page.unwrap_or(1).max(1);
    // Al abrir la bandeja se reintenta enlazar los informes que esperaban su venta.
    if let Ok(mut conn) = pool.acquire().await {
        if let Err(error) = link::link_pending(&mut conn, None).await {
            tracing::warn!(%error, "No se pudo reintentar la vinculación de informes");
        }
    }

    let filtro = format!(" WHERE ($1::text IS NULL OR r.status = $1)
          AND ($2::text IS NULL OR r.worker_id = $2)
          AND ($3::text IS NULL OR r.store_name ILIKE '%' || replace(replace(replace($3, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')
          AND ($4::date IS NULL OR r.report_date >= $4)
          AND ($5::date IS NULL OR r.report_date <= $5)
          AND ($6::text IS NULL OR r.validation_status = $6 OR ($6 = 'por_validar' AND {DEBT_PENDING}))
          AND ($7::text IS NULL OR r.kind = $7)
          AND ($8::text IS NULL OR r.sale_link = $8)
          AND ($9::int IS NULL OR (r.sale_id = $9 AND r.sale_link = 'linked'))
          AND ($10::text IS NULL OR EXISTS (
                SELECT 1 FROM seller_return_report_items pi
                 WHERE pi.report_pk = r.id
                   AND pi.name ILIKE '%' || replace(replace(replace($10, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'))");
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM seller_return_reports r{filtro}"
    ))
    .bind(&status)
    .bind(&worker)
    .bind(&store)
    .bind(filter.date_from)
    .bind(filter.date_to)
    .bind(&validation)
    .bind(&kind)
    .bind(&sale_link)
    .bind(filter.sale_id)
    .bind(&product)
    .fetch_one(pool)
    .await?;
    let data: Vec<SellerReport> = sqlx::query_as(&format!(
        "{SELECT}{filtro} ORDER BY (r.validation_status = 'por_validar') DESC, (r.status = 'pendiente') DESC, r.report_date DESC, r.id DESC
         LIMIT $11 OFFSET $12"
    ))
    .bind(&status)
    .bind(&worker)
    .bind(&store)
    .bind(filter.date_from)
    .bind(filter.date_to)
    .bind(&validation)
    .bind(&kind)
    .bind(&sale_link)
    .bind(filter.sale_id)
    .bind(&product)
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

/// Un informe por su id (con sus líneas y su validación).
pub async fn get(pool: &PgPool, id: i64) -> Result<SellerReport, AppError> {
    sqlx::query_as(&format!("{SELECT} WHERE r.id = $1"))
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("El informe no existe"))
}

pub async fn pending_count(pool: &PgPool) -> Result<i64, AppError> {
    Ok(
        // Cuenta también lo ya aceptado de una venta fiada que aún no se descontó de la deuda: nada más lo recuerda.
        sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM seller_return_reports r
             WHERE (r.status = 'pendiente' AND r.validation_status = 'por_validar') OR {DEBT_PENDING}"
        ))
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
                sale_return_id = $5,
                validated_by = CASE WHEN validation_status = 'por_validar' THEN $3 ELSE validated_by END,
                validated_at = CASE WHEN validation_status = 'por_validar' THEN NOW() ELSE validated_at END,
                validation_note = CASE WHEN validation_status = 'por_validar' THEN $4 ELSE validation_note END,
                validation_status = CASE
                    WHEN validation_status <> 'por_validar' THEN validation_status
                    WHEN $2 = 'descartado' THEN 'rejected'
                    WHEN $5::bigint IS NOT NULL THEN 'accepted'
                    ELSE 'legacy' END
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
    // Con devolución creada se acepta lo que de verdad volvió en ella, no todo lo declarado.
    if let Some(return_id) = dto.sale_return_id {
        accept_returned(&mut tx, id, return_id).await?;
    }
    // Descartar = 0 unidades aceptadas. Atendido con devolución creada = todo aceptado
    // (el stock lo repuso esa devolución, no esta pantalla).
    sqlx::query(
        "UPDATE seller_return_report_items i
            SET accepted_qty_milli = CASE WHEN r.validation_status = 'rejected' THEN 0 ELSE i.quantity_milli END
           FROM seller_return_reports r
          WHERE r.id = $1 AND i.report_pk = r.id AND i.accepted_qty_milli IS NULL
            AND r.validation_status IN ('accepted', 'rejected')",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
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

async fn accept_returned(conn: &mut sqlx::PgConnection, report: i64, return_id: i64) -> Result<(), AppError> {
    let mut left: std::collections::HashMap<i32, i64> = sqlx::query_as::<_, (i32, i64)>(
        "SELECT variant_id, SUM(quantity_milli)::bigint FROM sale_return_items WHERE return_id = $1 GROUP BY variant_id",
    )
    .bind(return_id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let lines: Vec<(i64, i32, i32, i64)> = sqlx::query_as(
        "SELECT i.id::bigint, i.variant_id, i.units_per, i.quantity_milli
           FROM seller_return_report_items i
           JOIN seller_return_reports r ON r.id = i.report_pk
          WHERE r.id = $1 AND r.validation_status = 'accepted' AND i.variant_id IS NOT NULL
            AND i.accepted_qty_milli IS NULL
          ORDER BY i.id",
    )
    .bind(report)
    .fetch_all(&mut *conn)
    .await?;
    let mut partial = false;
    for (line, variant, units, declared) in lines {
        let available = left.entry(variant).or_insert(0);
        let accepted = declared.min(*available / i64::from(units));
        *available -= accepted * i64::from(units);
        partial |= accepted < declared;
        sqlx::query("UPDATE seller_return_report_items SET accepted_qty_milli = $2 WHERE id = $1")
            .bind(line)
            .bind(accepted)
            .execute(&mut *conn)
            .await?;
    }
    if partial {
        sqlx::query("UPDATE seller_return_reports SET validation_status = 'adjusted' WHERE id = $1")
            .bind(report)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Informes (de dinero o de stock) atribuidos a una venta del PC: para el detalle de la venta.
pub async fn list_for_sale(pool: &PgPool, sale_id: i32) -> Result<Vec<SellerReport>, AppError> {
    Ok(sqlx::query_as(&format!(
        "{SELECT} WHERE r.sale_id = $1 AND r.sale_link = 'linked' ORDER BY r.report_date DESC, r.id DESC"
    ))
    .bind(sale_id)
    .fetch_all(pool)
    .await?)
}
