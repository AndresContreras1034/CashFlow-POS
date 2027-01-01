//! Ajuste de nómina por ediciones de ventas de períodos ya liquidados (P4b).
//!
//! Regla (la más conservadora del diseño, §3.5):
//!
//! * La liquidación cerrada **nunca** se reescribe.
//! * Cuando el administrador aplica una edición de una venta cuyo período del vendedor ya estaba
//!   liquidado (`mobile_sale_edits.period_closed`), la diferencia de total (`base_delta`, positiva o
//!   negativa) se registra aquí como «ajuste por edición» PENDIENTE de ese vendedor.
//! * El ajuste pendiente entra a la base de comisión del primer período del vendedor que se cierre
//!   después de registrarlo (el período que contiene el día del registro o, si ese no se cierra, el
//!   siguiente que se cierre). Al cerrar queda atado a esa liquidación y no vuelve a contar.
//! * Una fila pendiente por venta: una edición posterior de la misma venta REEMPLAZA el ajuste
//!   pendiente (el delta sigue siendo «total de hoy − total ya liquidado», sin sumar dos veces) y una
//!   edición ya incluida (por su id) no se vuelve a sumar.
//! * Una venta que deja de estar `completed` (anulada) no cuenta: el ajuste queda pendiente, visible
//!   y marcado «no cuenta», sin descontar ni pagar nada.
//! * Sin comisión (`receives_commission = false`) el ajuste no se consume: sigue pendiente.
//! * Como el resto de la base, la parte negativa no puede dejar la base de comisión por debajo de 0.
//!
//! El mismo camino repone lo descontado por una DEVOLUCIÓN ANULADA cuando su período ya estaba
//! liquidado (`payroll_return_adjustments`, migración 100): ver [`register_voided_return`].

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, Postgres, Transaction};

use crate::modules::audit::{
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository, dto::NewAuditEvent,
};
use crate::modules::auth::session;

fn edit_kind() -> String {
    "edit".to_string()
}

/// Un ajuste (pendiente o ya liquidado) tal como se muestra en la liquidación y en el CSV/PDF.
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct EditAdjustmentItem {
    /// `edit` (venta editada) o `return_void` (devolución anulada). El `id` es único dentro de su tipo.
    #[serde(default = "edit_kind")]
    pub kind: String,
    pub id: i64,
    /// Devolución anulada que se repone (solo `return_void`; ahí `edit_id` va vacío).
    #[serde(default)]
    pub return_id: Option<i64>,
    pub sale_id: i32,
    /// Factura/id de la venta del celular, para referenciarla.
    pub invoice: Option<String>,
    /// Última edición que compone el ajuste (id del celular) y su revisión.
    pub edit_id: String,
    pub revision: i32,
    /// Diferencia de total de la venta (centésimas, con signo).
    pub delta: i64,
    pub applied_on: NaiveDate,
    /// `false`: la venta ya no está completada (anulada); no suma ni resta.
    pub counted: bool,
}

/// Los dos tipos de ajuste, uno por fila. Se filtra por fuera (`a.worker_id`, `a.settlement_id`…).
const ITEM_SELECT: &str = "SELECT a.kind, a.id, a.return_id, a.sale_id,
        (SELECT i.source_invoice FROM imported_workday_sales i WHERE i.sale_id = a.sale_id LIMIT 1) AS invoice,
        a.edit_id, a.revision, a.delta, a.applied_on,
        (a.kind = 'sale_void' OR s.status = 'completed') AS counted
   FROM (SELECT 'edit' AS kind, id, NULL::BIGINT AS return_id, sale_id, edit_id::TEXT AS edit_id, revision,
                delta, applied_on, worker_id, settlement_id
           FROM payroll_edit_adjustments
          UNION ALL
         SELECT 'return_void', id, return_id, sale_id, '', 0,
                delta, applied_on, worker_id, settlement_id
           FROM payroll_return_adjustments WHERE delta <> 0
          UNION ALL
         SELECT 'sale_void', id, NULL::BIGINT, sale_id, '', 0,
                delta, applied_on, worker_id, settlement_id
           FROM payroll_void_adjustments) a
   JOIN sales s ON s.id = a.sale_id";

