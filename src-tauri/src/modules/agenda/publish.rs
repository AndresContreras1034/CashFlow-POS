//! `agenda.json` por trabajador, junto a su configuración (`configuracion/<id>/`).
//! Mismo medio y misma protección que el resto de la configuración: lo escribe
//! solo el PC (clave de administrador) y el celular solo lo lee; no se firma
//! (igual que `Configuracion_*.json`). Se reescribe únicamente si cambió el
//! contenido, y un PC o celular anterior simplemente no lo mira.

use std::collections::{BTreeMap, HashMap};

use chrono::{Timelike, Duration, NaiveDate, NaiveDateTime, Utc};
use sqlx::PgPool;

use super::plan::{
    build_file, render, AgendaFile, DeliveryEntry, DeliveryResultState, ReturnValidation, ReturnValidationItem, SaleEditDecision,
    TemplateEntry, MAX_AGENDA_BYTES,
};
use super::service::{delivery_details, driver_deliveries, publishable_template, to_delivery_entry};
use crate::errors::app_error::AppError;
use crate::modules::drive_sync::publish::{Output, DIR_CONFIGURACION};
use crate::modules::drive_sync::relay::auto::{self as relay_auto, RelayLink};
use crate::modules::drive_sync::scanner::{sanitize_vendor_id, vendor_folder};

pub const FILE_NAME: &str = "agenda.json";

/// Lo que se publica además de lo de siempre: cada opción apagada deja el archivo byte a byte igual.
#[derive(Debug, Clone, Default)]
pub struct PublishOpts {
    /// Contacto, mapa y renglones de las entregas (`deliveryDetail`).
    pub delivery_detail: bool,
    /// Rol de cada día (`rolePerDay` / `dayRoles`).
    pub role_per_day: bool,
}

impl PublishOpts {
    /// Las capacidades vigentes del PC.
    pub fn current() -> Self {
        Self {
            delivery_detail: super::capabilities::delivery_detail_enabled(),
            role_per_day: super::capabilities::role_per_day_enabled(),
        }
    }
}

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
    agenda_output_full(worker_id, role, template, deliveries, validations, Vec::new(), now)
}

/// Igual que [`agenda_output_with`], con lo decidido sobre sus ediciones de ventas (`saleEditDecisions`).
pub fn agenda_output_full(
    worker_id: &str,
    role: &'static str,
    template: &[TemplateEntry],
    deliveries: &[DeliveryEntry],
    validations: Vec<ReturnValidation>,
    edit_decisions: Vec<SaleEditDecision>,
    now: chrono::DateTime<Utc>,
) -> Option<Output> {
    agenda_output_all(worker_id, role, template, deliveries, validations, edit_decisions, Vec::new(), now)
}

/// Igual que [`agenda_output_full`], con el estado de sus resultados de entrega rechazados (`deliveryResultStates`).
#[allow(clippy::too_many_arguments)]
pub fn agenda_output_all(
    worker_id: &str,
    role: &'static str,
    template: &[TemplateEntry],
    deliveries: &[DeliveryEntry],
    validations: Vec<ReturnValidation>,
    edit_decisions: Vec<SaleEditDecision>,
    result_states: Vec<DeliveryResultState>,
    now: chrono::DateTime<Utc>,
) -> Option<Output> {
    agenda_output_relay(worker_id, role, template, deliveries, validations, edit_decisions, result_states, None, now)
}

/// Igual que [`agenda_output_all`], con la invitación del relé (`relay`) si corresponde.
#[allow(clippy::too_many_arguments)]
pub fn agenda_output_relay(
    worker_id: &str,
    role: &'static str,
    template: &[TemplateEntry],
    deliveries: &[DeliveryEntry],
    validations: Vec<ReturnValidation>,
    edit_decisions: Vec<SaleEditDecision>,
    result_states: Vec<DeliveryResultState>,
    relay: Option<RelayLink>,
    now: chrono::DateTime<Utc>,
) -> Option<Output> {
    agenda_output_core(worker_id, role, template, deliveries, validations, edit_decisions, result_states, relay, &PublishOpts::current(), &BTreeMap::new(), now)
}

