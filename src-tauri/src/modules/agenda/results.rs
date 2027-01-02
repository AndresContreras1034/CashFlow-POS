//! Resultados de entrega que vuelven del celular dentro de la jornada
//! (`deliveryResults`). Solo se registran: no cambian importes ni stock.
//! Un resultado inválido se descarta sin frenar la jornada; reenviar el mismo
//! id no duplica.

use std::collections::HashMap;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Acquire, Postgres, Transaction};

use super::plan::{extract_results, validate_result, PartialLine, MAX_RESULTS_PER_WORKDAY};
use super::rejections::{self, RejectedResult};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResultsOutcome {
    pub received: usize,
    pub stored: usize,
    pub duplicates: usize,
    /// `(id o #posición, motivo)`. Cada rechazo queda guardado en `delivery_result_rejections` (H-05).
    pub rejected: Vec<(String, String)>,
}

impl ResultsOutcome {
    /// Sin nada recibido el reporte de la jornada no lleva este campo (queda igual que antes).
    pub fn is_empty(&self) -> bool {
        self.received == 0 && self.rejected.is_empty()
    }
}

/// Clave de un resultado: su `id`, o `#posición` si no trae uno utilizable.
fn result_key(raw: &Value, index: usize) -> String {
    raw.get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty() && id.chars().count() <= 100)
        .map_or_else(|| format!("#{index}"), |id| id.trim().to_string())
}

/// Punto de entrada desde la importación de la jornada. Nunca falla: si la base
/// rechaza algo inesperado, se deshace solo esta parte (savepoint) y la jornada sigue.
/// Lo que no se pudo guardar deja rastro en `delivery_result_rejections` (H-05).
pub async fn import_from_payload(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    worker_id: &str,
    worker_name: &str,
    payload: &Value,
) -> ResultsOutcome {
    let outcome = import_inner(tx, device_id, export_id, worker_id, worker_name, payload).await;
    if !outcome.rejected.is_empty() {
        let raws: HashMap<String, Value> = extract_results(payload)
            .ok()
            .flatten()
            .map(|list| list.iter().enumerate().map(|(index, raw)| (result_key(raw, index), raw.clone())).collect())
            .unwrap_or_default();
        let rejected: Vec<RejectedResult> = outcome
            .rejected
            .iter()
            .map(|(key, reason)| RejectedResult { key: key.clone(), reason: reason.clone(), raw: raws.get(key).cloned() })
            .collect();
        rejections::record(tx, device_id, export_id, worker_id, worker_name, &rejected).await;
    }
    outcome
}

