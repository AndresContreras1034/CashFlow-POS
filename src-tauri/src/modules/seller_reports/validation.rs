//! Validación de las devoluciones que declara el vendedor (migración 073).
//!
//! El vendedor DECLARA; el stock solo vuelve al inventario del PC cuando el
//! administrador acepta, ajusta cantidades o rechaza. Todo en una transacción:
//! el informe queda bloqueado, el stock sube y la decisión queda en la auditoría.

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, PgPool};

use super::service::{self, SellerReport};
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;
use crate::modules::inventory::{
    dto::StockEntryDto, models::MovementType, repository as inventory_repository,
};

/// Producto del PC al que corresponde una línea del informe: `(variant_id, unidades base por unidad declarada)`.
/// Orden: código de barras/SKU, código de una presentación, nombre exacto (si es único).
pub async fn resolve_variant(
    conn: &mut PgConnection,
    product_id: Option<&str>,
    name: &str,
) -> Result<Option<(i32, i32)>, sqlx::Error> {
    if let Some(code) = product_id.map(str::trim).filter(|c| !c.is_empty()) {
        let direct: Option<i32> =
            sqlx::query_scalar("SELECT id FROM product_variants WHERE barcode = $1 OR sku = $1 LIMIT 1")
                .bind(code)
                .fetch_optional(&mut *conn)
                .await?;
        if let Some(id) = direct {
            return Ok(Some((id, 1)));
        }
        let presentation: Option<(i32, i32)> = sqlx::query_as(
            "SELECT variant_id, units FROM product_presentations WHERE barcode = $1 LIMIT 1",
        )
        .bind(code)
        .fetch_optional(&mut *conn)
        .await?;
        if presentation.is_some() {
            return Ok(presentation);
        }
    }
    let by_name: Vec<i32> = sqlx::query_scalar(
        "SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id
          WHERE lower(btrim(p.name)) = lower(btrim($1)) LIMIT 2",
    )
    .bind(name)
    .fetch_all(&mut *conn)
    .await?;
    Ok(if by_name.len() == 1 { Some((by_name[0], 1)) } else { None })
}

#[derive(Debug, Deserialize)]
pub struct ItemQty {
    pub item_id: i64,
    pub accepted_qty: i32,
}

#[derive(Debug, Deserialize)]
pub struct ValidateDto {
    /// `accepted`, `adjusted` o `rejected`.
    pub decision: String,
    /// Solo con `adjusted`: unidades aceptadas por línea (la que falte se acepta completa).
    #[serde(default)]
    pub items: Vec<ItemQty>,
    pub note: Option<String>,
    pub performed_by: Option<String>,
}

fn clean_note(note: Option<String>) -> Result<Option<String>, AppError> {
    let Some(note) = note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) else {
        return Ok(None);
    };
    if note.chars().count() > 500 {
        return Err(AppError::validation("La nota admite hasta 500 caracteres"));
    }
    if note.contains(['<', '>']) {
        return Err(AppError::validation("La nota no puede llevar etiquetas HTML"));
    }
    Ok(Some(note))
}

/// (id, product_id, name, quantity, variant_id, units_per) de una línea del informe.
type ReturnLineRow = (i64, Option<String>, String, i32, Option<i32>, i32);

