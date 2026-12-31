use std::collections::HashMap;

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::calc;
use super::dto::{
    CreateReturnDto, DevolucionesDelPeriodo, ReturnFilterDto, ReturnItemDto, ReturnTotals,
    VoidReturnDto,
};
use super::models::{
    ReturnDestination, ReturnDetail, ReturnPreview, ReturnPreviewLine, ReturnableItem,
    ReturnableSale, SaleReturn, SaleReturnItem,
};
use crate::modules::audit::{
    actor::{actor_or_system, declared_actor},
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};
use crate::modules::inventory::{
    dto::StockOutMilliDto, models::MovementType, repository as inventory_repo,
};
use crate::modules::payroll::edit_adjustments;

pub enum ReturnError {
    Db(sqlx::Error),
    SaleNotFound,
    SaleNotReturnable(String),
    EmptyItems,
    InvalidQuantity,
    DuplicateItem(i32),
    ItemNotInSale(i32),
    ExceedsAvailable {
        sale_item_id: i32,
        available_milli: i64,
        requested_milli: i64,
    },
    InconsistentSale,
    ReturnNotFound,
    AlreadyVoided,
    CannotRevertStock {
        variant_id: i32,
        stock_milli: i64,
        needed_milli: i64,
    },
}

impl From<sqlx::Error> for ReturnError {
    fn from(error: sqlx::Error) -> Self {
        Self::Db(error)
    }
}

/// Unidades enteras que cubre una cantidad en milésimas (techo): lo que se muestra y suma en
/// las columnas enteras heredadas.
fn ceil_units(milli: i64) -> i32 {
    ((milli + crate::types::quantity::QTY_SCALE - 1) / crate::types::quantity::QTY_SCALE) as i32
}

/// Una línea ya calculada.
struct PlanLine {
    sale_item_id: i32,
    variant_id: i32,
    unit_cost: Option<i64>,
    quantity: i32,
    quantity_milli: i64,
    destination: ReturnDestination,
    value: i64,
    tax: i64,
}

