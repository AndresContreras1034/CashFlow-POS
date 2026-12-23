//! Bandeja «Ediciones de ventas»: listar, contar y decidir (aplicar o rechazar) las que no se
//! aplicaron solas. Solo el administrador; cada decisión queda en la auditoría.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgPool;

use super::apply::{audit_edit, evaluate, Ctx, Mode, Verdict};
use super::import::{retry_orphans, update_row};
use super::parse::parse_edit;
use crate::errors::app_error::AppError;
use crate::modules::auth::session;

const MAX_PAGE: i64 = 200;
const MAX_NOTE: usize = 300;

#[derive(Debug, Default, Deserialize)]
pub struct SaleEditFilter {
    /// `open` (en revisión + huérfanas), `all`, o un estado exacto
    /// (`applied`, `en_revision`, `orphan`, `rejected`, `superseded`). Vacío = todas.
    pub status: Option<String>,
    pub sale_id: Option<i32>,
    pub worker_id: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SaleEdit {
    pub id: i64,
    pub device_id: String,
    pub edit_id: String,
    pub export_id: String,
    pub worker_id: Option<String>,
    pub worker_name: Option<String>,
    pub source_local_id: i64,
    pub sale_id: Option<i32>,
    pub sale_invoice: Option<String>,
    pub store_name: Option<String>,
    /// Total actual de la venta en el PC.
    pub sale_total: Option<i64>,
    pub revision: i32,
    pub edited_at: DateTime<Utc>,
    /// `error` | `discount` | `payment` | `other`.
    pub reason_code: String,
    pub note: Option<String>,
    /// `applied` | `en_revision` | `orphan` | `rejected` | `superseded`.
    pub status: String,
    pub status_note: Option<String>,
    /// Hecha antes de enviar la venta (bloque `edit`): solo informativa.
    pub folded: bool,
    pub period_closed: bool,
    pub before_json: Option<Value>,
    pub after_json: Option<Value>,
    /// `{ items: [{barcode,name,kind,before,after}], fields: {…}, summary: [texto] }`.
    pub changes_json: Option<Value>,
    pub stock_delta: Option<Value>,
    /// Total nuevo − total anterior (centésimas).
    pub base_delta: i64,
    /// Estimación (`base_delta` × comisión del vendedor); informativa, no mueve ninguna liquidación.
    pub estimated_commission_delta: i64,
    pub decided_by: Option<String>,
    pub decided_at: Option<DateTime<Utc>>,
    pub received_at: DateTime<Utc>,
}

const SELECT: &str = "SELECT e.id, e.device_id, e.edit_id, e.export_id, e.worker_id, e.worker_name,
       e.source_local_id, e.sale_id,
       (SELECT i.source_invoice FROM imported_workday_sales i WHERE i.sale_id = e.sale_id LIMIT 1) AS sale_invoice,
       c.name AS store_name, s.total AS sale_total,
       e.revision, e.edited_at, e.reason_code, e.note, e.status, e.status_note, e.folded, e.period_closed,
       e.before_json, e.after_json, e.changes_json, e.stock_delta, e.base_delta,
       (CASE WHEN COALESCE(pp.receives_commission, FALSE)
             THEN e.base_delta * COALESCE(pp.commission_bps, ps.default_commission_bps) / 10000
             ELSE 0 END)::bigint AS estimated_commission_delta,
       e.decided_by, e.decided_at, e.received_at
  FROM mobile_sale_edits e
  LEFT JOIN sales s ON s.id = e.sale_id
  LEFT JOIN customers c ON c.id = s.customer_id
  LEFT JOIN payroll_profiles pp ON pp.worker_id = e.worker_id
  CROSS JOIN payroll_settings ps";

/// Las huérfanas se reintentan al abrir la bandeja (su venta pudo llegar después).
async fn refresh_orphans(pool: &PgPool) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    retry_orphans(&mut tx, None, crate::modules::agenda::capabilities::fractional_sales_enabled()).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn list(pool: &PgPool, filter: SaleEditFilter) -> Result<Vec<SaleEdit>, AppError> {
    refresh_orphans(pool).await?;
    let status = filter.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "all");
    if let Some(status) = status {
        if !["open", "applied", "en_revision", "orphan", "rejected", "superseded"].contains(&status) {
            return Err(AppError::validation("Estado de edición desconocido"));
        }
    }
    let limit = filter.limit.unwrap_or(100).clamp(1, MAX_PAGE);
    Ok(sqlx::query_as(&format!(
        "{SELECT}
          WHERE ($1::text IS NULL OR e.status = $1 OR ($1 = 'open' AND e.status IN ('en_revision', 'orphan')))
            AND ($2::int IS NULL OR e.sale_id = $2)
            AND ($3::text IS NULL OR e.worker_id = $3)
          ORDER BY (e.status IN ('en_revision', 'orphan')) DESC, e.received_at DESC, e.id DESC
          LIMIT $4"
    ))
    .bind(status)
    .bind(filter.sale_id)
    .bind(filter.worker_id)
    .bind(limit)
    .fetch_all(pool)
    .await?)
}

pub async fn get(pool: &PgPool, id: i64) -> Result<SaleEdit, AppError> {
    sqlx::query_as(&format!("{SELECT} WHERE e.id = $1"))
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("La edición no existe"))
}

/// Ediciones que esperan al administrador (en revisión + huérfanas): el contador del menú.
pub async fn open_count(pool: &PgPool) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT COUNT(*) FROM mobile_sale_edits WHERE status IN ('en_revision', 'orphan')",
    )
    .fetch_one(pool)
    .await?)
}

