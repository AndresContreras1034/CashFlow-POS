//! Publicación del PC a cada celular por el relé (`PUT /v1/config/:device`). Reutiliza EXACTO lo
//! que hoy se publica a Drive (`build_outputs` + agenda): el cuerpo del mensaje es el texto del
//! mismo archivo.
//!
//! * `agenda:<carpeta>`  → mensaje `agenda` (el `agenda.json` del trabajador).
//! * `setup:<carpeta>`   → mensaje `config` (`Configuracion_*.json`, formato `cashflow-worker-setup`).
//! * `vendor:<carpeta>`  → mensaje `inventory` (contrato 1.1): el inventario con las tiendas del vendedor.
//!
//! Solo se envía lo que cambió por celular (huella en `drive_publish_targets`, destino
//! `relay:<device>:<etiqueta>`). Hacia los celulares el cuerpo va en claro (`encrypted:false`): el celular
//! actual no descifra mensajes hacia abajo. `ENCRYPT_DOWN` activa el sobre para los celulares que
//! registraron clave (`GET /v1/devices` trae su `enc_public_key`) cuando el celular lo soporte.

use std::collections::HashMap;

use serde_json::{json, Value};
use sqlx::PgPool;

use super::client::RelayError;
use super::config::{self, fetch_devices, TARGET_PREFIX};
use super::envelope;
use super::runtime::{DeviceInfo, ReqKind};
use super::secrets::SecretStore;
use super::transport::folder_for;
use super::wire::unb64_array;
use crate::errors::app_error::AppError;
use crate::modules::drive_sync::publish::{Output, PublishReport};
use crate::modules::drive_sync::transport::blocking;

/// Tope del cuerpo de un mensaje si el relé no dice otro (CONTRATO §4; Cloudflare Free: 512 KiB).
pub const MAX_BODY_BYTES: usize = 1_048_576;
/// ¿Cifrar los mensajes hacia el celular cuando tiene clave? Apagado: el celular pide `encrypted:false`.
pub const ENCRYPT_DOWN: bool = false;

/// COALESCER (R-05/P3): separación mínima entre dos publicaciones del MISMO tipo al MISMO celular.
/// Cada publicación crea un mensaje `down` que cuenta contra los `MAX_DOWN_PER_DAY` (200) del relé
/// aunque el siguiente lo reemplace (contrato 1.3-a). Un cambio que llega durante la espera no se
/// pierde: queda pendiente y sale en la siguiente ventana (siempre el ÚLTIMO estado).
pub const MIN_GAP_SECS: i64 = 3 * 60;
/// Solo se publica a celulares «activos»: los que hablaron con el relé en los últimos N días.
pub const ACTIVE_DAYS: i64 = 14;
/// Presupuesto propio de mensajes `down` por celular en 24 h, por debajo del tope de 200 del relé
/// (deja margen para avisos y para otro PC/reinicio).
pub const DOWN_SOFT_CAP: usize = 150;

/// ¿Sincronizó el celular hace menos de `days` días? Sin dato (`last_seen_at` nulo, p. ej. recién
/// vinculado) se usa su alta; sin ninguno de los dos se considera activo (no se le niega su configuración).
pub fn is_active(device: &DeviceInfo, now_ts: i64, days: i64) -> bool {
    let seen = device.last_seen_at.filter(|t| *t > 0).or(device.enrolled_at.filter(|t| *t > 0));
    seen.is_none_or(|at| now_ts - at <= days * 86_400)
}

/// Hora «redondeada» a la ventana: el mismo contenido enviado dos veces dentro de la misma ventana
/// (reintento tras un fallo de red) lleva el mismo `export_id` y el relé lo trata como duplicado.
pub fn window_start(now_ts: i64) -> i64 {
    now_ts - now_ts.rem_euclid(MIN_GAP_SECS)
}

/// Sufijo del `export_id` con la «vida» de la base del relé: tras una restauración o un reinicio
/// (época nueva) el mismo contenido es otro mensaje y no choca con uno de la época anterior.
pub fn epoch_tag(epoch: Option<&str>) -> String {
    let clean: String = epoch.unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    if clean.is_empty() { String::new() } else { format!("-{}", &clean[clean.len().saturating_sub(8)..]) }
}

