//! Vinculación de un informe de devolución con la venta que el vendedor declaró (P2).
//!
//! El celular manda `saleLocalId` (el número local de la venta). El PC lo busca en
//! `imported_workday_sales(device_id, source_local_id)`:
//!
//! * no está (aún) → `pending` (se reintenta en cada importación y al abrir la bandeja;
//!   pasados [`PENDING_DAYS`] días queda `none`, «venta no encontrada»);
//! * está y es coherente (cliente, hora y total que declaró el celular, venta no anulada) → `linked`;
//! * está pero no cuadra → `mismatch` (no suma a lo ya devuelto; el administrador la vincula a
//!   mano o la deja «sin venta»).

use chrono::{DateTime, Utc};
use sqlx::PgConnection;

use crate::errors::app_error::AppError;

/// Días que un informe espera a su venta antes de pasar a «venta no encontrada». Cuentan desde que el
/// PC lo RECIBIÓ: con la fecha del celular, uno que pasó un mes sin sincronizar llegaba ya vencido.
pub const PENDING_DAYS: i64 = 30;
/// Diferencia máxima aceptada entre la hora declarada y la de la venta (segundos).
const CREATED_AT_TOLERANCE_SECS: i64 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Link {
    Pending,
    Linked(i32),
    /// Se halló una venta con ese número pero no cuadra (guarda cuál, solo informativo).
    Mismatch(i32),
}

/// Lo que declaró el celular sobre la venta de origen.
pub struct Claim<'a> {
    pub device_id: &'a str,
    pub store_id: Option<&'a str>,
    pub sale_local_id: i64,
    pub sale_created_at: Option<DateTime<Utc>>,
    pub sale_total: Option<i64>,
}

/// Cliente del PC al que corresponde la tienda del informe (si se puede deducir).
async fn report_customer(
    conn: &mut PgConnection,
    device_id: &str,
    store_id: Option<&str>,
) -> Result<Option<i32>, sqlx::Error> {
    let Some(store) = store_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let found: Option<Option<i32>> = sqlx::query_scalar(
        "SELECT CASE WHEN $2 ~ '^TDA:[0-9]{1,9}$' THEN substr($2, 5)::int
                     ELSE (SELECT w.customer_id FROM workday_customers w
                            WHERE w.device_id = $1 AND w.customer_key = $2 LIMIT 1) END",
    )
    .bind(device_id)
    .bind(store)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(found.flatten())
}

pub async fn resolve(conn: &mut PgConnection, claim: &Claim<'_>) -> Result<Link, sqlx::Error> {
    #[allow(clippy::type_complexity)]
    let rows: Vec<(i32, DateTime<Utc>, i64, Option<i32>, String)> = sqlx::query_as(
        "SELECT i.sale_id, s.created_at, s.total, s.customer_id, s.status::text
           FROM imported_workday_sales i JOIN sales s ON s.id = i.sale_id
          WHERE i.device_id = $1 AND i.source_local_id = $2
          ORDER BY i.imported_at DESC, i.sale_id DESC",
    )
    .bind(claim.device_id)
    .bind(claim.sale_local_id)
    .fetch_all(&mut *conn)
    .await?;
    if rows.is_empty() {
        return Ok(Link::Pending);
    }
    let customer = report_customer(conn, claim.device_id, claim.store_id).await?;
    // Totales declarables por ediciones del celular de esta venta (aplicadas o pendientes).
    let edited_totals: Vec<i64> = sqlx::query_scalar(
        "SELECT (payload->'sale'->>'total')::bigint FROM mobile_sale_edits
          WHERE device_id = $1 AND source_local_id = $2
            AND status IN ('applied', 'en_revision', 'orphan')
            AND payload->'sale'->>'total' ~ '^[0-9]{1,17}$'",
    )
    .bind(claim.device_id)
    .bind(claim.sale_local_id)
    .fetch_all(&mut *conn)
    .await?;
    for (sale_id, created_at, total, sale_customer, status) in &rows {
        let same_customer = match (customer, sale_customer) {
            (Some(a), Some(b)) => a == *b,
            _ => true,
        };
        let same_time = claim.sale_created_at.is_none_or(|declared| {
            (declared - *created_at).num_seconds().abs() <= CREATED_AT_TOLERANCE_SECS
        });
        let same_total = claim
            .sale_total
            .is_none_or(|declared| declared == *total || edited_totals.contains(&declared));
        if status == "completed" && same_customer && same_time && same_total {
            return Ok(Link::Linked(*sale_id));
        }
    }
    Ok(Link::Mismatch(rows[0].0))
}

