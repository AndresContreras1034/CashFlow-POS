//! «Ventas por resolver»: las que una jornada ya recibida dejó por fuera.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;

use super::{
    process_workday, SkippedSale, WorkdayImportError, WorkdaySalesImportReport, DISMISSED,
};
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::sales::workday_devices::{find_device, get_policy};

#[derive(Debug, Serialize)]
pub struct PendingSale {
    pub device_id: String,
    pub export_id: String,
    pub source_sale_id: String,
    pub invoice: Option<String>,
    pub worker_name: String,
    pub created_at: Option<String>,
    pub store_name: Option<String>,
    pub total: Option<i64>,
    /// «Producto × cantidad».
    pub items: Vec<String>,
    pub reason: String,
    pub retryable: bool,
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Tienda de la venta: la nueva que trae el archivo o la de su visita.
fn store_name(payload: &Value, sale: &Value) -> Option<String> {
    let key = text(sale, "customer_key")?;
    list(payload, "customers_registered")
        .iter()
        .find(|customer| text(customer, "key").as_deref() == Some(&key))
        .and_then(|customer| text(customer, "name"))
        .or_else(|| {
            list(payload, "visits")
                .iter()
                .find(|visit| text(visit, "customer_key").as_deref() == Some(&key))
                .and_then(|visit| text(visit, "customer_name"))
        })
        .or(Some(key))
}

pub async fn list_pending_sales(pool: &PgPool) -> Result<Vec<PendingSale>, WorkdayImportError> {
    let rows: Vec<(String, String, String, Option<Value>, Value)> = sqlx::query_as(
        "SELECT i.device_id, i.export_id, COALESCE(w.name, i.worker_id), i.payload, i.result
         FROM workday_sales_imports i
         LEFT JOIN field_workers w ON w.id = i.worker_id
         WHERE jsonb_array_length(COALESCE(i.result -> 'rejected', '[]'::JSONB)) > 0
         ORDER BY i.id",
    )
    .fetch_all(pool)
    .await?;
    let mut pending = Vec::new();
    for (device_id, export_id, worker_name, payload, result) in rows {
        let payload = payload.unwrap_or(Value::Null);
        let sales: HashMap<String, &Value> = list(&payload, "sales")
            .iter()
            .filter_map(|sale| Some((text(sale, "id")?, sale)))
            .collect();
        for rejected in list(&result, "rejected") {
            let source_sale_id = text(rejected, "source_sale_id").unwrap_or_default();
            let sale = sales.get(&source_sale_id).copied();
            pending.push(PendingSale {
                device_id: device_id.clone(),
                export_id: export_id.clone(),
                invoice: sale.and_then(|sale| text(sale, "invoice")),
                worker_name: worker_name.clone(),
                created_at: sale.and_then(|sale| text(sale, "created_at")),
                store_name: sale.and_then(|sale| store_name(&payload, sale)),
                total: sale.and_then(|sale| sale.get("total").and_then(Value::as_i64)),
                items: sale.map_or_else(Vec::new, |sale| {
                    list(sale, "items")
                        .iter()
                        .map(|item| {
                            format!(
                                "{} × {}",
                                text(item, "name").unwrap_or_else(|| "Producto".into()),
                                item.get("quantity").and_then(Value::as_i64).unwrap_or(0)
                            )
                        })
                        .collect()
                }),
                reason: text(rejected, "reason").unwrap_or_default(),
                retryable: rejected
                    .get("retryable")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                source_sale_id,
            });
        }
    }
    Ok(pending)
}

/// El origen se aceptó al recibir el archivo, pero desde entonces pudo
/// cambiar: celular revocado o vinculado de nuevo, o firma obligatoria.
async fn check_origin(
    pool: &PgPool,
    device_id: &str,
    signed: bool,
    fingerprint: Option<&str>,
) -> Result<(), WorkdayImportError> {
    let mut conn = pool.acquire().await?;
    let refused = |message: &str| Err(WorkdayImportError::Pending(message.to_string()));
    if !signed {
        return if get_policy(&mut conn).await?.require_signature {
            refused("Este equipo exige jornadas firmadas y esta llegó sin firma: no se puede reintentar")
        } else {
            Ok(())
        };
    }
    match find_device(&mut conn, device_id).await? {
        Some(device) if device.revoked_at.is_some() => refused(
            "El celular de esta jornada está revocado: vuelve a vincularlo antes de reintentar",
        ),
        Some(device) if Some(device.fingerprint.as_str()) == fingerprint => Ok(()),
        _ => refused(
            "La jornada se firmó con una clave que ya no está vinculada: no se puede reintentar",
        ),
    }
}

/// Vuelve a probar con el archivo guardado, cuya firma ya se comprobó al
/// recibirlo, si el celular sigue siendo de confianza.
pub async fn retry_import(
    pool: &PgPool,
    device_id: &str,
    export_id: &str,
) -> Result<WorkdaySalesImportReport, WorkdayImportError> {
    retry_import_with(
        pool,
        device_id,
        export_id,
        crate::modules::agenda::capabilities::fractional_sales_enabled(),
    )
    .await
}

/// Como `retry_import`, con la capacidad `fractionalSales` dada (las pruebas la encienden).
#[doc(hidden)]
pub async fn retry_import_with(
    pool: &PgPool,
    device_id: &str,
    export_id: &str,
    fractional_enabled: bool,
) -> Result<WorkdaySalesImportReport, WorkdayImportError> {
    let row: Option<(Option<Value>, String, String, Option<String>)> = sqlx::query_as(
        "SELECT payload, payload_sha256, signature_status, device_fingerprint
         FROM workday_sales_imports WHERE device_id = $1 AND export_id = $2",
    )
    .bind(device_id)
    .bind(export_id)
    .fetch_optional(pool)
    .await?;
    let Some((payload, sha256, signature_status, fingerprint)) = row else {
        return Err(WorkdayImportError::Pending(
            "La jornada no existe".to_string(),
        ));
    };
    let Some(payload) = payload else {
        return Err(WorkdayImportError::Pending(
            "Esta jornada se recibió antes de guardar su contenido: vuelve a cargar el archivo"
                .to_string(),
        ));
    };
    let signed = signature_status == "signed";
    check_origin(pool, device_id, signed, fingerprint.as_deref()).await?;
    let result = process_workday(pool, payload, signed, fingerprint, Some(sha256), fractional_enabled).await;
    if let Ok(report) = result.as_ref() {
        if !report.imported.is_empty() {
            let ids: Vec<i32> = report.imported.iter().map(|sale| sale.sale_id).collect();
            if let Err(error) = crate::modules::deliveries::service::schedule(pool, Some(&ids)).await {
                tracing::warn!(%error, "entregas sin programar tras reintentar");
            }
        }
    }
    if result.as_ref().is_ok_and(|report| !report.imported.is_empty()) {
        crate::modules::drive_sync::publish::stock_changed(pool, "ventas por resolver reintentadas");
    }
    result
}

/// La venta deja de estar pendiente sin importarse. Queda el motivo en la
/// jornada y en la auditoría.
pub async fn dismiss_sale(
    pool: &PgPool,
    device_id: &str,
    export_id: &str,
    source_sale_id: &str,
    reason: &str,
) -> Result<(), WorkdayImportError> {
    let reason = reason.trim();
    if reason.is_empty() || reason.chars().count() > 200 {
        return Err(WorkdayImportError::Pending(
            "Escribe el motivo (hasta 200 caracteres)".to_string(),
        ));
    }
    let actor =
        crate::modules::auth::session::current_actor().unwrap_or_else(|| "sistema".to_string());
    let mut tx = pool.begin().await?;
    // El mismo candado que la importación: no descartar mientras se reintenta.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("workday-export:{device_id}:{export_id}"))
        .execute(&mut *tx)
        .await?;
    let result: Option<Value> = sqlx::query_scalar(
        "SELECT result FROM workday_sales_imports
         WHERE device_id = $1 AND export_id = $2 FOR UPDATE",
    )
    .bind(device_id)
    .bind(export_id)
    .fetch_optional(&mut *tx)
    .await?;
    let not_pending = || WorkdayImportError::Pending("Esa venta ya no está pendiente".to_string());
    let mut report: WorkdaySalesImportReport =
        serde_json::from_value(result.ok_or_else(not_pending)?).map_err(|error| {
            WorkdayImportError::Internal(format!("Reporte guardado ilegible: {error}"))
        })?;
    let before = report.rejected.len();
    report
        .rejected
        .retain(|rejected| rejected.source_sale_id != source_sale_id);
    if report.rejected.len() == before {
        return Err(not_pending());
    }
    report.skipped.push(SkippedSale {
        source_sale_id: source_sale_id.to_string(),
        reason: format!("{DISMISSED}: {reason}"),
    });
    sqlx::query(
        "INSERT INTO workday_sale_dismissals
             (device_id, source_sale_id, export_id, reason, dismissed_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (device_id, source_sale_id) DO NOTHING",
    )
    .bind(device_id)
    .bind(source_sale_id)
    .bind(export_id)
    .bind(reason)
    .bind(&actor)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE workday_sales_imports SET result = $3
         WHERE device_id = $1 AND export_id = $2",
    )
    .bind(device_id)
    .bind(export_id)
    .bind(serde_json::to_value(&report).map_err(|error| {
        WorkdayImportError::Internal(format!("Reporte no serializable: {error}"))
    })?)
    .execute(&mut *tx)
    .await?;
    // Una jornada recibida antes de esta corrección pudo dejar el fiado de una venta que nunca entró:
    // al descartarla no puede quedar esa deuda. Con abonos ya recibidos NO se toca (es dinero cobrado):
    // queda para anularlo o revisarlo a mano.
    let voided_fiados = sqlx::query(
        "UPDATE fiados f
            SET status = 'voided', voided_at = NOW(), voided_by = $4,
                void_reason = left('Venta móvil descartada: ' || $3, 200)
          WHERE f.device_id = $1 AND f.source_sale_id = $2 AND f.status = 'active'
            AND NOT EXISTS (SELECT 1 FROM imported_workday_sales s
                             WHERE s.device_id = $1 AND s.source_sale_id = $2)
            AND NOT EXISTS (SELECT 1 FROM fiado_payments p
                             WHERE p.fiado_id = f.id AND p.status = 'active')",
    )
    .bind(device_id)
    .bind(source_sale_id)
    .bind(reason)
    .bind(&actor)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    audit_repository::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "dismiss_mobile_sale".to_string(),
            outcome: AuditOutcome::Success,
            actor: Some(actor),
            entity_type: Some("sale".to_string()),
            entity_id: Some(source_sale_id.to_string()),
            summary: format!("Venta móvil {source_sale_id} descartada: {reason}"),
            changes: None,
            metadata: Some(json!({
                "device_id": device_id,
                "export_id": export_id,
                "reason": reason,
                "voided_fiados": voided_fiados,
            })),
            error_message: None,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}