/// Quita el detalle de pedidos (nunca las entregas) hasta que el archivo cabe: primero el de mañana
/// y, si aún no basta, el de hoy, empezando por las paradas más lejanas de la ruta.
fn fit_detail(worker_id: &str, role: &'static str, now: chrono::DateTime<Utc>, template: &[TemplateEntry], deliveries: &[DeliveryEntry]) -> AgendaFile {
    let mut deliveries = deliveries.to_vec();
    loop {
        let file = build_file(worker_id, role, now, template, &deliveries);
        if render(&file).0.len() <= MAX_AGENDA_BYTES {
            return file;
        }
        let victim = deliveries
            .iter()
            .enumerate()
            .filter(|(_, d)| d.detail.as_ref().is_some_and(|x| x.items.is_some()))
            .max_by_key(|(i, d)| (d.detail.as_ref().map_or(0, |x| x.day_offset), *i))
            .map(|(i, _)| i);
        let Some(victim) = victim else { return file };
        if let Some(detail) = deliveries[victim].detail.as_mut() {
            detail.items = None;
        }
    }
}

/// Igual que [`agenda_output_relay`], con la capacidad `deliveryDetail` explícita (para probarla encendida).
#[allow(clippy::too_many_arguments)]
pub fn agenda_output_core(
    worker_id: &str,
    role: &'static str,
    template: &[TemplateEntry],
    deliveries: &[DeliveryEntry],
    validations: Vec<ReturnValidation>,
    edit_decisions: Vec<SaleEditDecision>,
    result_states: Vec<DeliveryResultState>,
    relay: Option<RelayLink>,
    opts: &PublishOpts,
    day_roles: &BTreeMap<u8, &'static str>,
    now: chrono::DateTime<Utc>,
) -> Option<Output> {
    let folder = sanitize_vendor_id(&vendor_folder(worker_id))?;
    let mut file = fit_detail(worker_id, role, now, template, deliveries);
    file.capabilities.delivery_detail = u8::from(opts.delivery_detail);
    file.capabilities.role_per_day = u8::from(opts.role_per_day);
    if opts.role_per_day && !day_roles.is_empty() {
        // El `role` de la raíz es el de siempre para el celular viejo; el detalle va en `dayRoles`.
        file.role = super::day_roles::base_role(role == "deliverer", day_roles);
        file.day_roles = Some(day_roles.iter().map(|(day, role)| (day.to_string(), *role)).collect());
    }
    file.return_validations = validations;
    file.sale_edit_decisions = edit_decisions;
    file.delivery_result_states = result_states;
    file.relay = relay;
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
    outputs_with(pool, now, super::capabilities::relay_auto_link_enabled()).await
}

/// Igual que [`outputs`]; `relay_auto_link` decide si se publica la invitación del relé.
pub async fn outputs_with(pool: &PgPool, now: NaiveDateTime, relay_auto_link: bool) -> Result<Vec<Output>, AppError> {
    outputs_full(pool, now, relay_auto_link, &PublishOpts::current()).await
}

/// Igual que [`outputs_with`]; `delivery_detail` decide si se publican renglones, contacto y mapa.
pub async fn outputs_opts(
    pool: &PgPool,
    now: NaiveDateTime,
    relay_auto_link: bool,
    delivery_detail: bool,
) -> Result<Vec<Output>, AppError> {
    outputs_full(pool, now, relay_auto_link, &PublishOpts { delivery_detail, role_per_day: false }).await
}

