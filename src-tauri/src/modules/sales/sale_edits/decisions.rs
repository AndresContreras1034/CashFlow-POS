//! `saleEditDecisions` de la agenda de un trabajador: qué pasó con cada edición que envió.

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use sqlx::PgPool;

use crate::errors::app_error::AppError;
use crate::modules::agenda::plan::SaleEditDecision;

/// (id de la edición, número local de la venta, revisión, estado, motivo, cuándo).
type DecisionRow = (String, i64, i32, String, Option<String>, DateTime<Utc>);

/// Días y cantidad máxima que se publican (el archivo no crece sin límite).
pub const DECISION_DAYS: i64 = 60;
pub const MAX_DECISIONS: i64 = 200;

pub async fn sale_edit_decisions(
    pool: &PgPool,
    worker_id: &str,
    now: DateTime<Utc>,
) -> Result<Vec<SaleEditDecision>, AppError> {
    let since = now - Duration::days(DECISION_DAYS);
    let rows: Vec<DecisionRow> = sqlx::query_as(
        "SELECT edit_id, source_local_id, revision, status, status_note,
                COALESCE(decided_at, received_at) AS at
           FROM mobile_sale_edits
          WHERE worker_id = $1 AND NOT folded AND COALESCE(decided_at, received_at) >= $2
          ORDER BY COALESCE(decided_at, received_at) DESC, id DESC
          LIMIT $3",
    )
    .bind(worker_id)
    .bind(since)
    .bind(MAX_DECISIONS)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(edit_id, sale_local_id, revision, status, note, at)| SaleEditDecision {
            edit_id,
            sale_local_id,
            revision,
            status,
            note,
            at: at.to_rfc3339_opts(SecondsFormat::Secs, true),
        })
        .collect())
}