struct Plan {
    sale_id: i32,
    lines: Vec<PlanLine>,
    total_value: i64,
    total_tax: i64,
    total_units: i64,
    sale_date: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct SaleHead {
    status: String,
    gross_semantics: bool,
    discount: i64,
    total: i64,
    created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct SoldItem {
    id: i32,
    variant_id: i32,
    quantity_milli: i64,
    unit_cost: Option<i64>,
    discount: i64,
    tax: i64,
    subtotal: i64,
}

const RETURN_SELECT: &str = r#"
    SELECT r.id, r.sale_id, s.customer_id, c.name AS customer_name, r.route_id,
           r.deliverer_id, r.deliverer_name, r.return_date, r.reason_code, r.reason_note,
           r.status, r.total_value, r.total_tax, r.total_units, r.created_by, r.created_at,
           r.voided_at, r.void_reason, r.voided_by, r.credit_applied
    FROM sale_returns r
    JOIN sales s ON s.id = r.sale_id
    LEFT JOIN customers c ON c.id = s.customer_id
"#;

/// Valida y calcula una devolución. Con `lock`, bloquea la venta y las
/// variantes (solo dentro de la transacción de confirmación).
async fn build_plan(
    conn: &mut PgConnection,
    sale_id: i32,
    items: &[ReturnItemDto],
    lock: bool,
) -> Result<Plan, ReturnError> {
    if items.is_empty() {
        return Err(ReturnError::EmptyItems);
    }
    if items.iter().any(|item| item.milli() <= 0 || item.milli() > crate::types::quantity::QTY_MAX_MILLI) {
        return Err(ReturnError::InvalidQuantity);
    }
    let mut seen = std::collections::HashSet::new();
    for item in items {
        if !seen.insert(item.sale_item_id) {
            return Err(ReturnError::DuplicateItem(item.sale_item_id));
        }
    }

    let head_sql = if lock {
        "SELECT status::TEXT AS status, gross_semantics, discount, total, created_at
         FROM sales WHERE id = $1 FOR UPDATE"
    } else {
        "SELECT status::TEXT AS status, gross_semantics, discount, total, created_at
         FROM sales WHERE id = $1"
    };
    let head = sqlx::query_as::<_, SaleHead>(head_sql)
        .bind(sale_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(ReturnError::SaleNotFound)?;
    if head.status != "completed" {
        return Err(ReturnError::SaleNotReturnable(
            "La venta está anulada o ya fue devuelta por completo".to_string(),
        ));
    }
    if !head.gross_semantics {
        return Err(ReturnError::SaleNotReturnable(
            "Esta venta es de una versión anterior y no admite devolución por ítems".to_string(),
        ));
    }

    let sold = sqlx::query_as::<_, SoldItem>(
        "SELECT id, variant_id, quantity_milli, unit_cost, discount, tax, subtotal
         FROM sale_items WHERE sale_id = $1 ORDER BY id",
    )
    .bind(sale_id)
    .fetch_all(&mut *conn)
    .await?;

    if lock {
        let mut variant_ids: Vec<i32> = sold.iter().map(|item| item.variant_id).collect();
        variant_ids.sort_unstable();
        variant_ids.dedup();
        sqlx::query_scalar::<_, i32>(
            "SELECT id FROM product_variants WHERE id = ANY($1) ORDER BY id FOR UPDATE",
        )
        .bind(&variant_ids)
        .fetch_all(&mut *conn)
        .await?;
    }

    let returned: HashMap<i32, i64> = sqlx::query_as::<_, (i32, i64)>(
        "SELECT i.sale_item_id, SUM(i.quantity_milli)::BIGINT
         FROM sale_return_items i JOIN sale_returns r ON r.id = i.return_id
         WHERE r.sale_id = $1 AND r.status = 'confirmed'
         GROUP BY i.sale_item_id",
    )
    .bind(sale_id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();

    let decimals: i32 =
        sqlx::query_scalar("SELECT currency_decimals::INT FROM app_settings WHERE id = 1")
            .fetch_one(&mut *conn)
            .await?;
    let decimals = decimals.clamp(0, 2) as u8;

    let nets = calc::net_per_line(
        head.discount,
        &sold
            .iter()
            .map(|item| (item.discount, item.subtotal))
            .collect::<Vec<_>>(),
    )
    .filter(|nets| nets.iter().sum::<i64>() == head.total)
    .ok_or(ReturnError::InconsistentSale)?;

    let mut lines = Vec::with_capacity(items.len());
    let (mut total_value, mut total_tax, mut total_units) = (0_i64, 0_i64, 0_i64);
    for item in items {
        let index = sold
            .iter()
            .position(|line| line.id == item.sale_item_id)
            .ok_or(ReturnError::ItemNotInSale(item.sale_item_id))?;
        let line = &sold[index];
        let already = returned.get(&line.id).copied().unwrap_or(0);
        let asked_milli = item.milli();
        let available = line.quantity_milli - already;
        if asked_milli > available {
            return Err(ReturnError::ExceedsAvailable {
                sale_item_id: line.id,
                available_milli: available.max(0),
                requested_milli: asked_milli,
            });
        }
        let (value, tax) = calc::return_amounts_milli(
            nets[index],
            line.tax,
            line.quantity_milli,
            already,
            asked_milli,
            decimals,
        );
        let line_units = ceil_units(asked_milli);
        total_value += value;
        total_tax += tax;
        total_units += i64::from(line_units);
        lines.push(PlanLine {
            sale_item_id: line.id,
            variant_id: line.variant_id,
            unit_cost: line.unit_cost,
            quantity: line_units,
            quantity_milli: asked_milli,
            destination: item.destination,
            value,
            tax,
        });
    }

    Ok(Plan {
        sale_id,
        lines,
        total_value,
        total_tax,
        total_units,
        sale_date: head.created_at,
    })
}

/// Cálculo sin guardar nada.
pub async fn preview_return(
    pool: &PgPool,
    sale_id: i32,
    items: &[ReturnItemDto],
) -> Result<ReturnPreview, ReturnError> {
    let mut conn = pool.acquire().await?;
    let plan = build_plan(&mut conn, sale_id, items, false).await?;
    Ok(ReturnPreview {
        lines: plan
            .lines
            .iter()
            .map(|line| ReturnPreviewLine {
                sale_item_id: line.sale_item_id,
                quantity: line.quantity,
                quantity_milli: (line.quantity_milli % crate::types::quantity::QTY_SCALE != 0)
                    .then_some(line.quantity_milli),
                value: line.value,
                tax: line.tax,
            })
            .collect(),
        total_value: plan.total_value,
        total_tax: plan.total_tax,
        total_units: plan.total_units,
    })
}

/// Fecha de la sale en UTC (la fecha local exacta la valida la interfaz): se
/// admite un día de margen por la zona horaria.
pub fn date_is_plausible(date: NaiveDate, sale_date: DateTime<Utc>, today: NaiveDate) -> bool {
    date >= sale_date.date_naive() - chrono::Days::new(1) && date <= today + chrono::Days::new(1)
}

pub async fn create_return(
    pool: &PgPool,
    dto: CreateReturnDto,
) -> Result<ReturnDetail, ReturnError> {
    create_return_with(pool, dto, None).await
}

/// Devolución de dinero que nace de un informe del vendedor ya validado (P2): si el stock ya
/// subió al validar el informe (`stock_applied`), aquí NO se repone otra vez
/// (`sale_returns.stock_from_report`). El informe queda enlazado (`sale_return_id`).
pub async fn create_return_from_report(
    pool: &PgPool,
    dto: CreateReturnDto,
    report_id: i64,
) -> Result<ReturnDetail, ReturnError> {
    create_return_with(pool, dto, Some(report_id)).await
}

/// Lo que un informe del vendedor ya devolvió al inventario no puede devolverse otra vez a mano.
async fn check_not_already_in_reports(conn: &mut PgConnection, plan: &Plan) -> Result<(), ReturnError> {
    let mut asked: HashMap<i32, i64> = HashMap::new();
    for line in &plan.lines {
        *asked.entry(line.variant_id).or_insert(0) += line.quantity_milli;
    }
    for (variant, quantity) in asked {
        let sold: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(quantity_milli), 0)::bigint FROM sale_items WHERE sale_id = $1 AND variant_id = $2",
        )
        .bind(plan.sale_id)
        .bind(variant)
        .fetch_one(&mut *conn)
        .await?;
        let used = crate::modules::seller_reports::validation::already_returned(&mut *conn, plan.sale_id, variant, 0)
            .await
            .map_err(|error| ReturnError::SaleNotReturnable(error.to_string()))?;
        if used + quantity > sold {
            return Err(ReturnError::SaleNotReturnable(
                "Parte de esta mercancía ya volvió con un informe del vendedor. Usa «Registrar devolución de dinero» en ese informe".to_string(),
            ));
        }
    }
    Ok(())
}

/// La mercancía devuelta se descuenta de lo que el cliente aún debe de esa venta (nunca más que el
/// saldo: lo ya pagado se devuelve como dinero).
async fn apply_to_credit(conn: &mut PgConnection, return_id: i64, sale_id: i32, value: i64) -> Result<(), ReturnError> {
    let fiados: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT f.id,
                (f.total - f.returned - COALESCE((SELECT SUM(amount) FROM fiado_payments p
                                                   WHERE p.fiado_id = f.id AND p.status = 'active'), 0))::bigint
           FROM fiados f
           JOIN imported_workday_sales iw
             ON iw.device_id = f.device_id AND iw.source_sale_id = f.source_sale_id
          WHERE iw.sale_id = $1 AND f.status = 'active'
          ORDER BY f.id
            FOR UPDATE OF f",
    )
    .bind(sale_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut left = value;
    for (fiado_id, balance) in fiados {
        let take = balance.min(left).max(0);
        if take == 0 {
            continue;
        }
        sqlx::query("UPDATE fiados SET returned = returned + $2 WHERE id = $1")
            .bind(fiado_id)
            .bind(take)
            .execute(&mut *conn)
            .await?;
        left -= take;
    }
    sqlx::query("UPDATE sale_returns SET credit_applied = $2 WHERE id = $1")
        .bind(return_id)
        .bind(value - left)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Al anular una devolución la deuda descontada vuelve.
async fn restore_credit(conn: &mut PgConnection, return_id: i64, sale_id: i32) -> Result<(), ReturnError> {
    let mut left: i64 = sqlx::query_scalar("SELECT credit_applied FROM sale_returns WHERE id = $1")
        .bind(return_id)
        .fetch_one(&mut *conn)
        .await?;
    let fiados: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT f.id, f.returned
           FROM fiados f
           JOIN imported_workday_sales iw
             ON iw.device_id = f.device_id AND iw.source_sale_id = f.source_sale_id
          WHERE iw.sale_id = $1 AND f.returned > 0
          ORDER BY f.id
            FOR UPDATE OF f",
    )
    .bind(sale_id)
    .fetch_all(&mut *conn)
    .await?;
    for (fiado_id, returned) in fiados {
        let take = returned.min(left);
        sqlx::query("UPDATE fiados SET returned = returned - $2 WHERE id = $1")
            .bind(fiado_id)
            .bind(take)
            .execute(&mut *conn)
            .await?;
        left -= take;
    }
    Ok(())
}

/// Datos del informe validado que origina una devolución de dinero.
struct ReportOrigin {
    id: i64,
    stock_applied: bool,
}

async fn create_return_with(
    pool: &PgPool,
    dto: CreateReturnDto,
    from_report: Option<i64>,
) -> Result<ReturnDetail, ReturnError> {
    let mut tx = pool.begin().await?;

    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(dto.idempotency_key.to_string())
        .execute(&mut *tx)
        .await?;
    let existing: Option<i64> =
        sqlx::query_scalar("SELECT id FROM sale_returns WHERE idempotency_key = $1")
            .bind(dto.idempotency_key)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some(id) = existing {
        tx.rollback().await?;
        return get_return(pool, id)
            .await?
            .ok_or(ReturnError::ReturnNotFound);
    }

    let plan = build_plan(&mut tx, dto.sale_id, &dto.items, true).await?;
    if !date_is_plausible(dto.return_date, plan.sale_date, Utc::now().date_naive()) {
        return Err(ReturnError::SaleNotReturnable(
            "La fecha de la devolución no puede ser anterior a la venta ni futura".to_string(),
        ));
    }
    let origin = match from_report {
        Some(report_id) => Some(check_report_origin(&mut tx, report_id, &plan).await?),
        None => None,
    };
    let stock_from_report = origin.as_ref().is_some_and(|o| o.stock_applied);
    if origin.is_none() {
        check_not_already_in_reports(&mut tx, &plan).await?;
    }

    if let Some(route_id) = dto.route_id {
        let exists: Option<i32> = sqlx::query_scalar("SELECT id FROM delivery_routes WHERE id = $1")
            .bind(route_id)
            .fetch_optional(&mut *tx)
            .await?;
        if exists.is_none() {
            return Err(ReturnError::SaleNotReturnable(
                "La ruta elegida no existe".to_string(),
            ));
        }
    }
    // El nombre del entregador es una foto: si no se escribió, se toma del registro real.
    let mut driver_name = dto.deliverer_name.clone();
    if let Some(deliverer_id) = dto.deliverer_id {
        let real: Option<String> =
            sqlx::query_scalar("SELECT name FROM delivery_drivers WHERE id = $1")
                .bind(deliverer_id)
                .fetch_optional(&mut *tx)
                .await?;
        match real {
            None => {
                return Err(ReturnError::SaleNotReturnable(
                    "El entregador elegido no existe".to_string(),
                ))
            }
            Some(name) if driver_name.as_deref().is_none_or(|n| n.trim().is_empty()) => {
                driver_name = Some(name);
            }
            Some(_) => {}
        }
    }

    let created_by = actor_or_system(&dto.created_by);
    let actor = declared_actor(&dto.created_by);
    let note = dto
        .reason_note
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let deliverer_name = driver_name
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());

    let return_id: i64 = sqlx::query_scalar(
        "INSERT INTO sale_returns
             (idempotency_key, sale_id, route_id, deliverer_id, deliverer_name, return_date,
              reason_code, reason_note, total_value, total_tax, total_units, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id",
    )
    .bind(dto.idempotency_key)
    .bind(plan.sale_id)
    .bind(dto.route_id)
    .bind(dto.deliverer_id)
    .bind(deliverer_name)
    .bind(dto.return_date)
    .bind(dto.reason_code.code())
    .bind(note)
    .bind(plan.total_value)
    .bind(plan.total_tax)
    .bind(plan.total_units as i32)
    .bind(&created_by)
    .fetch_one(&mut *tx)
    .await?;

    let stock_note = format!("Devolución #{return_id} de venta #{}", plan.sale_id);
    for line in &plan.lines {
        sqlx::query(
            "INSERT INTO sale_return_items
                 (return_id, sale_item_id, variant_id, quantity, quantity_milli, destination, value, tax)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(return_id)
        .bind(line.sale_item_id)
        .bind(line.variant_id)
        .bind(line.quantity)
        .bind(line.quantity_milli)
        .bind(line.destination.code())
        .bind(line.value)
        .bind(line.tax)
        .execute(&mut *tx)
        .await?;

        if line.destination == ReturnDestination::Restock && !stock_from_report {
            inventory_repo::apply_stock_return_milli(
                &mut tx,
                line.variant_id,
                line.quantity_milli,
                line.unit_cost,
                plan.sale_id,
                &stock_note,
                &created_by,
            )
            .await?;
        }
    }

    apply_to_credit(&mut tx, return_id, plan.sale_id, plan.total_value).await?;

    if let Some(origin) = &origin {
        sqlx::query(
            "UPDATE sale_returns SET source_report_id = $2, stock_from_report = $3 WHERE id = $1",
        )
        .bind(return_id)
        .bind(origin.id)
        .bind(stock_from_report)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE seller_return_reports SET sale_return_id = $2 WHERE id = $1")
            .bind(origin.id)
            .bind(return_id)
            .execute(&mut *tx)
            .await?;
    }

    let restocked: i64 = plan
        .lines
        .iter()
        .filter(|line| line.destination == ReturnDestination::Restock)
        .map(|line| i64::from(line.quantity))
        .sum();
    audit_repo::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: Some(Uuid::new_v4()),
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "return_create".to_string(),
            outcome: AuditOutcome::Success,
            actor,
            entity_type: Some("sale_return".to_string()),
            entity_id: Some(return_id.to_string()),
            summary: format!("Devolución #{return_id} de la venta #{}", plan.sale_id),
            changes: None,
            metadata: Some(json!({
                "sale_id": plan.sale_id,
                "reason": dto.reason_code.code(),
                "route_id": dto.route_id,
                "deliverer_id": dto.deliverer_id,
                "value": plan.total_value,
                "tax": plan.total_tax,
                "units": plan.total_units,
                "units_restocked": if stock_from_report { 0 } else { restocked },
                "source_report_id": origin.as_ref().map(|o| o.id),
                "stock_from_report": stock_from_report,
                "units_wasted": plan.total_units - restocked,
                "idempotency_key": dto.idempotency_key,
            })),
            error_message: None,
        },
    )
    .await?;

    tx.commit().await?;
    get_return(pool, return_id)
        .await?
        .ok_or(ReturnError::ReturnNotFound)
}

/// El informe debe estar validado (aceptado/ajustado), vinculado a esta venta, sin otra
/// devolución de dinero, y lo devuelto por producto no puede pasar de lo que se aceptó.
async fn check_report_origin(
    conn: &mut PgConnection,
    report_id: i64,
    plan: &Plan,
) -> Result<ReportOrigin, ReturnError> {
    // (validation_status, stock_applied, sale_return_id, sale_id, sale_link)
    type OriginRow = (String, bool, Option<i64>, Option<i32>, String);
    let head: Option<OriginRow> = sqlx::query_as(
        "SELECT validation_status,
                stock_applied OR EXISTS (SELECT 1 FROM seller_return_report_items i
                                          WHERE i.report_pk = r.id AND i.discarded),
                sale_return_id, sale_id, sale_link
           FROM seller_return_reports r WHERE id = $1 FOR UPDATE",
    )
    .bind(report_id)
    .fetch_optional(&mut *conn)
    .await?;
    let invalid = |message: &str| ReturnError::SaleNotReturnable(message.to_string());
    let Some((validation, stock_applied, sale_return_id, sale_id, link)) = head else {
        return Err(invalid("El informe del vendedor no existe"));
    };
    if !matches!(validation.as_str(), "accepted" | "adjusted") {
        return Err(invalid("El informe del vendedor debe estar validado (aceptado o ajustado)"));
    }
    if sale_return_id.is_some() {
        return Err(invalid("Ese informe ya tiene una devolución de dinero"));
    }
    if link != "linked" || sale_id != Some(plan.sale_id) {
        return Err(invalid("El informe no está vinculado a esa venta"));
    }
    let accepted: Vec<(i32, i64)> = sqlx::query_as(
        "SELECT variant_id, SUM(accepted_qty_milli::bigint * units_per)::bigint
           FROM seller_return_report_items
          WHERE report_pk = $1 AND variant_id IS NOT NULL AND COALESCE(accepted_qty_milli, 0) > 0
          GROUP BY variant_id",
    )
    .bind(report_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut asked: HashMap<i32, i64> = HashMap::new();
    for line in &plan.lines {
        *asked.entry(line.variant_id).or_insert(0) += line.quantity_milli;
    }
    for (variant, quantity) in asked {
        let allowed = accepted
            .iter()
            .find(|(v, _)| *v == variant)
            .map_or(0, |(_, q)| *q);
        if quantity > allowed {
            return Err(invalid(
                "La devolución de dinero supera lo que el administrador aceptó en el informe",
            ));
        }
    }
    Ok(ReportOrigin { id: report_id, stock_applied })
}

pub async fn void_return(
    pool: &PgPool,
    id: i64,
    dto: VoidReturnDto,
) -> Result<ReturnDetail, ReturnError> {
    let mut tx = pool.begin().await?;
    edit_adjustments::block_closing(&mut tx).await?;

    let head: Option<(String, i32, bool)> = sqlx::query_as(
        "SELECT status, sale_id, stock_from_report FROM sale_returns WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (status, sale_id, stock_from_report) = head.ok_or(ReturnError::ReturnNotFound)?;
    if status != "confirmed" {
        return Err(ReturnError::AlreadyVoided);
    }

    let mut items = sqlx::query_as::<_, (i32, i64, String, Option<i64>)>(
        "SELECT i.variant_id, i.quantity_milli, i.destination, si.unit_cost
         FROM sale_return_items i JOIN sale_items si ON si.id = i.sale_item_id
         WHERE i.return_id = $1 ORDER BY i.variant_id, i.id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    // Si el stock subió al validar el informe (no con esta devolución), anular el dinero no lo baja.
    items.retain(|(_, _, destination, _)| destination == "restock" && !stock_from_report);

    // Primero se comprueba todo el stock: o se revierte completo o nada.
    let mut needed: HashMap<i32, i64> = HashMap::new();
    for (variant_id, quantity, _, _) in &items {
        *needed.entry(*variant_id).or_insert(0) += quantity;
    }
    let mut variant_ids: Vec<i32> = needed.keys().copied().collect();
    variant_ids.sort_unstable();
    for variant_id in variant_ids {
        let (stock, allow_negative): (i64, bool) = sqlx::query_as(
            "SELECT stock_milli, allow_negative FROM product_variants WHERE id = $1 FOR UPDATE",
        )
        .bind(variant_id)
        .fetch_one(&mut *tx)
        .await?;
        let required = needed[&variant_id];
        if stock < required && !allow_negative {
            return Err(ReturnError::CannotRevertStock {
                variant_id,
                stock_milli: stock,
                needed_milli: required,
            });
        }
    }

    let actor = declared_actor(&dto.performed_by);
    let performer = actor_or_system(&dto.performed_by);
    let stock_note = format!("Anulación de devolución #{id}");
    for (variant_id, quantity, _, unit_cost) in &items {
        inventory_repo::apply_stock_out_milli(
            &mut tx,
            StockOutMilliDto {
                variant_id: *variant_id,
                quantity_milli: *quantity,
                unit_cost: *unit_cost,
                reason: None,
                notes: Some(stock_note.clone()),
                created_by: Some(performer.clone()),
                sale_id: Some(sale_id),
                idempotency_key: None,
            },
            MovementType::ManualOut,
        )
        .await?;
    }

    let updated = sqlx::query(
        "UPDATE sale_returns
         SET status = 'voided', voided_at = NOW(), void_reason = $2, voided_by = $3
         WHERE id = $1 AND status = 'confirmed'",
    )
    .bind(id)
    .bind(dto.reason.trim())
    .bind(&performer)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(ReturnError::AlreadyVoided);
    }
    restore_credit(&mut tx, id, sale_id).await?;
    // Si ya se le había descontado al vendedor en una liquidación cerrada, se le repone en la próxima.
    let payroll_restored = edit_adjustments::register_voided_return(&mut tx, id).await?;
    // Un informe aceptado al crear ESTA devolución vuelve a quedar por validar: lo aceptado se deshizo con ella.
    sqlx::query(
        "WITH reopened AS (
             UPDATE seller_return_reports r
                SET sale_return_id = NULL, status = 'pendiente', handled_by = NULL, handled_at = NULL,
                    handled_note = NULL, validation_status = 'por_validar', validated_by = NULL,
                    validated_at = NULL, validation_note = NULL
               FROM sale_returns s
              WHERE s.id = $1 AND s.source_report_id IS NULL AND r.sale_return_id = $1
                AND r.validated_at = r.handled_at
             RETURNING r.id)
         UPDATE seller_return_report_items SET accepted_qty_milli = NULL, accepted_qty = NULL
          WHERE report_pk IN (SELECT id FROM reopened)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    // El informe vuelve a poder tener su devolución de dinero.
    sqlx::query(
        "UPDATE seller_return_reports r SET sale_return_id = NULL
           FROM sale_returns s
          WHERE s.id = $1 AND s.source_report_id = r.id AND r.sale_return_id = $1",
    )
    .bind(id)
        .execute(&mut *tx)
        .await?;

    audit_repo::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: Some(Uuid::new_v4()),
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "return_void".to_string(),
            outcome: AuditOutcome::Success,
            actor,
            entity_type: Some("sale_return".to_string()),
            entity_id: Some(id.to_string()),
            summary: format!("Anulación de la devolución #{id}"),
            changes: Some(json!({ "status": { "from": "confirmed", "to": "voided" } })),
            metadata: Some(json!({
                "sale_id": sale_id,
                "reason": dto.reason.trim(),
                "payroll_restored": payroll_restored,
                "units_reverted": items.iter().map(|item| i64::from(ceil_units(item.1))).sum::<i64>(),
            })),
            error_message: None,
        },
    )
    .await?;

    tx.commit().await?;
    get_return(pool, id)
        .await?
        .ok_or(ReturnError::ReturnNotFound)
}

pub async fn get_return(pool: &PgPool, id: i64) -> Result<Option<ReturnDetail>, sqlx::Error> {
    let header = sqlx::query_as::<_, SaleReturn>(&format!("{RETURN_SELECT} WHERE r.id = $1"))
        .bind(id)
        .fetch_optional(pool)
        .await?;
    let Some(header) = header else {
        return Ok(None);
    };
    let items = sqlx::query_as::<_, SaleReturnItem>(
        "SELECT i.id, i.sale_item_id, i.variant_id, i.quantity, i.quantity_milli, i.destination, i.value, i.tax,
                p.name AS product_name, v.sku, COALESCE(v.attributes, '{}'::jsonb) AS attributes
         FROM sale_return_items i
         JOIN product_variants v ON v.id = i.variant_id
         JOIN products p ON p.id = v.product_id
         WHERE i.return_id = $1 ORDER BY i.id",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    Ok(Some(ReturnDetail { header, items }))
}

const FILTER_SQL: &str = r#"
    WHERE ($1::date IS NULL OR r.return_date >= $1)
      AND ($2::date IS NULL OR r.return_date <= $2)
      AND ($3::int IS NULL OR r.route_id = $3)
      AND ($4::int IS NULL OR r.deliverer_id = $4)
      AND ($5::text IS NULL OR r.reason_code = $5)
      AND ($6::int IS NULL OR r.sale_id = $6)
      AND ($7::text IS NULL OR r.status = $7)
"#;

pub async fn list_returns(
    pool: &PgPool,
    filter: &ReturnFilterDto,
    page: i64,
    page_size: i64,
) -> Result<(Vec<SaleReturn>, i64, ReturnTotals), sqlx::Error> {
    let reason = filter.reason_code.map(|reason| reason.code());
    let data = sqlx::query_as::<_, SaleReturn>(&format!(
        "{RETURN_SELECT} {FILTER_SQL} ORDER BY r.return_date DESC, r.id DESC LIMIT $8 OFFSET $9"
    ))
    .bind(filter.date_from)
    .bind(filter.date_to)
    .bind(filter.route_id)
    .bind(filter.deliverer_id)
    .bind(reason)
    .bind(filter.sale_id)
    .bind(filter.status.as_deref())
    .bind(page_size)
    .bind((page - 1) * page_size)
    .fetch_all(pool)
    .await?;

    let total: i64 =
        sqlx::query_scalar(&format!("SELECT COUNT(*) FROM sale_returns r {FILTER_SQL}"))
            .bind(filter.date_from)
            .bind(filter.date_to)
            .bind(filter.route_id)
            .bind(filter.deliverer_id)
            .bind(reason)
            .bind(filter.sale_id)
            .bind(filter.status.as_deref())
            .fetch_one(pool)
            .await?;

    let (count, units, value, tax): (i64, i64, i64, i64) = sqlx::query_as(&format!(
        "SELECT COUNT(*), COALESCE(SUM(r.total_units), 0)::BIGINT,
                COALESCE(SUM(r.total_value), 0)::BIGINT, COALESCE(SUM(r.total_tax), 0)::BIGINT
         FROM sale_returns r {FILTER_SQL} AND r.status = 'confirmed'"
    ))
    .bind(filter.date_from)
    .bind(filter.date_to)
    .bind(filter.route_id)
    .bind(filter.deliverer_id)
    .bind(reason)
    .bind(filter.sale_id)
    .bind(filter.status.as_deref())
    .fetch_one(pool)
    .await?;

    Ok((
        data,
        total,
        ReturnTotals {
            count,
            units,
            value,
            tax,
        },
    ))
}

pub async fn get_returnable_sale(
    pool: &PgPool,
    sale_id: i32,
) -> Result<Option<ReturnableSale>, sqlx::Error> {
    let head = sqlx::query_as::<
        _,
        (
            Option<i32>,
            Option<String>,
            DateTime<Utc>,
            i64,
            String,
            bool,
        ),
    >(
        "SELECT s.customer_id, c.name, s.created_at, s.total, s.status::TEXT, s.gross_semantics
         FROM sales s LEFT JOIN customers c ON c.id = s.customer_id WHERE s.id = $1",
    )
    .bind(sale_id)
    .fetch_optional(pool)
    .await?;
    let Some((customer_id, customer_name, created_at, total, status, gross)) = head else {
        return Ok(None);
    };

    let items = sqlx::query_as::<_, ReturnableItem>(
        "SELECT si.id AS sale_item_id, si.variant_id, p.name AS product_name, v.sku,
                COALESCE(v.attributes, '{}'::jsonb) AS attributes,
                si.quantity AS sold,
                CEIL(COALESCE(ret.q, 0) / 1000.0)::INT AS returned,
                CEIL((si.quantity_milli - COALESCE(ret.q, 0)) / 1000.0)::INT AS available,
                si.quantity_milli AS sold_milli,
                COALESCE(ret.q, 0)::BIGINT AS returned_milli,
                (si.quantity_milli - COALESCE(ret.q, 0))::BIGINT AS available_milli
         FROM sale_items si
         JOIN product_variants v ON v.id = si.variant_id
         JOIN products p ON p.id = v.product_id
         LEFT JOIN (
             SELECT i.sale_item_id, SUM(i.quantity_milli) AS q
             FROM sale_return_items i JOIN sale_returns r ON r.id = i.return_id
             WHERE r.status = 'confirmed' GROUP BY i.sale_item_id
         ) ret ON ret.sale_item_id = si.id
         WHERE si.sale_id = $1 ORDER BY si.id",
    )
    .bind(sale_id)
    .fetch_all(pool)
    .await?;

    let blocked_reason = if status != "completed" {
        Some("La venta está anulada o ya fue devuelta por completo".to_string())
    } else if !gross {
        Some("Esta venta es de una versión anterior y no admite devolución por ítems".to_string())
    } else if items.iter().all(|item| item.available_milli <= 0) {
        Some("Todos los productos de esta venta ya fueron devueltos".to_string())
    } else {
        None
    };
    Ok(Some(ReturnableSale {
        sale_id,
        customer_id,
        customer_name,
        created_at,
        total,
        status,
        returnable: blocked_reason.is_none(),
        blocked_reason,
        items,
    }))
}

pub async fn devoluciones_del_periodo(
    pool: &PgPool,
    persona: i32,
    desde: NaiveDate,
    hasta: NaiveDate,
) -> Result<DevolucionesDelPeriodo, sqlx::Error> {
    let (value, tax, units, count): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(total_value), 0)::BIGINT, COALESCE(SUM(total_tax), 0)::BIGINT,
                COALESCE(SUM(total_units), 0)::BIGINT, COUNT(*)
         FROM sale_returns
         WHERE status = 'confirmed' AND deliverer_id = $1
           AND return_date BETWEEN $2 AND $3",
    )
    .bind(persona)
    .bind(desde)
    .bind(hasta)
    .fetch_one(pool)
    .await?;
    Ok(DevolucionesDelPeriodo {
        persona,
        desde,
        hasta,
        total_value: value,
        total_tax: tax,
        total_units: units,
        return_count: count,
    })
}

/// ¿La venta tiene devoluciones confirmadas? Lo usa `void_sale` para no
/// reponer dos veces el mismo stock.
pub async fn sale_has_confirmed_returns(
    conn: &mut PgConnection,
    sale_id: i32,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM sale_returns WHERE sale_id = $1 AND status = 'confirmed')",
    )
    .bind(sale_id)
    .fetch_one(&mut *conn)
    .await
}