/// Igual que [`outputs_with`], con todas las opciones explícitas (para probarlas encendidas).
pub async fn outputs_full(
    pool: &PgPool,
    now: NaiveDateTime,
    relay_auto_link: bool,
    opts: &PublishOpts,
) -> Result<Vec<Output>, AppError> {
    let delivery_detail = opts.delivery_detail;
    let mut all_roles = if opts.role_per_day { super::day_roles::list_all(pool).await? } else { BTreeMap::new() };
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
            // Lo vencido que nadie marcó sigue saliendo una semana, como atrasado: hoy, o mañana
            // si se publica de noche (la agenda del celular va por día de la semana).
            let target = if now.time().hour() >= 18 { today + Duration::days(1) } else { today };
            let mut pending: Vec<_> = driver_deliveries(pool, driver, today - Duration::days(6), today + Duration::days(6))
                .await?
                .into_iter()
                .filter(|d| match d.result_status.as_deref() {
                    Some("delivered") => false,
                    // Lo «no entregado» ya se movió de semana; si quedó atrás, no se repite.
                    Some(_) => d.date >= today,
                    None => true,
                })
                .collect();
            for late in pending.iter_mut().filter(|d| d.date < today) {
                let mark = format!(" · atrasada {}", late.date.format("%d/%m"));
                late.sale_ref = late.sale_ref.chars().take(60 - mark.chars().count()).collect::<String>() + &mark;
                late.date = target;
            }
            pending.sort_by_key(|d| d.date);
            let mut details = if delivery_detail { delivery_details(pool, &pending, today).await? } else { Default::default() };
            deliveries = pending
                .iter()
                .map(|d| {
                    let mut entry = to_delivery_entry(d);
                    entry.detail = details.remove(&d.sale_id);
                    entry
                })
                .collect();
        }
        let own = templates.remove(&worker_id).unwrap_or_default();
        let validations = return_validations(pool, &worker_id, stamp).await?;
        let edit_decisions =
            crate::modules::sales::sale_edits::decisions::sale_edit_decisions(pool, &worker_id, stamp).await?;
        let result_states = super::rejections::states_for_worker(pool, &worker_id, stamp).await?;
        let relay = if relay_auto_link { relay_auto::link_for(pool, &worker_id, stamp.timestamp()).await? } else { None };
        out.extend(agenda_output_core(
            &worker_id,
            if driver.is_some() { "deliverer" } else { "seller" },
            &own,
            &deliveries,
            validations,
            edit_decisions,
            result_states,
            relay,
            opts,
            &all_roles.remove(&worker_id).unwrap_or_default(),
            stamp,
        ));
    }
    Ok(out)
}

/// Cuántos días y cuántas decisiones se publican: el archivo no crece sin límite
/// (el celular ya recibió las anteriores).
/// (id, report_id, validation_status, validation_note, validated_at, sale_link, sale_local_id de la
/// venta vinculada en ese celular, devolución de dinero hecha)
type ValidatedReportRow = (
    i64,
    String,
    String,
    Option<String>,
    chrono::DateTime<Utc>,
    String,
    Option<i64>,
    bool,
);

const VALIDATION_DAYS: i64 = 60;
const MAX_VALIDATIONS: i64 = 200;