async fn import_inner(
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
        let key = result_key(raw, index);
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
        // Entrega parcial: se compara con lo pedido AHORA y se guarda una copia (editar la venta
        // después no cambia el registro). Solo se registra: ninguna otra tabla cambia.
        let partial_items = match &valid.partial {
            None => None,
            Some(lines) => match partial_record(&mut sp, valid.sale_id, valid.at, lines).await {
                Ok(record) => Some(record),
                Err(reason) => {
                    outcome.rejected.push((key, reason));
                    continue;
                }
            },
        };
        let stored = sqlx::query(
            "INSERT INTO delivery_results
                 (id, device_id, export_id, worker_id, worker_name, sale_id, status, reason, note, at, collected,
                  partial, partial_items)
             SELECT $1, $2, $3, $4, $5, s.id, $7, $8, $9, $10, $11, $12, $13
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
        .bind(partial_items.is_some())
        .bind(partial_items)
        .execute(&mut *sp)
        .await;
        match stored {
            Ok(done) if done.rows_affected() == 1 => {
                outcome.stored += 1;
                // Si antes se había rechazado (p. ej. la venta aún no estaba), ya no está pendiente.
                rejections::mark_stored_later(&mut sp, device_id, valid.id).await;
            }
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
    // Lo no entregado pasa al mismo día de la semana siguiente (si no, desaparecía del celular). Se mira al final:
    // una «entregada» posterior de la misma venta manda. Repetir el archivo no la mueve dos veces.
    let moved = sqlx::query(
        "UPDATE sales s SET delivery_date = s.delivery_date + 7 * ((r.day - s.delivery_date) / 7 + 1)
           FROM (SELECT sale_id, MAX(at) AS at, (MAX(at) AT TIME ZONE 'America/Bogota')::DATE AS day
                   FROM delivery_results WHERE device_id = $1 AND export_id = $2 AND status = 'not_delivered'
                  GROUP BY sale_id) r
          WHERE s.id = r.sale_id AND s.delivery_date <= r.day
            AND NOT EXISTS (SELECT 1 FROM delivery_results d
                             WHERE d.sale_id = s.id AND d.status = 'delivered' AND d.at >= r.at)",
    )
    .bind(device_id)
    .bind(export_id)
    .execute(&mut *sp)
    .await;
    if let Err(error) = moved {
        tracing::warn!(%error, "entrega no hecha sin reprogramar");
    }
    // Si el repartidor corrigió a «entregada» en otra jornada, la venta vuelve al día en que se entregó.
    let back = sqlx::query(
        "UPDATE sales s SET delivery_date = d.day
           FROM (SELECT sale_id, MAX(at) AS at, (MAX(at) AT TIME ZONE 'America/Bogota')::DATE AS day FROM delivery_results
                  WHERE device_id = $1 AND export_id = $2 AND status = 'delivered' GROUP BY sale_id) d
          WHERE s.id = d.sale_id AND s.delivery_date > d.day
            -- Manda la última marca: «entregada» y luego «no entregada» sigue para la otra semana.
            AND NOT EXISTS (SELECT 1 FROM delivery_results l WHERE l.sale_id = s.id AND l.status = 'not_delivered'
                              AND l.at > d.at)
            AND EXISTS (SELECT 1 FROM delivery_results n WHERE n.sale_id = s.id AND n.status = 'not_delivered'
                          AND (n.at AT TIME ZONE 'America/Bogota')::DATE = d.day)",
    )
    .bind(device_id)
    .bind(export_id)
    .execute(&mut *sp)
    .await;
    if let Err(error) = back {
        tracing::warn!(%error, "entrega corregida sin mover");
    }
    if sp.commit().await.is_err() {
        outcome.stored = 0;
        outcome.rejected.push(("#campo".into(), "No se pudo guardar los resultados de entrega".into()));
    }
    outcome
}

/// Lo pedido por renglón de una venta (id, nombre, milésimas).
async fn ordered_lines(conn: &mut sqlx::PgConnection, sale_id: i32) -> Result<Vec<(i32, String, i64)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT si.id, p.name, COALESCE(si.quantity_milli, si.quantity::BIGINT * 1000)
           FROM sale_items si
           JOIN product_variants v ON v.id = si.variant_id
           JOIN products p ON p.id = v.product_id
          WHERE si.sale_id = $1 ORDER BY si.id",
    )
    .bind(sale_id)
    .fetch_all(conn)
    .await
}

/// Valida una entrega parcial contra el pedido y arma `partial_items`
/// (`[{lineId, name, ordered_milli, delivered_milli}]`, una por renglón de la venta).
async fn partial_record(
    conn: &mut sqlx::PgConnection,
    sale_id: i32,
    at: chrono::DateTime<Utc>,
    lines: &[PartialLine],
) -> Result<serde_json::Value, String> {
    let read_failed = |_| "No se pudo leer el pedido".to_string();
    // Lo entregado en una parcial de una visita anterior (antes de reprogramar). Corregir la misma visita no suma.
    let previous: Vec<(i32, i64)> = sqlx::query_as(
        "SELECT (e->>'lineId')::INT, (e->>'delivered_milli')::BIGINT
           FROM (SELECT r.partial_items FROM delivery_results r JOIN sales s ON s.id = r.sale_id
                  WHERE r.sale_id = $1 AND r.partial
                    AND (r.at AT TIME ZONE 'America/Bogota')::DATE < s.delivery_date
                    AND (r.at AT TIME ZONE 'America/Bogota')::DATE < ($2::TIMESTAMPTZ AT TIME ZONE 'America/Bogota')::DATE
                  ORDER BY r.at DESC, r.received_at DESC LIMIT 1) p,
                jsonb_array_elements(p.partial_items) e",
    )
    .bind(sale_id)
    .bind(at)
    .fetch_all(&mut *conn)
    .await
    .map_err(read_failed)?;
    let ordered = ordered_lines(conn, sale_id).await.map_err(read_failed)?;
    check_partial_after(&ordered, &previous, lines)
}