pub async fn validate(pool: &PgPool, id: i64, dto: ValidateDto) -> Result<SellerReport, AppError> {
    if !matches!(dto.decision.as_str(), "accepted" | "adjusted" | "rejected") {
        return Err(AppError::validation("La decisión debe ser aceptar, ajustar o rechazar"));
    }
    let note = clean_note(dto.note)?;
    if dto.decision != "accepted" && note.is_none() {
        return Err(AppError::validation(if dto.decision == "rejected" {
            "Para rechazar una devolución escribe el motivo"
        } else {
            "Para ajustar cantidades escribe el motivo"
        }));
    }
    let actor = session::current_actor()
        .or_else(|| dto.performed_by.map(|a| a.trim().chars().take(100).collect()))
        .filter(|a: &String| !a.is_empty())
        .unwrap_or_else(|| "administrador".to_string());

    let mut tx = pool.begin().await?;
    let head: Option<(String, String, String, String)> = sqlx::query_as(
        "SELECT status, validation_status, worker_name, store_name
           FROM seller_return_reports WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((status, validation_status, worker_name, store_name)) = head else {
        return Err(AppError::not_found("El informe no existe"));
    };
    if status != "pendiente" || validation_status != "por_validar" {
        return Err(AppError::conflict("Este informe ya fue validado o atendido"));
    }

    let lines: Vec<ReturnLineRow> = sqlx::query_as(
        "SELECT id, product_id, name, quantity, variant_id, units_per
           FROM seller_return_report_items WHERE report_pk = $1 ORDER BY id FOR UPDATE",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    for requested in &dto.items {
        if !lines.iter().any(|l| l.0 == requested.item_id) {
            return Err(AppError::validation("Una línea del ajuste no pertenece al informe"));
        }
    }

    // Unidades aceptadas por línea.
    let mut accepted: Vec<i32> = Vec::with_capacity(lines.len());
    for line in &lines {
        let qty = match dto.decision.as_str() {
            "accepted" => line.3,
            "rejected" => 0,
            _ => dto
                .items
                .iter()
                .find(|r| r.item_id == line.0)
                .map_or(line.3, |r| r.accepted_qty),
        };
        if !(0..=line.3).contains(&qty) {
            return Err(AppError::validation(&format!(
                "«{}»: se pueden aceptar entre 0 y {} unidades",
                line.2, line.3
            )));
        }
        accepted.push(qty);
    }
    let decision = if dto.decision == "adjusted" {
        if accepted.iter().zip(&lines).all(|(a, l)| *a == l.3) {
            return Err(AppError::validation("No cambiaste ninguna cantidad: usa Aceptar"));
        }
        if accepted.iter().all(|a| *a == 0) {
            return Err(AppError::validation("Todas las cantidades están en 0: usa Rechazar"));
        }
        "adjusted"
    } else {
        dto.decision.as_str()
    };

    // El stock vuelve solo si el producto existe en el inventario: sin equivalencia no se adivina.
    let mut returned_units: i64 = 0;
    let mut movements = Vec::new();
    for (line, qty) in lines.iter().zip(&accepted) {
        let mut resolved = line.4.map(|variant| (variant, line.5));
        if *qty > 0 && resolved.is_none() {
            resolved = resolve_variant(&mut tx, line.1.as_deref(), &line.2).await?;
        }
        if *qty > 0 {
            let Some((variant_id, units_per)) = resolved else {
                return Err(AppError::validation(&format!(
                    "«{}» no existe en el inventario: pon su cantidad en 0 o créalo antes de validar",
                    line.2
                )));
            };
            let base = qty
                .checked_mul(units_per)
                .ok_or_else(|| AppError::validation("Cantidad demasiado grande"))?;
            inventory_repository::apply_stock_entry(
                &mut tx,
                StockEntryDto {
                    variant_id,
                    quantity: base,
                    unit_cost: None,
                    notes: Some(format!(
                        "Devolución del vendedor {worker_name} validada (informe #{id}, {store_name})"
                    )),
                    created_by: Some(actor.clone()),
                    idempotency_key: None,
                },
                MovementType::ManualIn,
            )
            .await?;
            returned_units += i64::from(base);
            movements.push(json!({ "variant_id": variant_id, "units": base }));
        }
        sqlx::query(
            "UPDATE seller_return_report_items
                SET accepted_qty = $2, variant_id = COALESCE($3, variant_id), units_per = $4
              WHERE id = $1",
        )
        .bind(line.0)
        .bind(qty)
        .bind(resolved.map(|r| r.0))
        .bind(resolved.map_or(line.5, |r| r.1))
        .execute(&mut *tx)
        .await?;
    }

    let new_status = if decision == "rejected" { "descartado" } else { "atendido" };
    let handled_note = note.clone().or_else(|| Some("Validada y repuesta al inventario".to_string()));
    sqlx::query(
        "UPDATE seller_return_reports
            SET validation_status = $2, validated_by = $3, validated_at = NOW(), validation_note = $4,
                stock_applied = $5, status = $6, handled_by = $3, handled_at = NOW(), handled_note = $7
          WHERE id = $1",
    )
    .bind(id)
    .bind(decision)
    .bind(&actor)
    .bind(&note)
    .bind(returned_units > 0)
    .bind(new_status)
    .bind(if decision == "rejected" { note.clone() } else { handled_note })
    .execute(&mut *tx)
    .await?;

    let declared: i64 = lines.iter().map(|l| i64::from(l.3)).sum();
    let accepted_total: i64 = accepted.iter().map(|a| i64::from(*a)).sum();
    audit_repository::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: format!("seller_return_report.validated.{decision}"),
            outcome: AuditOutcome::Success,
            actor: Some(actor),
            entity_type: Some("seller_return_report".into()),
            entity_id: Some(id.to_string()),
            summary: format!(
                "Devolución de {worker_name} ({store_name}) {}: {accepted_total} de {declared} unidades",
                match decision {
                    "accepted" => "aceptada",
                    "adjusted" => "ajustada",
                    _ => "rechazada",
                }
            ),
            changes: Some(json!({ "validation_status": { "from": "por_validar", "to": decision } })),
            metadata: Some(json!({
                "declared_units": declared,
                "accepted_units": accepted_total,
                "units_returned_to_stock": returned_units,
                "movements": movements,
                "note": note,
            })),
            error_message: None,
        },
    )
    .await?;
    tx.commit().await?;
    service::get(pool, id).await
}