/// Decisiones recientes sobre los informes de este trabajador: las del administrador
/// (aceptado/ajustado/rechazado) y los informes que el PC rechazó al recibirlos (H-10).
pub async fn return_validations(
    pool: &PgPool,
    worker_id: &str,
    now: chrono::DateTime<Utc>,
) -> Result<Vec<ReturnValidation>, AppError> {
    let since = now - Duration::days(VALIDATION_DAYS);
    let reports: Vec<ValidatedReportRow> = sqlx::query_as(
        "SELECT r.id, r.report_id::text, r.validation_status, r.validation_note, r.validated_at,
                r.sale_link,
                CASE WHEN r.sale_link = 'linked'
                     THEN (SELECT i.source_local_id FROM imported_workday_sales i
                            WHERE i.sale_id = r.sale_id AND i.device_id = r.device_id LIMIT 1) END,
                (r.sale_return_id IS NOT NULL)
           FROM seller_return_reports r
          WHERE r.worker_id = $1 AND r.validation_status IN ('accepted', 'rejected', 'adjusted')
            AND r.validated_at >= $2
          ORDER BY r.validated_at DESC, r.id DESC LIMIT $3",
    )
    .bind(worker_id)
    .bind(since)
    .bind(MAX_VALIDATIONS)
    .fetch_all(pool)
    .await?;
    let mut out = Vec::with_capacity(reports.len());
    for (pk, report_id, status, note, at, link, sale_local_id, money) in reports {
        let lines: Vec<(Option<String>, String, i32, i32, i64, i64)> = sqlx::query_as(
            "SELECT product_id, name, quantity, COALESCE(accepted_qty, 0),
                    quantity_milli, COALESCE(accepted_qty_milli, 0)
               FROM seller_return_report_items WHERE report_pk = $1 ORDER BY id",
        )
        .bind(pk)
        .fetch_all(pool)
        .await?;
        let accepted_milli: i64 = lines.iter().map(|l| l.5).sum();
        let any_fraction = lines.iter().any(|l| l.4 % 1000 != 0 || l.5 % 1000 != 0);
        // Con fracciones el total entero es el piso del exacto; sin ellas, la suma de siempre.
        let accepted: i64 = if any_fraction {
            accepted_milli / 1000
        } else {
            lines.iter().map(|l| i64::from(l.3)).sum()
        };
        let items = if status == "adjusted" {
            lines
                .into_iter()
                .map(|(product_id, name, quantity, accepted_qty, quantity_milli, accepted_milli)| {
                    let fractional = quantity_milli % 1000 != 0 || accepted_milli % 1000 != 0;
                    ReturnValidationItem {
                        product_id,
                        name,
                        quantity,
                        accepted_qty,
                        quantity_milli: fractional.then_some(quantity_milli),
                        accepted_qty_milli: fractional.then_some(accepted_milli),
                    }
                })
                .collect()
        } else {
            Vec::new()
        };
        out.push(ReturnValidation {
            report_id,
            status,
            accepted_qty: Some(accepted),
            accepted_qty_milli: any_fraction.then_some(accepted_milli),
            note,
            at: at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            items,
            sale_local_id,
            link: (link != "none").then_some(link),
            money_returned: money.then_some(true),
            origin: None,
        });
    }

    // Informes que el PC rechazó al recibir la jornada: sin esto el celular los marca «enviados»
    // y nunca se entera. Un informe que sí se guardó (mismo id) manda sobre el rechazo.
    let rejected: Vec<(String, String, chrono::DateTime<Utc>)> = sqlx::query_as(
        "SELECT DISTINCT ON (j.report_id) j.report_id, j.reason, j.received_at
           FROM seller_return_report_rejections j
          WHERE j.worker_id = $1 AND j.received_at >= $2 AND j.report_id NOT LIKE '#%'
            AND NOT EXISTS (SELECT 1 FROM seller_return_reports r
                             WHERE r.worker_id = j.worker_id AND r.report_id::text = lower(j.report_id))
          ORDER BY j.report_id, j.received_at DESC
          LIMIT $3",
    )
    .bind(worker_id)
    .bind(since)
    .bind(MAX_VALIDATIONS)
    .fetch_all(pool)
    .await?;
    for (report_id, reason, at) in rejected {
        out.push(ReturnValidation {
            report_id,
            status: "rejected".to_string(),
            accepted_qty: Some(0),
            accepted_qty_milli: None,
            note: Some(reason),
            at: at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            items: Vec::new(),
            sale_local_id: None,
            link: None,
            money_returned: None,
            origin: Some("import".to_string()),
        });
    }
    out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.report_id.cmp(&b.report_id)));
    out.truncate(MAX_VALIDATIONS as usize);
    Ok(out)
}