/// Qué mensaje del relé corresponde a un archivo publicado en Drive.
#[derive(Debug, PartialEq, Eq)]
pub struct Plan {
    pub folder: String,
    pub kind: &'static str,
    pub tag: &'static str,
}

pub fn plan_for(output: &Output) -> Option<Plan> {
    let (prefix, folder) = output.target.split_once(':')?;
    let (kind, tag) = match prefix {
        "agenda" => ("agenda", "agenda"),
        "setup" => ("config", "config"),
        "vendor" => ("inventory", "inventory"),
        _ => return None,
    };
    Some(Plan { folder: folder.to_string(), kind, tag })
}

/// Id de exportación del mensaje: estable por contenido y único por publicación (así volver a un
/// contenido anterior no choca con un mensaje viejo ya confirmado por el celular).
pub fn export_id(tag: &str, hash: &str, unix_ts: i64) -> String {
    format!("{tag}-{}-{unix_ts}", &hash[..16.min(hash.len())])
}

pub fn target_key(device_id: &str, tag: &str) -> String {
    format!("{TARGET_PREFIX}{device_id}:{tag}")
}

/// Cuerpo listo para enviar: en claro o en sobre cifrado para ese celular.
pub fn body_for(device: &DeviceInfo, kind: &str, export_id: &str, text: &str) -> Result<(bool, String), AppError> {
    let key = if ENCRYPT_DOWN { device.enc_public_key.as_deref().and_then(unb64_array::<32>) } else { None };
    match key {
        Some(public) => envelope::seal(text.as_bytes(), &public, kind, export_id)
            .map(|sealed| (true, sealed))
            .ok_or_else(|| AppError::internal("No se pudo cifrar el mensaje para el celular")),
        None => Ok((false, text.to_string())),
    }
}

struct Job {
    device: DeviceInfo,
    plan_tag: &'static str,
    kind: &'static str,
    hash: String,
    export_id: String,
    body: String,
    encrypted: bool,
    label: String,
}

/// Publica lo que cambió. Un error con un celular no frena a los demás.
/// Aviso al 70 % del tope del relé (H-09/R-03). `None` si todavía hay margen.
fn size_warning(label: &str, len: usize, max_body: usize) -> Option<String> {
    (len * 10 >= max_body * 7).then(|| {
        format!(
            "{label}: pesa {} kB, el {} % del tope de {} kB del relé; si sigue creciendo dejará de publicarse",
            len / 1024,
            len * 100 / max_body.max(1),
            max_body / 1024
        )
    })
}

pub async fn publish(pool: &PgPool, store: &dyn SecretStore, outputs: &[Output], now_ts: i64) -> Result<PublishReport, AppError> {
    publish_with_gap(pool, store, outputs, now_ts, MIN_GAP_SECS).await
}

