//! Guarda los informes de una jornada dentro de la transacción de importación.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Postgres, Transaction};

use super::link::{self, Claim};
use super::validation::resolve_variant;
use super::validate::{extract_reports, validate_report, MAX_REPORTS_PER_WORKDAY};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RejectedReturnReport {
    /// Id recibido (o `#posición` si no traía uno válido).
    pub report_id: String,
    pub reason: String,
}

/// Resultado para el reporte de importación. No bloquea la jornada.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ReturnReportsOutcome {
    /// Informes que traía la jornada.
    pub received: usize,
    /// Informes nuevos guardados.
    pub stored: usize,
    /// Ya estaban guardados (mismo id): no se duplican.
    pub duplicates: usize,
    pub rejected: Vec<RejectedReturnReport>,
}

/// Quién envía: identifica el informe junto con su UUID.
pub struct ReportSource<'a> {
    pub device_id: &'a str,
    pub export_id: &'a str,
    pub worker_id: &'a str,
    pub worker_name: &'a str,
}

/// Punto de entrada desde la jornada: lee el campo opcional y guarda.
pub async fn import_from_payload(
    tx: &mut Transaction<'_, Postgres>,
    source: &ReportSource<'_>,
    payload: &Value,
) -> Result<ReturnReportsOutcome, sqlx::Error> {
    match extract_reports(payload) {
        Ok(None) => Ok(ReturnReportsOutcome::default()),
        Ok(Some(reports)) => store_reports(tx, source, reports).await,
        Err(reason) => {
            let mut outcome = ReturnReportsOutcome::default();
            reject(tx, source, "#campo", &reason, &Value::Null).await?;
            outcome.rejected.push(RejectedReturnReport {
                report_id: "#campo".into(),
                reason,
            });
            Ok(outcome)
        }
    }
}

/// Valida y guarda una lista de informes (cualquiera sea su origen).
pub async fn store_reports(
    tx: &mut Transaction<'_, Postgres>,
    source: &ReportSource<'_>,
    reports: &[Value],
) -> Result<ReturnReportsOutcome, sqlx::Error> {
    let mut outcome = ReturnReportsOutcome {
        received: reports.len(),
        ..Default::default()
    };
    let mut seen = HashSet::new();
    for (index, raw) in reports.iter().enumerate() {
        let key = raw
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty() && id.chars().count() <= 100)
            .map_or_else(|| format!("#{index}"), |id| id.trim().to_string());
        let verdict = if index >= MAX_REPORTS_PER_WORKDAY {
            Err(format!(
                "La jornada admite hasta {MAX_REPORTS_PER_WORKDAY} informes"
            ))
        } else {
            validate_report(raw)
        };
        let report = match verdict {
            Ok(report) => report,
            Err(reason) => {
                reject(tx, source, &key, &reason, raw).await?;
                outcome.rejected.push(RejectedReturnReport {
                    report_id: key,
                    reason,
                });
                continue;
            }
        };
        if !seen.insert(report.report_id) {
            outcome.duplicates += 1;
            continue;
        }
        let inserted: Option<i64> = sqlx::query_scalar(
            "INSERT INTO seller_return_reports
                 (report_id, device_id, export_id, worker_id, worker_name, store_id, store_name,
                  report_date, reported_at, reason_code, note,
                  kind, sale_local_id, sale_invoice, sale_created_at, sale_total, sale_link)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
                     $12, $13, $14, $15, $16, $17)
             ON CONFLICT (device_id, report_id) DO NOTHING
             RETURNING id",
        )
        .bind(report.report_id)
        .bind(source.device_id)
        .bind(source.export_id)
        .bind(source.worker_id)
        .bind(source.worker_name)
        .bind(&report.store_id)
        .bind(&report.store_name)
        .bind(report.report_date)
        .bind(report.created_at)
        .bind(&report.reason)
        .bind(&report.note)
        .bind(&report.kind)
        .bind(report.sale_local_id)
        .bind(&report.sale_invoice)
        .bind(report.sale_created_at)
        .bind(report.sale_total)
        // Con venta declarada queda «pending» hasta que el enlace con la venta del PC
        // se resuelva (paso P2); sin venta, «none».
        .bind(if report.sale_local_id.is_some() { "pending" } else { "none" })
        .fetch_optional(&mut **tx)
        .await?;
        let Some(report_pk) = inserted else {
            outcome.duplicates += 1;
            continue;
        };
        for item in &report.items {
            // A qué producto del PC corresponde (si no se halla, la validación lo pedirá).
            let resolved =
                resolve_variant(tx, item.product_id.as_deref(), &item.name).await?;
            sqlx::query(
                "INSERT INTO seller_return_report_items
                     (report_pk, product_id, name, quantity, quantity_milli, variant_id, units_per)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)",
            )
            .bind(report_pk)
            .bind(&item.product_id)
            .bind(&item.name)
            .bind(item.quantity)
            // Entera: NULL y el disparador guarda cantidad × 1000.
            .bind(item.quantity_milli)
            .bind(resolved.map(|r| r.0))
            .bind(resolved.map_or(1, |r| r.1))
            .execute(&mut **tx)
            .await?;
        }
        // Con venta declarada: si ya está en el PC se vincula ya; si no, queda «pending» y se
        // resuelve al final de la importación y en cada importación posterior.
        if let Some(local) = report.sale_local_id {
            let found = link::resolve(
                tx,
                &Claim {
                    device_id: source.device_id,
                    store_id: report.store_id.as_deref(),
                    sale_local_id: local,
                    sale_created_at: report.sale_created_at,
                    sale_total: report.sale_total,
                },
            )
            .await?;
            link::apply(tx, report_pk, found).await?;
        }
        // D-02: las líneas excedidas no se guardaron; quedan a la vista del administrador (informes rechazados).
        for (n, reason) in report.dropped_lines.iter().enumerate() {
            let line_key = format!("#línea:{}:{}", report.report_id, n + 1);
            reject(tx, source, &line_key, reason, raw).await?;
            outcome.rejected.push(RejectedReturnReport {
                report_id: line_key,
                reason: reason.clone(),
            });
        }
        outcome.stored += 1;
    }
    Ok(outcome)
}

async fn reject(
    tx: &mut Transaction<'_, Postgres>,
    source: &ReportSource<'_>,
    report_id: &str,
    reason: &str,
    raw: &Value,
) -> Result<(), sqlx::Error> {
    // El crudo se guarda como JSON (texto inerte): solo se muestra como texto.
    sqlx::query(
        "INSERT INTO seller_return_report_rejections
             (device_id, export_id, worker_id, worker_name, report_id, reason, raw)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (device_id, export_id, report_id) DO NOTHING",
    )
    .bind(source.device_id)
    .bind(source.export_id)
    .bind(source.worker_id)
    .bind(source.worker_name)
    .bind(report_id)
    .bind(reason.chars().take(300).collect::<String>())
    .bind(raw)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