/// Unidades (en las que declaró el vendedor) vendidas de cada línea del informe en esa venta.
async fn refresh_sold_qty(
    conn: &mut PgConnection,
    report_pk: i64,
    sale_id: Option<i32>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE seller_return_report_items i
            SET sold_qty_milli = CASE
                  WHEN $2::int IS NULL OR i.variant_id IS NULL THEN NULL
                  ELSE (COALESCE((SELECT SUM(si.quantity_milli) FROM sale_items si
                                   WHERE si.sale_id = $2 AND si.variant_id = i.variant_id), 0)
                        / GREATEST(i.units_per, 1))::bigint END
          WHERE i.report_pk = $1",
    )
    .bind(report_pk)
    .bind(sale_id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Guarda el resultado de resolver el enlace (automático: `linked_by` vacío).
pub async fn apply(
    conn: &mut PgConnection,
    report_pk: i64,
    link: Link,
) -> Result<(), sqlx::Error> {
    let (state, sale_id) = match link {
        Link::Pending => return Ok(()),
        Link::Linked(sale) => ("linked", Some(sale)),
        Link::Mismatch(sale) => ("mismatch", Some(sale)),
    };
    sqlx::query(
        "UPDATE seller_return_reports
            SET sale_link = $2, sale_id = $3, linked_by = NULL,
                linked_at = CASE WHEN $2 = 'linked' THEN NOW() ELSE NULL END
          WHERE id = $1",
    )
    .bind(report_pk)
    .bind(state)
    .bind(sale_id)
    .execute(&mut *conn)
    .await?;
    refresh_sold_qty(conn, report_pk, if state == "linked" { sale_id } else { None }).await
}

/// Vinculación manual del administrador (también reemplaza una `mismatch`/`linked` previa
/// mientras el informe siga por validar).
pub async fn set_manual(
    conn: &mut PgConnection,
    report_pk: i64,
    sale_id: i32,
    actor: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE seller_return_reports
            SET sale_link = 'linked', sale_id = $2, linked_by = $3, linked_at = NOW()
          WHERE id = $1",
    )
    .bind(report_pk)
    .bind(sale_id)
    .bind(actor)
    .execute(&mut *conn)
    .await?;
    refresh_sold_qty(conn, report_pk, Some(sale_id)).await
}

/// «Sin venta»: el administrador desvincula el informe.
pub async fn set_none(
    conn: &mut PgConnection,
    report_pk: i64,
    actor: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE seller_return_reports
            SET sale_link = 'none', sale_id = NULL, linked_by = $2, linked_at = NOW()
          WHERE id = $1",
    )
    .bind(report_pk)
    .bind(actor)
    .execute(&mut *conn)
    .await?;
    refresh_sold_qty(conn, report_pk, None).await
}

/// Cuántos informes cambiaron de estado en una pasada.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct LinkSummary {
    pub linked: usize,
    pub mismatch: usize,
    pub expired: usize,
    pub still_pending: usize,
}

type PendingRow = (
    i64,
    String,
    Option<String>,
    i64,
    Option<DateTime<Utc>>,
    Option<i64>,
    DateTime<Utc>,
);

/// Resuelve los informes `pending` (de un dispositivo, o de todos con `None`).
/// Se llama al final de cada importación de jornada y al abrir la bandeja.
pub async fn link_pending(
    conn: &mut PgConnection,
    device_id: Option<&str>,
) -> Result<LinkSummary, sqlx::Error> {
    let rows: Vec<PendingRow> = sqlx::query_as(
        "SELECT id, device_id, store_id, sale_local_id, sale_created_at, sale_total, received_at
           FROM seller_return_reports
          WHERE sale_local_id IS NOT NULL
            AND (sale_link = 'pending'
                 OR (sale_link = 'mismatch' AND linked_by IS NULL AND validation_status = 'por_validar'))
            AND ($1::text IS NULL OR device_id = $1)
          ORDER BY (sale_link = 'pending') DESC, id LIMIT 500",
    )
    .bind(device_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut summary = LinkSummary::default();
    let limit = Utc::now() - chrono::Duration::days(PENDING_DAYS);
    for (id, device, store, local, created, total, received_at) in rows {
        let claim = Claim {
            device_id: &device,
            store_id: store.as_deref(),
            sale_local_id: local,
            sale_created_at: created,
            sale_total: total,
        };
        match resolve(conn, &claim).await? {
            Link::Pending if received_at < limit => {
                sqlx::query("UPDATE seller_return_reports SET sale_link = 'none' WHERE id = $1")
                    .bind(id)
                    .execute(&mut *conn)
                    .await?;
                summary.expired += 1;
            }
            Link::Pending => summary.still_pending += 1,
            other => {
                apply(conn, id, other).await?;
                if matches!(other, Link::Linked(_)) {
                    summary.linked += 1;
                } else {
                    summary.mismatch += 1;
                }
            }
        }
    }
    Ok(summary)
}

/// Informe → (device_id, sale_link) para decidir si se puede cambiar el enlace.
pub async fn ensure_open(conn: &mut PgConnection, report_pk: i64) -> Result<(), AppError> {
    let head: Option<(String, String)> = sqlx::query_as(
        "SELECT status, validation_status FROM seller_return_reports WHERE id = $1 FOR UPDATE",
    )
    .bind(report_pk)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((status, validation)) = head else {
        return Err(AppError::not_found("El informe no existe"));
    };
    if status != "pendiente" || validation != "por_validar" {
        return Err(AppError::conflict(
            "Este informe ya fue validado o atendido: no se puede cambiar su venta",
        ));
    }
    Ok(())
}