/// Igual, con otra ventana mínima: «Publicar ahora» no espera (el tope diario sí se respeta).
pub async fn publish_with_gap(
    pool: &PgPool,
    store: &dyn SecretStore,
    outputs: &[Output],
    now_ts: i64,
    min_gap: i64,
) -> Result<PublishReport, AppError> {
    let mut report = PublishReport::default();
    let Some(session) = config::session(pool, store, false).await? else { return Ok(report) };
    config::load_runtime(pool).await?;
    let session = std::sync::Arc::new(session);
    let max_body = session.client.runtime().lock().unwrap_or_else(|p| p.into_inner()).max_body_bytes.map_or(MAX_BODY_BYTES, |m| (m as usize).min(MAX_BODY_BYTES));
    let devices = {
        let session = session.clone();
        blocking(move || Ok(fetch_devices(&session.client)?)).await?
    };
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT target, sha256, EXTRACT(EPOCH FROM published_at)::BIGINT FROM drive_publish_targets WHERE target LIKE 'relay:%'",
    )
    .fetch_all(pool)
    .await?;
    let known: HashMap<String, (String, i64)> = rows.into_iter().map(|(t, h, at)| (t, (h, at))).collect();
    let epoch_tag = epoch_tag(session.client.runtime().lock().unwrap_or_else(|p| p.into_inner()).store.as_ref().map(|s| s.epoch.as_str()));
    let mut planned_per_device: HashMap<String, usize> = HashMap::new();

    let mut jobs: Vec<Job> = Vec::new();
    for output in outputs {
        let Some(plan) = plan_for(output) else { continue };
        let text = String::from_utf8_lossy(&output.bytes).into_owned();
        for device in devices.iter().filter(|d| d.role == "mobile" && d.status == "active") {
            if folder_for(device.worker_ref.as_deref(), &device.device_id) != plan.folder {
                continue;
            }
            let previous = known.get(&target_key(&device.device_id, plan.tag));
            if previous.is_some_and(|(hash, _)| *hash == output.hash) {
                report.unchanged += 1;
                continue;
            }
            // Solo a celulares activos: uno que lleva semanas sin conectarse no gasta mensajes `down`.
            // Cuando vuelva, su huella sigue distinta y recibe el último estado en la siguiente publicación.
            if !is_active(device, now_ts, ACTIVE_DAYS) {
                tracing::debug!(device = %device.device_id, "Relé: celular inactivo, no se le publica");
                continue;
            }
            // Ventana de coalescencia por celular y tipo, y presupuesto diario de mensajes `down`.
            let wait = {
                let since_last = previous.map_or(i64::MAX, |(_, at)| now_ts - *at);
                let mut wait = if since_last < min_gap { min_gap - since_last.max(0) } else { 0 };
                let mut rt = session.client.runtime().lock().unwrap_or_else(|p| p.into_inner());
                let used = rt.down_in_last_day(&device.device_id, now_ts) + planned_per_device.get(&device.device_id).copied().unwrap_or(0);
                if used >= DOWN_SOFT_CAP {
                    wait = wait.max(rt.down_frees_in(&device.device_id, now_ts).max(MIN_GAP_SECS));
                }
                wait
            };
            if wait > 0 {
                report.deferred += 1;
                let wait = wait as u64;
                report.retry_in_secs = Some(report.retry_in_secs.map_or(wait, |known| known.min(wait)));
                continue;
            }
            *planned_per_device.entry(device.device_id.clone()).or_default() += 1;
            let label = format!("{} → {}", plan.tag, device.name);
            if text.len() > max_body {
                report.errors.push(format!("{label}: supera el tope de {max_body} bytes del relé"));
                continue;
            }
            // H-09/R-03: avisar ANTES de llegar al tope (al 70 %), no cuando el celular ya se quedó sin inventario.
            if let Some(warning) = size_warning(&label, text.len(), max_body) {
                tracing::warn!("{warning}");
                report.warnings.push(warning);
            }
            let id = format!("{}{epoch_tag}", export_id(plan.tag, &output.hash, if min_gap == 0 { now_ts } else { window_start(now_ts) }));
            match body_for(device, plan.kind, &id, &text) {
                Ok((encrypted, body)) => jobs.push(Job {
                    device: device.clone(),
                    plan_tag: plan.tag,
                    kind: plan.kind,
                    hash: output.hash.clone(),
                    export_id: id,
                    body,
                    encrypted,
                    label,
                }),
                Err(error) => report.errors.push(format!("{label}: {error}")),
            }
        }
    }
    if jobs.is_empty() {
        return Ok(report);
    }

    let results: Vec<(Job, Result<u64, RelayError>)> = {
        let session = session.clone();
        blocking(move || {
            let mut out = Vec::new();
            let mut stop = false;
            for job in jobs {
                if stop {
                    out.push((job, Err(RelayError::Network("se pospone al siguiente intento".into()))));
                    continue;
                }
                let body = json!({
                    "kind": job.kind,
                    "export_id": job.export_id,
                    "encrypted": job.encrypted,
                    "body": job.body,
                })
                .to_string();
                let target = format!("/v1/config/{}", job.device.device_id);
                // 1.3: `replaced` = cuántos `down` anteriores del mismo tipo reemplazó (ausente en un relé 1.2).
                let result = session
                    .client
                    .call("PUT", &target, Some(body.as_bytes()), ReqKind::Other)
                    .map(|reply| reply.json.get("replaced").and_then(Value::as_u64).unwrap_or(0));
                // Si el relé está caído o en pausa, no se insiste con el resto.
                stop = matches!(&result, Err(e) if e.is_outage() || matches!(e, RelayError::Refused(_)));
                out.push((job, result));
            }
            Ok(out)
        })
        .await?
    };

    for (job, result) in results {
        match result {
            Ok(replaced) => {
                if replaced > 0 {
                    tracing::debug!(device = %job.device.device_id, replaced, "Relé: el mensaje reemplazó a uno anterior sin confirmar");
                }
                session.client.runtime().lock().unwrap_or_else(|p| p.into_inner()).note_down(&job.device.device_id, now_ts);
                sqlx::query(
                    "INSERT INTO drive_publish_targets (target, sha256, relative_path, published_at) VALUES ($1, $2, $3, to_timestamp($4::BIGINT::DOUBLE PRECISION))
                     ON CONFLICT (target) DO UPDATE
                     SET sha256 = EXCLUDED.sha256, relative_path = EXCLUDED.relative_path, published_at = EXCLUDED.published_at",
                )
                .bind(target_key(&job.device.device_id, job.plan_tag))
                .bind(&job.hash)
                .bind(&job.export_id)
                .bind(now_ts)
                .execute(pool)
                .await?;
                report.published.push(job.label);
            }
            // El celular ya no existe o está revocado: no hay a quién publicar, no es un fallo.
            Err(error) if error.is_not_found() => {}
            Err(error) => report.errors.push(format!("{}: {error}", job.label)),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn output(target: &str) -> Output {
        Output { target: target.into(), dir: "d".into(), prefix: "p", relative_path: "d/f.json".into(), bytes: b"{}".to_vec(), hash: "0123456789abcdef0123".into() }
    }

    #[test]
    fn cada_archivo_de_drive_tiene_su_mensaje_del_rele() {
        assert_eq!(plan_for(&output("agenda:ana")), Some(Plan { folder: "ana".into(), kind: "agenda", tag: "agenda" }));
        assert_eq!(plan_for(&output("setup:ana")), Some(Plan { folder: "ana".into(), kind: "config", tag: "config" }));
        assert_eq!(plan_for(&output("vendor:ana")), Some(Plan { folder: "ana".into(), kind: "inventory", tag: "inventory" }));
        // El inventario general no tiene destinatario.
        assert_eq!(plan_for(&output("general")), None);
    }

    #[test]
    fn el_id_de_exportacion_cumple_el_contrato() {
        let id = export_id("agenda", "0123456789abcdef0123", 1_766_400_000);
        assert_eq!(id, "agenda-0123456789abcdef-1766400000");
        assert!(id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || "._:-".contains(c)));
        assert_ne!(id, export_id("agenda", "0123456789abcdef0123", 1_766_400_001));
    }

    #[test]
    fn el_cuerpo_va_en_claro_hoy_y_cifrado_solo_si_se_activa() {
        use super::super::wire::b64;
        let seed = [9u8; 32];
        let device = |key: Option<String>| DeviceInfo {
            device_id: "d".into(),
            name: "Ana".into(),
            worker_ref: None,
            role: "mobile".into(),
            status: "active".into(),
            enc_public_key: key,
            ..Default::default()
        };
        let (encrypted, body) = body_for(&device(None), "config", "cfg-1", "{\"a\":1}").unwrap();
        assert!(!encrypted);
        assert_eq!(body, "{\"a\":1}");
        // El celular actual pide `encrypted:false`: aunque tenga clave, va en claro.
        let with_key = device(Some(b64(&envelope::public_of(&seed))));
        assert!(!ENCRYPT_DOWN && !body_for(&with_key, "config", "cfg-1", "{\"a\":1}").unwrap().0);
        // La capacidad de cifrar para el celular existe y es compatible con el contrato.
        let sealed = envelope::seal(b"{\"a\":1}", &envelope::public_of(&seed), "config", "cfg-1").unwrap();
        assert_eq!(envelope::open(&sealed, &[seed], "config", "cfg-1").unwrap(), b"{\"a\":1}");
        // Una clave mal formada se trata como «sin clave» (el relé ya la valida al registrar).
        assert!(!body_for(&device(Some("corta".into())), "config", "x", "{}").unwrap().0);
    }
}

#[cfg(test)]
mod size_warning_tests {
    use super::size_warning;

    #[test]
    fn warns_from_seventy_percent_of_the_relay_limit() {
        let max = 512 * 1024;
        assert!(size_warning("inventario", max * 69 / 100, max).is_none());
        let warning = size_warning("inventario", max * 71 / 100, max).unwrap();
        assert!(warning.contains(" % del tope") && warning.contains("512 kB"), "{warning}");
        assert!(size_warning("inventario", max, max).is_some());
    }
}
