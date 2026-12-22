//! Resultados de entrega que vuelven del celular dentro de la jornada
//! (`deliveryResults`). Solo se registran: no cambian importes ni stock.
//! Un resultado inválido se descarta sin frenar la jornada; reenviar el mismo
//! id no duplica.

use chrono::Utc;
use serde_json::Value;
use sqlx::{Acquire, Postgres, Transaction};

use super::plan::{extract_results, validate_result, MAX_RESULTS_PER_WORKDAY};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ResultsOutcome {
    pub received: usize,
    pub stored: usize,
    pub duplicates: usize,
    /// `(id o #posición, motivo)`.
    pub rejected: Vec<(String, String)>,
}

/// Punto de entrada desde la importación de la jornada. Nunca falla: si la base
/// rechaza algo inesperado, se deshace solo esta parte (savepoint) y la jornada sigue.
pub async fn import_from_payload(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    worker_id: &str,
    worker_name: &str,
    payload: &Value,
) -> ResultsOutcome {
    let list = match extract_results(payload) {
        Ok(None) => return ResultsOutcome::default(),
        Ok(Some(list)) => list,
        Err(reason) => {
            tracing::warn!(%reason, "deliveryResults ignorado");
            return ResultsOutcome { rejected: vec![("#campo".into(), reason)], ..Default::default() };
        }
    };
    let mut outcome = ResultsOutcome { received: list.len(), ..Default::default() };
    let Ok(mut sp) = tx.begin().await else {
        outcome.rejected.push(("#campo".into(), "No se pudo guardar los resultados de entrega".into()));
        return outcome;
    };
    let now = Utc::now();
    for (index, raw) in list.iter().enumerate() {
        let key = raw
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty() && id.chars().count() <= 100)
            .map_or_else(|| format!("#{index}"), |id| id.trim().to_string());
        if index >= MAX_RESULTS_PER_WORKDAY {
            outcome.rejected.push((key, format!("La jornada admite hasta {MAX_RESULTS_PER_WORKDAY} resultados")));
            continue;
        }
        let valid = match validate_result(raw, now) {
            Ok(valid) => valid,
            Err(reason) => {
                outcome.rejected.push((key, reason));
                continue;
            }
        };
        let stored = sqlx::query(
            "INSERT INTO delivery_results
                 (id, device_id, export_id, worker_id, worker_name, sale_id, status, reason, note, at, collected)
             SELECT $1, $2, $3, $4, $5, s.id, $7, $8, $9, $10, $11
             FROM sales s WHERE s.id = $6 AND s.status = 'completed'
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(valid.id)
        .bind(device_id)
        .bind(export_id)
        .bind(worker_id)
        .bind(worker_name)
        .bind(valid.sale_id)
        .bind(valid.status)
        .bind(valid.reason)
        .bind(&valid.note)
        .bind(valid.at)
        .bind(valid.collected)
        .execute(&mut *sp)
        .await;
        match stored {
            Ok(done) if done.rows_affected() == 1 => outcome.stored += 1,
            Ok(_) => {
                // Sin fila: o ya estaba (mismo id) o la venta no existe / está anulada.
                let known: Option<i32> = sqlx::query_scalar("SELECT 1 FROM delivery_results WHERE id = $1")
                    .bind(valid.id)
                    .fetch_optional(&mut *sp)
                    .await
                    .ok()
                    .flatten();
                if known.is_some() {
                    outcome.duplicates += 1;
                } else {
                    outcome.rejected.push((key, "La venta no existe o está anulada".into()));
                }
            }
            Err(error) => {
                tracing::warn!(%error, "No se guardaron los resultados de entrega");
                // El savepoint queda inservible tras el error: se deshace y se abandona el resto.
                let _ = sp.rollback().await;
                outcome.stored = 0;
                outcome.duplicates = 0;
                outcome.rejected.push((key, "No se pudo guardar el resultado".into()));
                return outcome;
            }
        }
    }
    if sp.commit().await.is_err() {
        outcome.stored = 0;
        outcome.rejected.push(("#campo".into(), "No se pudo guardar los resultados de entrega".into()));
    }
    outcome
}