/// Cuántas ediciones trajo cada jornada y cómo terminaron (columna «Ediciones» de la recepción).
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ExportEditCounts {
    pub device_id: String,
    pub export_id: String,
    pub applied: i64,
    /// Editadas en el celular antes de enviarse.
    pub folded: i64,
    pub en_revision: i64,
    pub rejected: i64,
    pub orphan: i64,
}

pub async fn counts_by_export(pool: &PgPool) -> Result<Vec<ExportEditCounts>, AppError> {
    Ok(sqlx::query_as(
        "SELECT device_id, export_id,
                COUNT(*) FILTER (WHERE status = 'applied' AND NOT folded)::bigint AS applied,
                COUNT(*) FILTER (WHERE folded)::bigint AS folded,
                COUNT(*) FILTER (WHERE status = 'en_revision')::bigint AS en_revision,
                COUNT(*) FILTER (WHERE status = 'rejected')::bigint AS rejected,
                COUNT(*) FILTER (WHERE status = 'orphan')::bigint AS orphan
           FROM mobile_sale_edits GROUP BY device_id, export_id",
    )
    .fetch_all(pool)
    .await?)
}

#[derive(Debug, Deserialize)]
pub struct DecideDto {
    /// `apply` o `reject`.
    pub decision: String,
    /// Obligatoria al rechazar.
    pub note: Option<String>,
    pub performed_by: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Pending {
    status: String,
    device_id: String,
    export_id: String,
    worker_name: Option<String>,
    edit_id: String,
    sale_id: Option<i32>,
    payload: Option<Value>,
}

/// El administrador aplica o rechaza una edición «en revisión» (o huérfana). Aplicar usa las
/// mismas reglas que la importación; el período liquidado y el stock negativo ya no la frenan,
/// pero la liquidación cerrada no se toca. Un fiado con abonos que se quisiera quitar sí la frena.
pub async fn decide(pool: &PgPool, id: i64, dto: DecideDto) -> Result<SaleEdit, AppError> {
    let actor = dto
        .performed_by
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .or_else(session::current_actor)
        .unwrap_or_else(|| "administrador".to_string());
    let note = dto.note.as_deref().map(str::trim).filter(|n| !n.is_empty()).map(str::to_string);
    if note.as_ref().is_some_and(|n| n.chars().count() > MAX_NOTE || n.contains(['<', '>'])) {
        return Err(AppError::validation("La nota admite hasta 300 caracteres y sin etiquetas HTML"));
    }
    if !matches!(dto.decision.as_str(), "apply" | "reject") {
        return Err(AppError::validation("La decisión debe ser apply o reject"));
    }
    if dto.decision == "reject" && note.is_none() {
        return Err(AppError::validation("Para rechazar una edición escribe el motivo"));
    }
    let mut tx = pool.begin().await?;
    // Aplicar puede dejar stock negativo (la venta ya ocurrió): solo en esta transacción.
    sqlx::query("SELECT set_config('cashflow.route_import', 'on', TRUE)")
        .execute(&mut *tx)
        .await?;
    let pending: Pending = sqlx::query_as(
        "SELECT status, device_id, export_id, worker_name, edit_id, sale_id, payload
           FROM mobile_sale_edits WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("La edición no existe"))?;
    if !matches!(pending.status.as_str(), "en_revision" | "orphan") {
        return Err(AppError::conflict("Esta edición ya tiene una decisión"));
    }
    let worker_name = pending.worker_name.clone().unwrap_or_default();
    if dto.decision == "reject" {
        let text = note.clone().unwrap_or_default();
        let mut verdict = Verdict::of("rejected", format!("Rechazada por el administrador: {text}"));
        verdict.sale_id = pending.sale_id;
        update_row(&mut tx, id, &verdict, &actor).await?;
        audit_edit(
            &mut tx,
            "reject_mobile_sale_edit",
            Some(actor.clone()),
            &pending.edit_id,
            pending.sale_id,
            format!("Edición móvil {} rechazada por {actor}: {text}", pending.edit_id),
            serde_json::json!({ "decision": "reject", "previous_status": pending.status }),
        )
        .await?;
    } else {
        let edit = pending
            .payload
            .as_ref()
            .and_then(|raw| parse_edit(raw).ok())
            .ok_or_else(|| AppError::conflict("La edición guardada no se puede leer"))?;
        let ctx = Ctx {
            device_id: &pending.device_id,
            export_id: &pending.export_id,
            worker_name: &worker_name,
            payload: &Value::Null,
            fractional_enabled: crate::modules::agenda::capabilities::fractional_sales_enabled(),
        };
        let verdict = evaluate(&mut tx, &ctx, &edit, Mode::Admin).await?;
        if matches!(verdict.status, "en_revision" | "orphan") {
            return Err(AppError::conflict(
                verdict.note.as_deref().unwrap_or("La edición no se puede aplicar todavía"),
            ));
        }
        let applied = verdict.status == "applied";
        update_row(&mut tx, id, &verdict, &actor).await?;
        audit_edit(
            &mut tx,
            if applied { "edit_mobile_sale" } else { "reject_mobile_sale_edit" },
            Some(actor.clone()),
            &pending.edit_id,
            verdict.sale_id.or(pending.sale_id),
            format!(
                "Edición móvil {} {} por {actor}",
                pending.edit_id,
                if applied { "aplicada" } else { "no se pudo aplicar" }
            ),
            serde_json::json!({
                "decision": "apply",
                "status": verdict.status,
                "note": verdict.note,
                "period_closed": verdict.period_closed,
                "base_delta": verdict.base_delta,
                "stock_delta": verdict.stock_delta,
                "changes": verdict.changes,
            }),
        )
        .await?;
    }
    tx.commit().await?;
    get(pool, id).await
}
