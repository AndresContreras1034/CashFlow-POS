//! `agenda.json` por trabajador, junto a su configuración (`configuracion/<id>/`).
//! Mismo medio y misma protección que el resto de la configuración: lo escribe
//! solo el PC (clave de administrador) y el celular solo lo lee; no se firma
//! (igual que `Configuracion_*.json`). Se reescribe únicamente si cambió el
//! contenido, y un PC o celular anterior simplemente no lo mira.

use std::collections::HashMap;

use chrono::{Duration, NaiveDate, NaiveDateTime, Utc};
use sqlx::PgPool;

use super::plan::{
    build_file, render, DeliveryEntry, ReturnValidation, ReturnValidationItem, TemplateEntry,
};
use super::service::{driver_deliveries, publishable_template, to_delivery_entry};
use crate::errors::app_error::AppError;
use crate::modules::drive_sync::publish::{Output, DIR_CONFIGURACION};
use crate::modules::drive_sync::scanner::{sanitize_vendor_id, vendor_folder};

pub const FILE_NAME: &str = "agenda.json";

/// El archivo de un trabajador. `None` si su ID no da una carpeta válida.
pub fn agenda_output(
    worker_id: &str,
    role: &'static str,
    template: &[TemplateEntry],
    deliveries: &[DeliveryEntry],
    now: chrono::DateTime<Utc>,
) -> Option<Output> {
    agenda_output_with(worker_id, role, template, deliveries, Vec::new(), now)
}

/// Igual que [`agenda_output`], con las decisiones sobre sus devoluciones (`returnValidations`).
pub fn agenda_output_with(
    worker_id: &str,
    role: &'static str,
    template: &[TemplateEntry],
    deliveries: &[DeliveryEntry],
    validations: Vec<ReturnValidation>,
    now: chrono::DateTime<Utc>,
) -> Option<Output> {
    let folder = sanitize_vendor_id(&vendor_folder(worker_id))?;
    let mut file = build_file(worker_id, role, now, template, deliveries);
    file.return_validations = validations;
    let (bytes, hash) = render(&file);
    let dir = format!("{DIR_CONFIGURACION}/{folder}");
    Some(Output {
        target: format!("agenda:{folder}"),
        relative_path: format!("{dir}/{FILE_NAME}"),
        dir,
        prefix: "agenda",
        bytes,
        hash,
    })
}

/// Un archivo por cada trabajador activo. Las entregas cubren hoy y los 6 días siguientes
/// (cada día de la semana aparece una vez) y no incluyen las ya entregadas.
pub async fn outputs(pool: &PgPool, now: NaiveDateTime) -> Result<Vec<Output>, AppError> {
    let workers: Vec<(String, Option<i32>)> = sqlx::query_as(
        "SELECT w.id, l.driver_id FROM field_workers w
         LEFT JOIN agenda_driver_links l ON l.worker_id = w.id
         WHERE w.is_active ORDER BY w.id",
    )
    .fetch_all(pool)
    .await?;
    let mut templates: HashMap<String, Vec<TemplateEntry>> = HashMap::new();
    for (worker, entry) in publishable_template(pool).await? {
        templates.entry(worker).or_default().push(entry);
    }
    let today: NaiveDate = now.date();
    let stamp = Utc::now();
    let mut out = Vec::new();
    for (worker_id, driver) in workers {
        let mut deliveries = Vec::new();
        if let Some(driver) = driver {
            deliveries = driver_deliveries(pool, driver, today, today + Duration::days(6))
                .await?
                .iter()
                .filter(|d| d.result_status.as_deref() != Some("delivered"))
                .map(to_delivery_entry)
                .collect();
        }
        let own = templates.remove(&worker_id).unwrap_or_default();
        let validations = return_validations(pool, &worker_id, stamp).await?;
        out.extend(agenda_output_with(
            &worker_id,
            if driver.is_some() { "deliverer" } else { "seller" },
            &own,
            &deliveries,
            validations,
            stamp,
        ));
    }
    Ok(out)
}

/// Cuántos días y cuántas decisiones se publican: el archivo no crece sin límite
/// (el celular ya recibió las anteriores).
/// (id, report_id, validation_status, validation_note, validated_at)
type ValidatedReportRow = (i64, String, String, Option<String>, chrono::DateTime<Utc>);

const VALIDATION_DAYS: i64 = 60;
const MAX_VALIDATIONS: i64 = 200;

/// Decisiones recientes del administrador sobre los informes de este trabajador.
pub async fn return_validations(
    pool: &PgPool,
    worker_id: &str,
    now: chrono::DateTime<Utc>,
) -> Result<Vec<ReturnValidation>, AppError> {
    let reports: Vec<ValidatedReportRow> = sqlx::query_as(
        "SELECT id, report_id::text, validation_status, validation_note, validated_at
           FROM seller_return_reports
          WHERE worker_id = $1 AND validation_status IN ('accepted', 'rejected', 'adjusted')
            AND validated_at >= $2
          ORDER BY validated_at DESC, id DESC LIMIT $3",
    )
    .bind(worker_id)
    .bind(now - Duration::days(VALIDATION_DAYS))
    .bind(MAX_VALIDATIONS)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::with_capacity(reports.len());
    for (pk, report_id, status, note, at) in reports {
        let lines: Vec<(Option<String>, String, i32, i32)> = sqlx::query_as(
            "SELECT product_id, name, quantity, COALESCE(accepted_qty, 0)
               FROM seller_return_report_items WHERE report_pk = $1 ORDER BY id",
        )
        .bind(pk)
        .fetch_all(pool)
        .await?;
        let accepted: i64 = lines.iter().map(|l| i64::from(l.3)).sum();
        let items = if status == "adjusted" {
            lines
                .into_iter()
                .map(|(product_id, name, quantity, accepted_qty)| ReturnValidationItem {
                    product_id,
                    name,
                    quantity,
                    accepted_qty,
                })
                .collect()
        } else {
            Vec::new()
        };
        out.push(ReturnValidation {
            report_id,
            status,
            accepted_qty: Some(accepted),
            note,
            at: at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            items,
        });
    }
    Ok(out)
}
