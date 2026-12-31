//! «Resultados por resolver» (H-05): los resultados de entrega que el PC rechaza al recibir la
//! jornada del celular dejan rastro en `delivery_result_rejections` (antes solo un `tracing::warn`
//! y el entregador los veía como enviados). El administrador los lista y los da por resueltos; el
//! celular se entera por la agenda (`deliveryResultStates`, aditivo).

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{Acquire, PgPool, Postgres, Transaction};
use uuid::Uuid;

use super::plan::DeliveryResultState;
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};

/// Un resultado rechazado, con lo que se pudo leer del original.
#[derive(Debug, Clone, PartialEq)]
pub struct RejectedResult {
    /// El `id` del resultado, o `#posición` / `#campo`.
    pub key: String,
    pub reason: String,
    pub raw: Option<Value>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct DeliveryResultRejection {
    pub id: i64,
    pub worker_id: String,
    pub worker_name: Option<String>,
    pub export_id: String,
    pub result_key: String,
    pub sale_id: Option<i32>,
    pub status: Option<String>,
    pub reason: String,
    pub result_at: Option<DateTime<Utc>>,
    pub received_at: DateTime<Utc>,
    pub resolved_at: Option<DateTime<Utc>>,
    pub resolution_note: Option<String>,
}

const COLUMNS: &str = "id, worker_id, worker_name, export_id, result_key, sale_id, status, reason, result_at,
                       received_at, resolved_at, resolution_note";

/// Qué se alcanza a leer de un resultado que no se pudo guardar (puede venir roto).
type Peeked = (Option<Uuid>, Option<i32>, Option<&'static str>, Option<DateTime<Utc>>);

fn peek(raw: Option<&Value>) -> Peeked {
    let Some(obj) = raw.and_then(Value::as_object) else { return (None, None, None, None) };
    let id = obj.get("id").and_then(Value::as_str).and_then(|s| Uuid::parse_str(s.trim()).ok());
    let sale_id = match obj.get("saleId").or_else(|| obj.get("sale_id")) {
        Some(Value::String(s)) => s.trim().parse::<i32>().ok(),
        Some(Value::Number(n)) => n.as_i64().and_then(|n| i32::try_from(n).ok()),
        _ => None,
    }
    .filter(|id| *id > 0);
    let status = match obj.get("status").and_then(Value::as_str) {
        Some("delivered") => Some("delivered"),
        Some("not_delivered") => Some("not_delivered"),
        _ => None,
    };
    let at = obj
        .get("at")
        .and_then(Value::as_str)
        .and_then(|s| DateTime::parse_from_rfc3339(s.trim()).ok())
        .map(|d| d.with_timezone(&Utc));
    (id, sale_id, status, at)
}

/// Guarda los rechazos. Es una parte opcional de la jornada: va en su propio savepoint y, si algo
/// falla, solo se pierde el rastro (se avisa en el registro) y la jornada sigue.
pub async fn record(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    worker_id: &str,
    worker_name: &str,
    rejected: &[RejectedResult],
) {
    if rejected.is_empty() {
        return;
    }
    let Ok(mut sp) = tx.begin().await else { return };
    for item in rejected {
        let (result_id, sale_id, status, at) = peek(item.raw.as_ref());
        // La plata que el repartidor ya cobró tiene que verse aunque el resultado no entre.
        let collected = item.raw.as_ref().and_then(|raw| raw["collected"].as_i64()).unwrap_or(0);
        let reason = if collected > 0 {
            format!("{} · cobrado ${}", item.reason, collected / 100)
        } else {
            item.reason.clone()
        };
        let stored = sqlx::query(
            "INSERT INTO delivery_result_rejections
                 (device_id, export_id, worker_id, worker_name, result_key, result_id, sale_id, status, reason, result_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT DO NOTHING",
        )
        .bind(device_id)
        .bind(export_id)
        .bind(worker_id)
        .bind(worker_name)
        .bind(&item.key)
        .bind(result_id)
        .bind(sale_id)
        .bind(status)
        .bind(&reason)
        .bind(at)
        .execute(&mut *sp)
        .await;
        if let Err(error) = stored {
            tracing::warn!(%error, "No se pudo guardar el rechazo de un resultado de entrega");
            let _ = sp.rollback().await;
            return;
        }
    }
    let _ = sp.commit().await;
}

/// Un resultado que antes se rechazó y ahora sí se guardó (la venta apareció, se corrigió algo):
/// su rechazo deja de estar pendiente.
pub async fn mark_stored_later(tx: &mut sqlx::PgConnection, device_id: &str, result_id: Uuid) {
    let _ = sqlx::query(
        "UPDATE delivery_result_rejections
            SET resolved_at = NOW(), resolved_by = 'sistema', resolution_note = 'El resultado se guardó después'
          WHERE device_id = $1 AND result_id = $2 AND resolved_at IS NULL",
    )
    .bind(device_id)
    .bind(result_id)
    .execute(tx)
    .await;
}

pub async fn list(pool: &PgPool, include_resolved: bool) -> Result<Vec<DeliveryResultRejection>, AppError> {
    let rows = sqlx::query_as::<_, DeliveryResultRejection>(&format!(
        "SELECT {COLUMNS} FROM delivery_result_rejections
          WHERE ($1 OR resolved_at IS NULL)
          ORDER BY received_at DESC, id DESC LIMIT 500"
    ))
    .bind(include_resolved)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn open_count(pool: &PgPool) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM delivery_result_rejections WHERE resolved_at IS NULL")
        .fetch_one(pool)
        .await?)
}

/// El administrador da por resuelto un resultado rechazado, con una nota obligatoria. Queda en la
/// auditoría y el celular lo verá como `resolved` en su próxima agenda.
pub async fn resolve(pool: &PgPool, id: i64, note: &str) -> Result<DeliveryResultRejection, AppError> {
    let note = note.trim();
    if note.is_empty() || note.chars().count() > 200 {
        return Err(AppError::validation("Escribe qué se hizo (hasta 200 caracteres)"));
    }
    let actor = crate::modules::auth::session::current_actor().unwrap_or_else(|| "sistema".to_string());
    let mut tx = pool.begin().await?;
    let updated = sqlx::query_as::<_, DeliveryResultRejection>(&format!(
        "UPDATE delivery_result_rejections
            SET resolved_at = NOW(), resolved_by = $2, resolution_note = $3
          WHERE id = $1 AND resolved_at IS NULL
          RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(&actor)
    .bind(note)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::validation("Ese resultado ya no está pendiente"))?;
    audit_repository::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "resolve_delivery_result_rejection".to_string(),
            outcome: AuditOutcome::Success,
            actor: Some(actor),
            entity_type: Some("delivery_result_rejection".to_string()),
            entity_id: Some(id.to_string()),
            summary: format!("Resultado de entrega rechazado dado por resuelto: {note}"),
            changes: None,
            metadata: Some(json!({
                "worker_id": updated.worker_id,
                "export_id": updated.export_id,
                "result_key": updated.result_key,
                "reason": updated.reason,
            })),
            error_message: None,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(updated)
}

/// Días y tope de lo que se publica al celular (igual que `returnValidations`).
const STATE_DAYS: i64 = 60;
const MAX_STATES: i64 = 200;

/// Estado de los resultados de este trabajador que el PC no pudo guardar: `rejected` mientras
/// siguen pendientes y `resolved` cuando el administrador los dio por resueltos. Solo los que traían
/// un id válido (sin él el celular no los puede reconocer).
pub async fn states_for_worker(
    pool: &PgPool,
    worker_id: &str,
    now: DateTime<Utc>,
) -> Result<Vec<DeliveryResultState>, AppError> {
    let since = now - Duration::days(STATE_DAYS);
    type StateRow = (String, Option<i32>, String, Option<DateTime<Utc>>, Option<String>, DateTime<Utc>);
    let rows: Vec<StateRow> =
        sqlx::query_as(
            "SELECT result_id::text, sale_id, reason, resolved_at, resolution_note, received_at
               FROM delivery_result_rejections
              WHERE worker_id = $1 AND result_id IS NOT NULL AND received_at >= $2
              ORDER BY COALESCE(resolved_at, received_at) DESC, id DESC LIMIT $3",
        )
        .bind(worker_id)
        .bind(since)
        .bind(MAX_STATES)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|(result_id, sale_id, reason, resolved_at, resolution, received)| {
            let resolved = resolved_at.is_some();
            let resolution = resolution.unwrap_or_default();
            DeliveryResultState {
                result_id,
                sale_id: sale_id.map(i64::from),
                status: if resolved { "resolved" } else { "rejected" }.to_string(),
                note: Some(if resolved && !resolution.is_empty() { resolution } else { reason }),
                at: resolved_at.unwrap_or(received).to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peek_lee_lo_que_puede_de_un_resultado_roto() {
        let raw = json!({"id": "11111111-1111-4111-8111-111111111111", "saleId": "41", "status": "delivered", "at": "2026-12-22T10:30:00-05:00"});
        let (id, sale, status, at) = peek(Some(&raw));
        assert!(id.is_some() && at.is_some());
        assert_eq!((sale, status), (Some(41), Some("delivered")));
        // Sin nada utilizable no falla.
        assert_eq!(peek(Some(&json!("texto suelto"))), (None, None, None, None));
        assert_eq!(peek(None), (None, None, None, None));
        let (id, sale, status, _) = peek(Some(&json!({"id": "no-uuid", "saleId": -3, "status": "quizás"})));
        assert_eq!((id, sale, status), (None, None, None));
    }
}
