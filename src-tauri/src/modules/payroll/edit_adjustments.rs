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

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, Postgres, Transaction};

use crate::modules::audit::{
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository, dto::NewAuditEvent,
};
use crate::modules::auth::session;

/// Un ajuste (pendiente o ya liquidado) tal como se muestra en la liquidación y en el CSV/PDF.
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct EditAdjustmentItem {
    pub id: i64,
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

const ITEM_SELECT: &str = "SELECT a.id, a.sale_id,
        (SELECT i.source_invoice FROM imported_workday_sales i WHERE i.sale_id = a.sale_id LIMIT 1) AS invoice,
        a.edit_id, a.revision, a.delta, a.applied_on,
        (s.status = 'completed') AS counted
   FROM payroll_edit_adjustments a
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
          ORDER BY a.applied_on, a.id"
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
        "{ITEM_SELECT} WHERE a.settlement_id = $1 ORDER BY a.applied_on, a.id"
    ))
    .bind(settlement_id)
    .fetch_all(&mut *conn)
    .await
}

/// Bloquea los ajustes pendientes (el cierre y el registro no se pisan).
pub async fn lock_pending(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT id FROM payroll_edit_adjustments WHERE settlement_id IS NULL FOR UPDATE")
        .fetch_all(&mut *conn)
        .await?;
    Ok(())
}

/// Ata los ajustes (que contaron) a la liquidación recién creada.
pub async fn settle(conn: &mut PgConnection, ids: &[i64], settlement_id: i64) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    sqlx::query("UPDATE payroll_edit_adjustments SET settlement_id = $2 WHERE id = ANY($1) AND settlement_id IS NULL")
        .bind(ids)
        .bind(settlement_id)
        .execute(&mut *conn)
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
        &mut **tx,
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