/// Suma de lo que cuenta (ventas completadas).
pub fn counted_total(items: &[EditAdjustmentItem]) -> i64 {
    items.iter().filter(|i| i.counted).map(|i| i.delta).sum()
}

/// Ajustes pendientes del vendedor registrados hasta `up_to` (inclusive).
pub async fn pending_for_worker(
    conn: &mut PgConnection,
    worker_id: &str,
    up_to: NaiveDate,
) -> Result<Vec<EditAdjustmentItem>, sqlx::Error> {
    sqlx::query_as(&format!(
        "{ITEM_SELECT}
          WHERE a.worker_id = $1 AND a.settlement_id IS NULL AND a.applied_on <= $2
          ORDER BY a.applied_on, a.kind, a.id"
    ))
    .bind(worker_id)
    .bind(up_to)
    .fetch_all(&mut *conn)
    .await
}

/// Ajustes que incluyó una liquidación (para mostrarla; la cifra oficial es la guardada en ella).
pub async fn of_settlement(
    conn: &mut PgConnection,
    settlement_id: i64,
) -> Result<Vec<EditAdjustmentItem>, sqlx::Error> {
    sqlx::query_as(&format!(
        "{ITEM_SELECT} WHERE a.settlement_id = $1 ORDER BY a.applied_on, a.kind, a.id"
    ))
    .bind(settlement_id)
    .fetch_all(&mut *conn)
    .await
}

