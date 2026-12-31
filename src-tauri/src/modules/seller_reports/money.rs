//! Acciones del administrador sobre la venta de un informe (P2): vincular a mano, dejar «sin
//! venta», buscar ventas candidatas y registrar la devolución de DINERO sin volver a subir stock.

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use super::link;
use super::service::{self, SellerReport};
use crate::errors::app_error::AppError;
use crate::types::quantity::format_qty;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;
use crate::modules::returns::{
    dto::{CreateReturnDto, ReturnItemDto},
    models::{ReturnDestination, ReturnDetail, ReturnReason},
    repository as returns_repository,
};

fn actor_of(performed_by: Option<String>) -> String {
    session::current_actor()
        .or_else(|| performed_by.map(|a| a.trim().chars().take(100).collect()))
        .filter(|a: &String| !a.is_empty())
        .unwrap_or_else(|| "administrador".to_string())
}

async fn audit(
    tx: &mut sqlx::PgConnection,
    actor: &str,
    action: &str,
    report_id: i64,
    summary: String,
    metadata: serde_json::Value,
) -> Result<(), AppError> {
    audit_repository::insert_event(
        tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: action.to_string(),
            outcome: AuditOutcome::Success,
            actor: Some(actor.to_string()),
            entity_type: Some("seller_return_report".into()),
            entity_id: Some(report_id.to_string()),
            summary,
            changes: None,
            metadata: Some(metadata),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

/// Vincula a mano un informe (aún por validar) con una venta del PC.
pub async fn link_to_sale(
    pool: &PgPool,
    report_id: i64,
    sale_id: i32,
    performed_by: Option<String>,
) -> Result<SellerReport, AppError> {
    let actor = actor_of(performed_by);
    let mut tx = pool.begin().await?;
    link::ensure_open(&mut tx, report_id).await?;
    let status: Option<String> = sqlx::query_scalar("SELECT status::text FROM sales WHERE id = $1")
        .bind(sale_id)
        .fetch_optional(&mut *tx)
        .await?;
    match status.as_deref() {
        None => return Err(AppError::not_found("La venta no existe")),
        Some("completed") => {}
        Some(_) => return Err(AppError::validation("Esa venta está anulada o reembolsada")),
    }
    link::set_manual(&mut tx, report_id, sale_id, &actor).await?;
    audit(
        &mut tx,
        &actor,
        "seller_return_report.linked",
        report_id,
        format!("Informe de devolución #{report_id} vinculado a la venta #{sale_id}"),
        json!({ "sale_id": sale_id, "manual": true }),
    )
    .await?;
    tx.commit().await?;
    service::get(pool, report_id).await
}

/// «Sin venta»: el informe deja de apuntar a una venta.
pub async fn unlink(
    pool: &PgPool,
    report_id: i64,
    performed_by: Option<String>,
) -> Result<SellerReport, AppError> {
    let actor = actor_of(performed_by);
    let mut tx = pool.begin().await?;
    link::ensure_open(&mut tx, report_id).await?;
    link::set_none(&mut tx, report_id, &actor).await?;
    audit(
        &mut tx,
        &actor,
        "seller_return_report.unlinked",
        report_id,
        format!("Informe de devolución #{report_id} marcado «sin venta»"),
        json!({ "manual": true }),
    )
    .await?;
    tx.commit().await?;
    service::get(pool, report_id).await
}

/// Una venta que se puede vincular a un informe.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CandidateSale {
    pub id: i32,
    pub invoice: Option<String>,
    pub local_id: Option<i64>,
    pub created_at: DateTime<Utc>,
    pub total: i64,
    pub customer_id: Option<i32>,
    pub customer_name: Option<String>,
    /// Es de la misma tienda que el informe.
    pub same_customer: bool,
}

/// Ventas de ese vendedor (mismo celular) de los últimos 60 días antes del informe, con texto
/// opcional sobre la factura o la tienda. Las de la misma tienda salen primero.
pub async fn search_sales(
    pool: &PgPool,
    report_id: i64,
    text: Option<String>,
) -> Result<Vec<CandidateSale>, AppError> {
    let head: Option<(String, Option<String>, NaiveDate)> = sqlx::query_as(
        "SELECT device_id, store_id, report_date FROM seller_return_reports WHERE id = $1",
    )
    .bind(report_id)
    .fetch_optional(pool)
    .await?;
    let Some((device_id, store_id, report_date)) = head else {
        return Err(AppError::not_found("El informe no existe"));
    };
    let text = text
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .map(|t| t.chars().take(60).collect::<String>());
    Ok(sqlx::query_as(
        "WITH rc AS (
             SELECT CASE WHEN $2 ~ '^TDA:[0-9]{1,9}$' THEN substr($2, 5)::int
                         ELSE (SELECT w.customer_id FROM workday_customers w
                                WHERE w.device_id = $1 AND w.customer_key = $2 LIMIT 1) END AS customer_id)
         SELECT s.id, i.source_invoice AS invoice, i.source_local_id AS local_id, s.created_at, s.total,
                s.customer_id, c.name AS customer_name,
                (s.customer_id IS NOT NULL AND s.customer_id = rc.customer_id) AS same_customer
           FROM imported_workday_sales i
           JOIN sales s ON s.id = i.sale_id
           LEFT JOIN customers c ON c.id = s.customer_id
           CROSS JOIN rc
          WHERE i.device_id = $1 AND s.status::text = 'completed'
            AND s.created_at >= ($3::date - 60) AND s.created_at < ($3::date + 2)
            AND ($4::text IS NULL
                 OR i.source_invoice ILIKE '%' || replace(replace(replace($4, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'
                 OR c.name ILIKE '%' || replace(replace(replace($4, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')
          ORDER BY same_customer DESC, s.created_at DESC, s.id DESC
          LIMIT 30",
    )
    .bind(device_id)
    .bind(store_id)
    .bind(report_date)
    .bind(text)
    .fetch_all(pool)
    .await?)
}

#[derive(Debug, Default, Deserialize)]
pub struct MoneyReturnDto {
    /// `restock` (por defecto) o `waste`. Con el stock ya repuesto por la validación no cambia el inventario.
    #[serde(default)]
    pub destination: Option<ReturnDestination>,
    #[serde(default)]
    pub performed_by: Option<String>,
}

/// Id estable por informe: un doble clic o un reintento devuelven la misma devolución.
fn money_key(report_id: i64) -> Uuid {
    let digest = Sha256::digest(format!("seller-report-money-return:{report_id}").as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes)
}

/// «Registrar devolución de dinero» desde un informe aceptado/ajustado y vinculado: crea la
/// devolución (`sale_returns`) con las cantidades aceptadas y la fecha de HOY en Bogotá. El stock
/// ya subió al validar el informe, así que NO se repone otra vez.
pub async fn return_money(
    pool: &PgPool,
    report_id: i64,
    dto: MoneyReturnDto,
) -> Result<ReturnDetail, AppError> {
    let actor = actor_of(dto.performed_by.clone());
    // (validation_status, sale_id, sale_link, note, reason_code, worker_name, sale_return_id)
    type MoneyRow = (String, Option<i32>, String, Option<String>, String, String, Option<i64>);
    let head: Option<MoneyRow> =
        sqlx::query_as(
            "SELECT validation_status, sale_id, sale_link, note, reason_code, worker_name, sale_return_id
               FROM seller_return_reports WHERE id = $1",
        )
        .bind(report_id)
        .fetch_optional(pool)
        .await?;
    let Some((validation, sale_id, link_state, note, reason, worker, existing)) = head else {
        return Err(AppError::not_found("El informe no existe"));
    };
    if let Some(existing) = existing {
        return returns_repository::get_return(pool, existing)
            .await?
            .ok_or_else(|| AppError::not_found("La devolución no existe"));
    }
    if !matches!(validation.as_str(), "accepted" | "adjusted") {
        return Err(AppError::validation(
            "Primero valida el informe (aceptar o ajustar): el dinero se devuelve sobre lo aceptado",
        ));
    }
    let (true, Some(sale_id)) = (link_state == "linked", sale_id) else {
        return Err(AppError::validation(
            "El informe no está vinculado a una venta: vincúlalo para devolver dinero",
        ));
    };
    // Lo aceptado por producto (en unidades base) y las líneas de la venta donde repartirlo.
    let accepted: Vec<(i32, i64)> = sqlx::query_as(
        "SELECT variant_id, SUM(accepted_qty_milli::bigint * units_per)::bigint
           FROM seller_return_report_items
          WHERE report_pk = $1 AND variant_id IS NOT NULL AND COALESCE(accepted_qty_milli, 0) > 0
          GROUP BY variant_id ORDER BY variant_id",
    )
    .bind(report_id)
    .fetch_all(pool)
    .await?;
    if accepted.is_empty() {
        return Err(AppError::validation("El informe no tiene unidades aceptadas"));
    }
    let mut items: Vec<ReturnItemDto> = Vec::new();
    let destination = dto.destination.unwrap_or(ReturnDestination::Restock);
    for (variant, mut remaining) in accepted {
        let lines: Vec<(i32, i64)> = sqlx::query_as(
            "SELECT si.id,
                    (si.quantity_milli - COALESCE((SELECT SUM(ri.quantity_milli) FROM sale_return_items ri
                                              JOIN sale_returns sr ON sr.id = ri.return_id
                                             WHERE ri.sale_item_id = si.id AND sr.status = 'confirmed'), 0))::bigint
               FROM sale_items si WHERE si.sale_id = $1 AND si.variant_id = $2 ORDER BY si.id",
        )
        .bind(sale_id)
        .bind(variant)
        .fetch_all(pool)
        .await?;
        // Un producto aceptado que no estaba en esa venta no tiene dinero que devolver aquí: no bloquea el resto.
        if lines.is_empty() {
            continue;
        }
        for (sale_item_id, available) in lines {
            if remaining == 0 {
                break;
            }
            let take = remaining.min(available.max(0));
            if take > 0 {
                items.push(ReturnItemDto {
                    sale_item_id,
                    quantity: 0,
                    quantity_milli: Some(take),
                    destination,
                });
                remaining -= take;
            }
        }
        if remaining > 0 {
            return Err(AppError::validation(
                "La venta ya no tiene unidades disponibles para devolver de uno de los productos",
            ));
        }
    }
    if items.is_empty() {
        return Err(AppError::validation("Ninguno de los productos aceptados está en esa venta"));
    }
    let today: NaiveDate = sqlx::query_scalar("SELECT (NOW() AT TIME ZONE 'America/Bogota')::date")
        .fetch_one(pool)
        .await?;
    let reason_note = format!(
        "Informe #{report_id} de {worker}{}",
        note.map(|n| format!(": {n}")).unwrap_or_default()
    );
    let reason_code = match reason.as_str() {
        "damaged" => ReturnReason::Damaged,
        "expired" => ReturnReason::Expired,
        "order_error" => ReturnReason::OrderError,
        "store_closed" => ReturnReason::StoreClosed,
        // `regret` no existe como motivo de `sale_returns`: va como «otro» con la nota.
        _ => ReturnReason::Other,
    };
    let detail = returns_repository::create_return_from_report(
        pool,
        CreateReturnDto {
            idempotency_key: money_key(report_id),
            sale_id,
            route_id: None,
            deliverer_id: None,
            deliverer_name: None,
            return_date: today,
            reason_code,
            reason_note: Some(reason_note.chars().take(300).collect()),
            items,
            created_by: Some(actor),
        },
        report_id,
    )
    .await
    .map_err(|error| match error {
        returns_repository::ReturnError::SaleNotReturnable(message) => AppError::validation(&message),
        returns_repository::ReturnError::ExceedsAvailable { available_milli, requested_milli, .. } => {
            AppError::validation(&format!(
                "No se puede devolver más de lo vendido. Disponible: {}, solicitado: {}",
                format_qty(available_milli),
                format_qty(requested_milli)
            ))
        }
        returns_repository::ReturnError::Db(db) => AppError::from(db),
        _ => AppError::validation("No se pudo registrar la devolución de dinero"),
    })?;
    Ok(detail)
}