// ───────────────────────── Informe de devoluciones ─────────────────────────

#[derive(Debug, Default, Deserialize)]
pub struct SummaryFilter {
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SummaryRow {
    pub key: String,
    pub label: String,
    pub reports: i64,
    pub declared_units: i64,
    /// Declaradas que aún esperan validación.
    pub pending_units: i64,
    /// Unidades que el administrador aceptó (volvieron al inventario).
    pub accepted_units: i64,
    /// Declaradas que se rechazaron o recortaron al validar.
    pub rejected_units: i64,
    /// Valor a precio de venta actual; las líneas sin equivalencia en el inventario no suman.
    pub declared_value: i64,
    pub pending_value: i64,
    pub accepted_value: i64,
    pub unmapped_units: i64,
}

#[derive(Debug, Serialize)]
pub struct ReturnsSummary {
    pub total: SummaryRow,
    pub by_worker: Vec<SummaryRow>,
    pub by_product: Vec<SummaryRow>,
    pub by_reason: Vec<SummaryRow>,
}

async fn aggregate(
    pool: &PgPool,
    key: &str,
    label: &str,
    filter: &SummaryFilter,
) -> Result<Vec<SummaryRow>, AppError> {
    let sql = format!(
        "SELECT {key} AS key, MAX({label}) AS label,
                COUNT(DISTINCT r.id)::bigint AS reports,
                COALESCE(SUM(i.quantity), 0)::bigint AS declared_units,
                COALESCE(SUM(CASE WHEN r.validation_status = 'por_validar' THEN i.quantity ELSE 0 END), 0)::bigint AS pending_units,
                COALESCE(SUM(COALESCE(i.accepted_qty, 0)), 0)::bigint AS accepted_units,
                COALESCE(SUM(CASE WHEN i.accepted_qty IS NOT NULL THEN i.quantity - i.accepted_qty ELSE 0 END), 0)::bigint AS rejected_units,
                COALESCE(SUM(i.quantity::bigint * i.units_per * COALESCE(v.price, 0)), 0)::bigint AS declared_value,
                COALESCE(SUM(CASE WHEN r.validation_status = 'por_validar' THEN i.quantity::bigint * i.units_per * COALESCE(v.price, 0) ELSE 0 END), 0)::bigint AS pending_value,
                COALESCE(SUM(COALESCE(i.accepted_qty, 0)::bigint * i.units_per * COALESCE(v.price, 0)), 0)::bigint AS accepted_value,
                COALESCE(SUM(CASE WHEN i.variant_id IS NULL THEN i.quantity ELSE 0 END), 0)::bigint AS unmapped_units
           FROM seller_return_reports r
           JOIN seller_return_report_items i ON i.report_pk = r.id
           LEFT JOIN product_variants v ON v.id = i.variant_id
          WHERE ($1::date IS NULL OR r.report_date >= $1) AND ($2::date IS NULL OR r.report_date <= $2)
          GROUP BY 1 ORDER BY declared_value DESC, declared_units DESC, 1"
    );
    Ok(sqlx::query_as(&sql)
        .bind(filter.date_from)
        .bind(filter.date_to)
        .fetch_all(pool)
        .await?)
}

pub async fn summary(pool: &PgPool, filter: SummaryFilter) -> Result<ReturnsSummary, AppError> {
    if let (Some(from), Some(to)) = (filter.date_from, filter.date_to) {
        if from > to {
            return Err(AppError::validation("La fecha inicial no puede ser posterior a la final"));
        }
    }
    let by_worker = aggregate(pool, "r.worker_id", "r.worker_name", &filter).await?;
    let by_product = aggregate(
        pool,
        "COALESCE(i.variant_id::text, 'n:' || lower(btrim(i.name)))",
        "COALESCE((SELECT p.name FROM products p WHERE p.id = v.product_id), i.name)",
        &filter,
    )
    .await?;
    let by_reason = aggregate(pool, "r.reason_code", "r.reason_code", &filter).await?;
    let mut total = aggregate(pool, "'total'", "'Total'", &filter).await?;
    let total = total.pop().unwrap_or(SummaryRow {
        key: "total".into(),
        label: "Total".into(),
        reports: 0,
        declared_units: 0,
        pending_units: 0,
        accepted_units: 0,
        rejected_units: 0,
        declared_value: 0,
        pending_value: 0,
        accepted_value: 0,
        unmapped_units: 0,
    });
    Ok(ReturnsSummary { total, by_worker, by_product, by_reason })
}