/// Parte pura de [`partial_record`] (se prueba sin base).
pub fn check_partial(ordered: &[(i32, String, i64)], lines: &[PartialLine]) -> Result<serde_json::Value, String> {
    check_partial_after(ordered, &[], lines)
}

/// Igual, cuando ya hubo una entrega parcial: el celular habla de lo que faltaba y se guarda lo acumulado.
fn check_partial_after(
    ordered: &[(i32, String, i64)],
    previous: &[(i32, i64)],
    lines: &[PartialLine],
) -> Result<serde_json::Value, String> {
    for line in lines {
        if !ordered.iter().any(|(id, _, _)| *id == line.line_id) {
            return Err(format!("El pedido cambió: el renglón {} no existe", line.line_id));
        }
    }
    let mut record = Vec::with_capacity(ordered.len());
    let mut short = false;
    for (id, name, ordered_milli) in ordered {
        // Un renglón que el celular no menciona se da por entregado completo.
        let before = previous.iter().find(|p| p.0 == *id).map_or(0, |p| p.1.min(*ordered_milli));
        let now_delivered = lines.iter().find(|l| l.line_id == *id).map_or(*ordered_milli - before, |l| l.delivered_milli);
        let delivered = before.saturating_add(now_delivered);
        if delivered > *ordered_milli {
            return Err("No se puede entregar más de lo pedido".to_string());
        }
        short |= delivered < *ordered_milli;
        record.push(serde_json::json!({ "lineId": id.to_string(), "name": name, "ordered_milli": ordered_milli, "delivered_milli": delivered }));
    }
    if !short {
        return Err("Parcial sin faltantes: usa «entregado» completo".to_string());
    }
    Ok(serde_json::Value::Array(record))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ordered() -> Vec<(i32, String, i64)> {
        vec![(1, "Arroz".into(), 3000), (2, "Aceite".into(), 2500)]
    }

    #[test]
    fn una_segunda_parcial_acumula_lo_ya_entregado() {
        let record = check_partial_after(&ordered(), &[(1, 1000), (2, 2500)], &[PartialLine { line_id: 1, delivered_milli: 1000 }]).unwrap();
        assert_eq!(record[0]["delivered_milli"], 2000, "1 de antes y 1 de ahora, de 3");
        assert_eq!(record[1]["delivered_milli"], 2500, "lo que ya estaba completo no se infla");
        assert!(check_partial_after(&ordered(), &[(1, 1000)], &[PartialLine { line_id: 1, delivered_milli: 2500 }]).is_err());
    }

    #[test]
    fn el_parcial_se_compara_con_lo_pedido() {
        let ok = check_partial(&ordered(), &[PartialLine { line_id: 1, delivered_milli: 2000 }]).unwrap();
        assert_eq!(ok[0]["delivered_milli"], 2000);
        assert_eq!(ok[1]["delivered_milli"], 2500, "lo no mencionado se da por entregado");
        assert!(check_partial(&ordered(), &[PartialLine { line_id: 1, delivered_milli: 3001 }]).unwrap_err().contains("más de lo pedido"));
        assert!(check_partial(&ordered(), &[PartialLine { line_id: 9, delivered_milli: 0 }]).unwrap_err().contains("no existe"));
        let full = [PartialLine { line_id: 1, delivered_milli: 3000 }, PartialLine { line_id: 2, delivered_milli: 2500 }];
        assert!(check_partial(&ordered(), &full).unwrap_err().contains("sin faltantes"));
    }
}