/// Bloquea los ajustes pendientes (el cierre y el registro no se pisan).
pub async fn lock_pending(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    for table in ["payroll_edit_adjustments", "payroll_return_adjustments", "payroll_void_adjustments"] {
        sqlx::query(&format!("SELECT id FROM {table} WHERE settlement_id IS NULL FOR UPDATE"))
            .fetch_all(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Ata los ajustes (que contaron) a la liquidación recién creada.
pub async fn settle(conn: &mut PgConnection, items: &[&EditAdjustmentItem], settlement_id: i64) -> Result<(), sqlx::Error> {
    for (kind, table) in [
        ("edit", "payroll_edit_adjustments"),
        ("return_void", "payroll_return_adjustments"),
        ("sale_void", "payroll_void_adjustments"),
    ] {
        let ids: Vec<i64> = items.iter().filter(|i| i.kind == kind).map(|i| i.id).collect();
        if ids.is_empty() {
            continue;
        }
        sqlx::query(&format!("UPDATE {table} SET settlement_id = $2 WHERE id = ANY($1) AND settlement_id IS NULL"))
            .bind(ids)
            .bind(settlement_id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Lo que una devolución de `value` bajó DE VERDAD la base de comisión de su liquidación. `raw` es
/// ventas − devoluciones + ajustes sin el piso de 0; `restored`, el valor de las otras devoluciones de
/// esa liquidación que ya se anularon. Con el piso, reponer el valor completo pagaría de más. Pura.
pub fn effective_deduction(raw: i64, restored: i64, value: i64) -> i64 {
    let before = raw.saturating_add(restored);
    before.saturating_add(value).max(0) - before.max(0)
}

/// Impide que un período se cierre mientras se anula una devolución (y al revés): sin esto, un cierre
/// simultáneo podría descontarla sin que la anulación llegue a verlo. También pone en fila dos anulaciones
/// a la vez: la segunda necesita ver lo que repuso la primera. Llamar al empezar a anular.
pub async fn block_closing(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("LOCK TABLE payroll_settlements IN SHARE ROW EXCLUSIVE MODE").execute(&mut *conn).await?;
    Ok(())
}

/// Registra lo que hay que reponerle al vendedor por una devolución RECIÉN ANULADA que ya se le había
/// descontado en una liquidación cerrada. Devuelve la suma pendiente creada (0 si no corresponde: su
/// período sigue abierto, se registró después del cierre, no cobraba comisión o no bajó nada la base).
pub async fn register_voided_return(tx: &mut Transaction<'_, Postgres>, return_id: i64) -> Result<i64, sqlx::Error> {
    // Misma atribución y misma fecha (la del registro) con que la nómina la descontó.
    let deductions: Vec<(i64, String, i32, i64, i64, i64, NaiveDate)> = sqlx::query_as(
        "SELECT st.id, st.worker_id, r.sale_id, r.total_value,
                st.sales_total - st.returns_total + st.edit_adjustments_total,
                (SELECT COALESCE(SUM(a.return_value), 0) FROM payroll_return_adjustments a
                  WHERE a.source_settlement_id = st.id)::BIGINT,
                (NOW() AT TIME ZONE cfg.timezone)::DATE
           FROM sale_returns r
           JOIN sales s ON s.id = r.sale_id AND s.status = 'completed'
           CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
           JOIN payroll_settlements st
             ON (r.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN st.period_start AND st.period_end
            AND r.created_at <= st.closed_at AND st.receives_commission
          WHERE r.id = $1 AND r.status = 'voided'
            AND EXISTS (SELECT 1 FROM imported_workday_sales i
                          JOIN workday_sales_imports x
                            ON x.device_id = i.device_id AND x.export_id = i.source_export_id
                         WHERE i.sale_id = r.sale_id AND x.worker_id = st.worker_id)
            -- La venta que entró después de cerrar su período nunca se descontó: no hay nada que reponer.
            AND NOT EXISTS (SELECT 1 FROM imported_workday_sales i
                              JOIN workday_sales_imports x
                                ON x.device_id = i.device_id AND x.export_id = i.source_export_id
                              JOIN payroll_settlements p
                                ON p.worker_id = x.worker_id
                               AND (s.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN p.period_start AND p.period_end
                             WHERE i.sale_id = s.id AND x.worker_id = st.worker_id AND i.imported_at > p.closed_at)
          ORDER BY st.id",
    )
    .bind(return_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut total = 0;
    for (settlement_id, worker, sale_id, value, raw, restored, today) in deductions {
        let delta = effective_deduction(raw, restored, value);
        // Con delta 0 también se guarda: la siguiente anulación de esa liquidación necesita saberlo.
        let id: Option<i64> = sqlx::query_scalar(
            "INSERT INTO payroll_return_adjustments
                 (worker_id, return_id, sale_id, source_settlement_id, return_value, delta, applied_on)
             VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (return_id, worker_id) DO NOTHING RETURNING id",
        )
        .bind(&worker)
        .bind(return_id)
        .bind(sale_id)
        .bind(settlement_id)
        .bind(value)
        .bind(delta)
        .bind(today)
        .fetch_optional(&mut **tx)
        .await?;
        let Some(id) = id else { continue };
        total += delta;
        audit_repository::insert_event(
            tx,
            NewAuditEvent {
                correlation_id: None,
                category: AuditCategory::Business,
                module: AuditModule::Sales,
                action: "payroll.return_adjustment".into(),
                outcome: AuditOutcome::Success,
                actor: session::current_actor(),
                entity_type: Some("payroll_return_adjustment".into()),
                entity_id: Some(id.to_string()),
                summary: format!("Ajuste de nómina por anular la devolución #{return_id}, ya liquidada: {delta} pendiente de {worker}"),
                changes: None,
                metadata: Some(json!({
                    "worker_id": worker, "return_id": return_id, "sale_id": sale_id,
                    "source_settlement_id": settlement_id, "return_value": value, "delta": delta,
                })),
                error_message: None,
            },
        )
        .await?;
    }
    Ok(total)
}

/// Registra lo que hay que descontarle al vendedor por una venta RECIÉN ANULADA cuya comisión ya se le
/// pagó: el total con el que se liquidó (el de hoy sin los ajustes que seguían pendientes, que al anular
/// dejan de contar). Llamar dentro de la transacción de la anulación.
pub async fn register_voided_sale(tx: &mut Transaction<'_, Postgres>, sale_id: i32) -> Result<(), sqlx::Error> {
    let paid: Option<(i64, String, i64, NaiveDate)> = sqlx::query_as(
        "SELECT st.id, st.worker_id,
                (s.total
                  - COALESCE((SELECT SUM(a.delta) FROM payroll_edit_adjustments a
                               WHERE a.sale_id = s.id AND a.worker_id = st.worker_id AND a.settlement_id IS NULL), 0)
                  - COALESCE((SELECT SUM(a.delta) FROM payroll_return_adjustments a
                               WHERE a.sale_id = s.id AND a.worker_id = st.worker_id AND a.settlement_id IS NULL), 0)
                )::BIGINT,
                (NOW() AT TIME ZONE cfg.timezone)::DATE
           FROM sales s
           CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
           JOIN payroll_settlements st
             ON (s.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN st.period_start AND st.period_end
            AND st.receives_commission
          WHERE s.id = $1
            AND EXISTS (SELECT 1 FROM imported_workday_sales i
                          JOIN workday_sales_imports x
                            ON x.device_id = i.device_id AND x.export_id = i.source_export_id
                         WHERE i.sale_id = s.id AND x.worker_id = st.worker_id AND i.imported_at <= st.closed_at)
          ORDER BY st.id LIMIT 1",
    )
    .bind(sale_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((settlement_id, worker, value, today)) = paid.filter(|row| row.2 > 0) else {
        return Ok(());
    };
    let id: Option<i64> = sqlx::query_scalar(
        "INSERT INTO payroll_void_adjustments (worker_id, sale_id, source_settlement_id, delta, applied_on)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (sale_id, worker_id) DO NOTHING RETURNING id",
    )
    .bind(&worker)
    .bind(sale_id)
    .bind(settlement_id)
    .bind(-value)
    .bind(today)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(id) = id else { return Ok(()) };
    audit_repository::insert_event(
        tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "payroll.void_adjustment".into(),
            outcome: AuditOutcome::Success,
            actor: session::current_actor(),
            entity_type: Some("payroll_void_adjustment".into()),
            entity_id: Some(id.to_string()),
            summary: format!("Ajuste de nómina por anular la venta #{sale_id}, ya liquidada: -{value} pendiente de {worker}"),
            changes: None,
            metadata: Some(json!({
                "worker_id": worker, "sale_id": sale_id, "source_settlement_id": settlement_id, "delta": -value,
            })),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct EditRow {
    edit_id: String,
    revision: i32,
    sale_id: Option<i32>,
    status: String,
    period_closed: bool,
    folded: bool,
    base_delta: i64,
}

#[derive(sqlx::FromRow)]
struct Pending {
    id: i64,
    delta: i64,
    history: Value,
}

/// Registra el ajuste de una edición YA GUARDADA en `mobile_sale_edits` (`edit_row_id`).
/// Solo hace algo si está `applied`, no es plegada y su período del vendedor estaba liquidado.
/// Idempotente: devuelve `false` si no corresponde o si esa edición ya estaba incluida.
pub async fn register_applied_edit(
    tx: &mut Transaction<'_, Postgres>,
    edit_row_id: i64,
) -> Result<bool, sqlx::Error> {
    let Some(edit): Option<EditRow> = sqlx::query_as(
        "SELECT edit_id, revision, sale_id, status, period_closed, folded, base_delta
           FROM mobile_sale_edits WHERE id = $1",
    )
    .bind(edit_row_id)
    .fetch_optional(&mut **tx)
    .await?
    else {
        return Ok(false);
    };
    let Some(sale_id) = edit.sale_id else {
        return Ok(false);
    };
    if edit.status != "applied" || !edit.period_closed || edit.folded {
        return Ok(false);
    }
    // Una venta que entró después de cerrar su período no pagó comisión: no hay nada que ajustar.
    let never_paid: bool = sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM sales s
               JOIN imported_workday_sales i ON i.sale_id = s.id
               JOIN workday_sales_imports x
                 ON x.device_id = i.device_id AND x.export_id = i.source_export_id
               JOIN payroll_settlements p
                 ON p.worker_id = x.worker_id
                AND (s.created_at AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1))::date
                    BETWEEN p.period_start AND p.period_end
              WHERE s.id = $1 AND i.imported_at > p.closed_at)",
    )
    .bind(sale_id)
    .fetch_one(&mut **tx)
    .await?;
    if never_paid {
        return Ok(false);
    }
    // Mismo vendedor que usa la nómina para atribuir la venta.
    let worker: Option<String> = sqlx::query_scalar(
        "SELECT x.worker_id FROM imported_workday_sales i
           JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
          WHERE i.sale_id = $1 ORDER BY x.id LIMIT 1",
    )
    .bind(sale_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(worker) = worker else {
        return Ok(false);
    };
    let today: NaiveDate =
        sqlx::query_scalar("SELECT (NOW() AT TIME ZONE timezone)::DATE FROM app_settings WHERE id = 1")
            .fetch_one(&mut **tx)
            .await?;
    let entry = json!({
        "edit_row_id": edit_row_id, "edit_id": edit.edit_id, "revision": edit.revision,
        "base_delta": edit.base_delta, "on": today,
    });
    let pending: Option<Pending> = sqlx::query_as(
        "SELECT id, delta, history FROM payroll_edit_adjustments
          WHERE sale_id = $1 AND settlement_id IS NULL FOR UPDATE",
    )
    .bind(sale_id)
    .fetch_optional(&mut **tx)
    .await?;
    let (id, delta, replaced) = match pending {
        Some(row) => {
            let already = row
                .history
                .as_array()
                .is_some_and(|h| h.iter().any(|e| e["edit_row_id"].as_i64() == Some(edit_row_id)));
            if already {
                return Ok(false);
            }
            let delta = row.delta + edit.base_delta;
            let mut history = row.history.as_array().cloned().unwrap_or_default();
            history.push(entry);
            sqlx::query(
                "UPDATE payroll_edit_adjustments
                    SET edit_row_id = $2, edit_id = $3, revision = $4, delta = $5, history = $6,
                        applied_on = $7, updated_at = NOW()
                  WHERE id = $1",
            )
            .bind(row.id)
            .bind(edit_row_id)
            .bind(&edit.edit_id)
            .bind(edit.revision)
            .bind(delta)
            .bind(Value::Array(history))
            .bind(today)
            .execute(&mut **tx)
            .await?;
            (row.id, delta, true)
        }
        None => {
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO payroll_edit_adjustments
                     (worker_id, sale_id, edit_row_id, edit_id, revision, delta, history, applied_on)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
            )
            .bind(&worker)
            .bind(sale_id)
            .bind(edit_row_id)
            .bind(&edit.edit_id)
            .bind(edit.revision)
            .bind(edit.base_delta)
            .bind(json!([entry]))
            .bind(today)
            .fetch_one(&mut **tx)
            .await?;
            (id, edit.base_delta, false)
        }
    };
    audit_repository::insert_event(
        tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "payroll.edit_adjustment".into(),
            outcome: AuditOutcome::Success,
            actor: session::current_actor(),
            entity_type: Some("payroll_edit_adjustment".into()),
            entity_id: Some(id.to_string()),
            summary: format!(
                "Ajuste de nómina por la edición {} de la venta {sale_id}: {delta} pendiente de {worker}{}",
                edit.edit_id,
                if replaced { " (reemplaza el ajuste pendiente de esa venta)" } else { "" }
            ),
            changes: None,
            metadata: Some(json!({
                "worker_id": worker, "sale_id": sale_id, "edit_id": edit.edit_id,
                "revision": edit.revision, "edit_base_delta": edit.base_delta,
                "pending_delta": delta, "replaced": replaced,
            })),
            error_message: None,
        },
    )
    .await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::effective_deduction;

    #[test]
    fn solo_se_repone_lo_que_de_verdad_se_desconto() {
        // Vendió 100, devolvió 30: la base bajó los 30.
        assert_eq!(effective_deduction(70, 0, 30), 30);
        // Vendió 100, devolvió 130 (base 0): anularla deja la base en 100, no en 130.
        assert_eq!(effective_deduction(-30, 0, 130), 100);
        // Vendió 100, devolvió 80 y 80 (base 0). Anular las dos repone 100 en total, en cualquier orden.
        assert_eq!((effective_deduction(-60, 0, 80), effective_deduction(-60, 80, 80)), (20, 80));
        // Anular la que quedó por debajo del piso no repone nada.
        assert_eq!(effective_deduction(-60, 0, 50), 0);
    }
}
