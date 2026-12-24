//! Invitaciones del relé (contrato 1.2): un «código de vinculación» por trabajador. El celular lo
//! pega una vez y queda ACTIVO y atado a su trabajador sin que el PC esté encendido ni pulse
//! «Aceptar». Aquí: crear, listar y revocar invitaciones, y reconocer a los celulares que entran
//! por ellas. El código se muestra una sola vez y NUNCA se guarda ni se registra.

use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;

use super::client::RelayError;
use super::config::{require_session, RelayStatus};
use super::runtime::{DeviceInfo, ReqKind};
use super::secrets::SecretStore;
use super::wire::{b64, short_id};
use crate::errors::app_error::AppError;
use crate::modules::audit::models::AuditOutcome;
use crate::modules::drive_sync::scanner::vendor_folder;
use crate::modules::drive_sync::service::audit;
use crate::modules::drive_sync::transport::blocking;

/// Prefijo del código de vinculación que se pega en el celular.
pub const LINK_PREFIX: &str = "CFP1.";
pub const DEFAULT_TTL_DAYS: u32 = 7;
pub const DEFAULT_MAX_USES: u32 = 3;
/// Tope del contrato: `ttl_minutes` 1..10080 (7 días).
pub const MAX_TTL_MINUTES: i64 = 10_080;
/// Aviso de «por caducar»: menos de este margen y sin celulares vinculados todavía.
pub const EXPIRING_SOON_SECONDS: i64 = 24 * 3600;

#[derive(Serialize)]
struct LinkPayload<'a> {
    u: &'a str,
    c: &'a str,
    w: &'a str,
}

/// `CFP1.` + base64url(JSON `{"u":<url>,"c":<código>,"w":<trabajador>}`).
pub fn link_code(relay_url: &str, code: &str, worker_name: &str) -> String {
    let json = serde_json::to_string(&LinkPayload { u: relay_url, c: code, w: worker_name }).unwrap_or_default();
    format!("{LINK_PREFIX}{}", b64(json.as_bytes()))
}

/// Lo que ve el administrador al crear: se muestra UNA vez, no se guarda.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedInvitation {
    pub id: Option<String>,
    /// El que se pega en el celular (`CFP1.…`).
    pub link_code: String,
    /// El código corto (por si prefieren dictarlo junto con la dirección).
    pub code: String,
    pub worker_id: String,
    pub worker_name: String,
    pub expires_at: i64,
    /// El relé la emitió sin caducidad (`expires_at` es una fecha lejana de relleno).
    pub no_expiry: bool,
    pub max_uses: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Invitation {
    pub id: String,
    pub worker_id: Option<String>,
    pub worker_name: Option<String>,
    /// Enmascarado por el relé (`7K4M-****`): no sirve para vincular.
    pub code_masked: Option<String>,
    pub expires_at: i64,
    /// Sin caducidad (el relé lo marca con `no_expiry`; `expires_at` es entonces solo relleno).
    pub no_expiry: bool,
    pub max_uses: u32,
    pub uses: u32,
}

fn parse_invitation(item: &Value) -> Option<Invitation> {
    let text = |name: &str| item.get(name).and_then(Value::as_str).map(str::to_string);
    let number = |names: &[&str]| names.iter().find_map(|n| item.get(*n).and_then(Value::as_i64));
    let max_uses = number(&["max_uses"]).unwrap_or(1).clamp(0, 5);
    // El relé 1.2 dice cuántos usos QUEDAN (`uses_left`) y solo las últimas 4 letras del código (`code_hint`).
    let uses = match number(&["uses_left"]) {
        Some(left) => (max_uses - left).max(0),
        None => number(&["uses", "used", "used_count"]).unwrap_or(0).max(0),
    };
    Some(Invitation {
        id: text("id")?,
        worker_id: text("worker_ref"),
        worker_name: text("worker_name"),
        code_masked: text("code_masked").or_else(|| text("code_hint").map(|hint| format!("****-{hint}"))),
        expires_at: number(&["expires_at"])?,
        no_expiry: item.get("no_expiry").and_then(Value::as_bool).unwrap_or(false),
        max_uses: max_uses as u32,
        uses: uses as u32,
    })
}

fn invitation_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

/// Mensajes en claro para las fallas de las invitaciones.
fn explain(error: RelayError, doing: &str) -> AppError {
    match &error {
        e if e.is_outage() || matches!(e, RelayError::Refused(_)) => AppError::Internal(format!(
            "No se pudo {doing}: el relé no responde ahora ({error}). No se perdió nada: inténtalo de nuevo en unos minutos."
        )),
        RelayError::Http { code, .. } if code == "rate_limited" => {
            AppError::validation("Ya hay demasiados códigos de vinculación vigentes en el relé. Revoca alguno que no uses y vuelve a intentar.")
        }
        RelayError::Http { status: 404 | 405, .. } => AppError::validation(
            "El relé no entiende las invitaciones todavía (necesita el contrato 1.2). Actualiza el relé en Cloudflare y vuelve a intentar.",
        ),
        _ => AppError::from(error),
    }
}

/// Un trabajador activo del PC.
async fn worker_of(pool: &PgPool, worker_id: &str) -> Result<(String, String), AppError> {
    let row: Option<(String, String, bool)> = sqlx::query_as("SELECT id, name, is_active FROM field_workers WHERE id = $1")
        .bind(worker_id)
        .fetch_optional(pool)
        .await?;
    match row {
        None => Err(AppError::validation("Ese trabajador no existe")),
        Some((_, _, false)) => Err(AppError::validation("Ese trabajador está dado de baja: actívalo antes de invitar su celular")),
        Some((id, name, true)) => Ok((id, name)),
    }
}

/// Crea la invitación de un trabajador. Vigencia y usos por defecto: 7 días y 3 celulares.
pub async fn create(
    pool: &PgPool,
    store: Arc<dyn SecretStore>,
    worker_id: String,
    ttl_days: Option<u32>,
    max_uses: Option<u32>,
) -> Result<CreatedInvitation, AppError> {
    create_with(pool, store, worker_id, Validity::Days(ttl_days.unwrap_or(DEFAULT_TTL_DAYS)), max_uses).await
}

/// Cuánto dura una invitación.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Validity {
    Days(u32),
    /// Pide `ttl_minutes: 0` (sin caducidad). Un relé sin esa política responde 400: entonces se
    /// vuelve a pedir con la vigencia de siempre (7 días).
    Forever,
}

pub async fn create_with(
    pool: &PgPool,
    store: Arc<dyn SecretStore>,
    worker_id: String,
    validity: Validity,
    max_uses: Option<u32>,
) -> Result<CreatedInvitation, AppError> {
    let (worker_id, worker_name) = worker_of(pool, worker_id.trim()).await?;
    let session = require_session(pool, &*store).await?;
    let relay_url = super::config::settings(pool).await?.relay_url.unwrap_or_default();
    let requested_minutes = match validity {
        Validity::Days(days) => (i64::from(days.max(1)) * 1440).min(MAX_TTL_MINUTES),
        Validity::Forever => 0,
    };
    let uses = max_uses.unwrap_or(DEFAULT_MAX_USES).clamp(1, 5);
    let body_for = |ttl_minutes: i64| {
        json!({
            "worker_ref": worker_id,
            "worker_name": worker_name,
            "ttl_minutes": ttl_minutes,
            "max_uses": uses,
            "auto_approve": true,
            "label": worker_name.chars().take(60).collect::<String>(),
        })
        .to_string()
        .into_bytes()
    };
    let first = body_for(requested_minutes);
    let fallback = body_for(DEFAULT_TTL_DAYS as i64 * 1440);
    let reply = blocking(move || {
        let call = |body: &[u8]| session.client.call("POST", "/v1/enrollment-codes", Some(body), ReqKind::Other);
        match call(&first) {
            Ok(reply) => Ok(reply),
            // El relé no tiene la política «sin caducidad»: se pide la vigencia de siempre.
            Err(error) if requested_minutes == 0 && error.status() == Some(400) => call(&fallback),
            Err(error) => Err(error),
        }
        .map_err(|error| explain(error, "crear el código de vinculación"))
    })
    .await?;
    let no_expiry = reply.json.get("no_expiry").and_then(Value::as_bool).unwrap_or(false);
    let ttl_minutes = if no_expiry { 0 } else { reply.json.get("ttl_seconds").and_then(Value::as_i64).map_or(requested_minutes.max(1), |s| s / 60) };
    let code = reply.json.get("code").and_then(Value::as_str).ok_or_else(|| AppError::internal("El relé no devolvió el código"))?.to_string();
    let id = reply.json.get("id").and_then(Value::as_str).map(str::to_string);
    // Un relé 1.1 ignora los campos nuevos y entrega un código común de 10 minutos: no sirve.
    if id.is_none() && reply.json.get("max_uses").is_none() {
        return Err(AppError::validation(
            "El relé todavía no soporta invitaciones (contrato 1.2): el código que dio es de un solo uso y caduca en minutos. Actualiza el relé en Cloudflare.",
        ));
    }
    let expires_at = reply.json.get("expires_at").and_then(Value::as_i64).unwrap_or_default();
    if let Some(id) = &id {
        sqlx::query(
            "INSERT INTO relay_invitations (id, worker_id, worker_name, expires_at, max_uses) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO UPDATE SET expires_at = EXCLUDED.expires_at, max_uses = EXCLUDED.max_uses, revoked_at = NULL",
        )
        .bind(id)
        .bind(&worker_id)
        .bind(&worker_name)
        .bind(expires_at)
        .bind(uses as i32)
        .execute(pool)
        .await?;
    }
    // El código NO va al registro ni a la auditoría: solo que se creó y para quién.
    audit(
        pool,
        "relay_invitation_created",
        AuditOutcome::Success,
        id.clone(),
        if no_expiry {
            format!("Código de vinculación creado para «{worker_name}» ({uses} celular(es), sin caducidad)")
        } else {
            format!("Código de vinculación creado para «{worker_name}» ({uses} celular(es), {} día(s))", (ttl_minutes / 1440).max(1))
        },
        None,
    )
    .await;
    super::sync::watch_invitations(true);
    Ok(CreatedInvitation {
        id,
        link_code: link_code(&relay_url, &code, &worker_name),
        code,
        worker_id,
        worker_name,
        expires_at,
        no_expiry,
        max_uses: uses,
    })
}

/// Invitaciones vigentes según el relé (la fuente de la verdad). Refresca el espejo local.
pub async fn list(pool: &PgPool, store: Arc<dyn SecretStore>) -> Result<Vec<Invitation>, AppError> {
    let session = require_session(pool, &*store).await?;
    let reply = blocking(move || {
        session.client.call("GET", "/v1/enrollment-codes", None, ReqKind::Other).map_err(|error| explain(error, "consultar las invitaciones"))
    })
    .await?;
    let items: Vec<Invitation> = reply.json.get("items").and_then(Value::as_array).map(|a| a.iter().filter_map(parse_invitation).collect()).unwrap_or_default();
    // Espejo: lo que el relé ya no lista (usada, caducada o revocada) deja de vigilarse.
    let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
    sqlx::query("UPDATE relay_invitations SET revoked_at = NOW() WHERE revoked_at IS NULL AND NOT (id = ANY($1))")
        .bind(&ids)
        .execute(pool)
        .await?;
    for item in &items {
        sqlx::query(
            "INSERT INTO relay_invitations (id, worker_id, worker_name, expires_at, max_uses) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (id) DO UPDATE SET expires_at = EXCLUDED.expires_at, max_uses = EXCLUDED.max_uses",
        )
        .bind(&item.id)
        .bind(item.worker_id.clone().unwrap_or_default())
        .bind(item.worker_name.clone().unwrap_or_default())
        .bind(item.expires_at)
        .bind(item.max_uses.clamp(1, 5) as i32)
        .execute(pool)
        .await?;
    }
    super::sync::watch_invitations(!items.is_empty());
    Ok(items)
}

/// Revoca una invitación: el código deja de servir. Los celulares ya vinculados siguen activos.
pub async fn revoke(pool: &PgPool, store: Arc<dyn SecretStore>, id: String) -> Result<Vec<Invitation>, AppError> {
    if !invitation_id_ok(&id) {
        return Err(AppError::validation("Invitación no válida"));
    }
    let session = require_session(pool, &*store).await?;
    let target = format!("/v1/enrollment-codes/{id}");
    blocking(move || {
        match session.client.call("DELETE", &target, None, ReqKind::Other) {
            Ok(_) => Ok(()),
            // Ya no estaba (caducó o se usó): el resultado es el mismo.
            Err(error) if error.is_not_found() => Ok(()),
            Err(error) => Err(explain(error, "revocar la invitación")),
        }
    })
    .await?;
    sqlx::query("UPDATE relay_invitations SET revoked_at = NOW() WHERE id = $1").bind(&id).execute(pool).await?;
    audit(pool, "relay_invitation_revoked", AuditOutcome::Success, Some(id), "Código de vinculación revocado".into(), None).await;
    list(pool, store).await
}

// ---------------------------------------------------------------------------------------------
// Celulares que entran por invitación
// ---------------------------------------------------------------------------------------------

/// Reconoce a los celulares activos que el relé dejó entrar por invitación: quedan vinculados a su
/// trabajador sin pulsar «Aceptar», se auditan y se les publica ya su configuración y agenda.
/// Devuelve cuántos eran nuevos.
pub async fn welcome(pool: &PgPool, devices: &[DeviceInfo]) -> Result<usize, AppError> {
    let mut fresh = 0;
    for device in devices.iter().filter(|d| d.role == "mobile" && d.status == "active" && d.by_invitation()) {
        let Some(worker) = device.worker_ref.as_deref().filter(|w| !w.trim().is_empty()) else { continue };
        let name = if device.name.trim().is_empty() { worker } else { device.name.trim() };
        // El trabajador de la invitación ya existe en el PC; si lo borraron, se da de alta como siempre.
        crate::modules::field_team::service::register_phone(pool, worker, device.worker_name.as_deref().unwrap_or(name)).await?;
        let inserted = sqlx::query(
            "INSERT INTO relay_invited_devices (device_id, worker_id, name, invitation_id) VALUES ($1, $2, $3, $4)
             ON CONFLICT (device_id) DO NOTHING",
        )
        .bind(&device.device_id)
        .bind(worker)
        .bind(name)
        .bind(&device.invitation_id)
        .execute(pool)
        .await?
        .rows_affected();
        if inserted == 1 {
            fresh += 1;
            audit(
                pool,
                "relay_phone_joined",
                AuditOutcome::Success,
                Some(device.device_id.clone()),
                format!("Celular «{name}» se vinculó solo con un código de vinculación (trabajador {worker})"),
                None,
            )
            .await;
        }
    }
    if fresh > 0 {
        crate::modules::drive_sync::publish::request_publish(pool, "celular vinculado por invitación").await;
    }
    Ok(fresh)
}

/// «Entendido» del aviso de celular nuevo.
pub async fn dismiss_joined(pool: &PgPool) -> Result<RelayStatus, AppError> {
    sqlx::query("UPDATE relay_invited_devices SET notice_dismissed = TRUE WHERE NOT notice_dismissed").execute(pool).await?;
    super::config::status(pool).await
}

/// Antes de importar una jornada que llegó por el relé: si su remitente entró por invitación, la
/// clave con la que firma se vincula sola (sin «Aceptar este celular»). Es seguro porque la clave
/// del archivo debe SER la clave de ese celular en el relé (su id de dispositivo es la huella de la
/// clave) y el trabajador del archivo debe ser el de la invitación. Cualquier otra cosa se deja
/// como estaba: el importador la rechaza con su motivo de siempre.
pub async fn accept_workday(pool: &PgPool, relative_path: &str, bytes: &[u8]) {
    let Some(message_id) = super::transport::message_id_of(relative_path) else { return };
    let (sender, device) = {
        let shared = super::runtime::global();
        let rt = shared.lock().unwrap_or_else(|p| p.into_inner());
        let sender = rt.sender_of(&message_id);
        let device = sender.as_deref().and_then(|id| rt.device(id).cloned());
        (sender, device)
    };
    let (Some(sender), Some(device)) = (sender, device) else { return };
    if !device.by_invitation() || device.status != "active" {
        return;
    }
    let Ok(file) = serde_json::from_slice::<Value>(bytes) else { return };
    if !crate::modules::sales::workday_signature::is_signed_envelope(&file) {
        return;
    }
    let Some(key_hex) = file.get("public_key").and_then(Value::as_str).map(|k| k.trim().to_lowercase()) else { return };
    let Ok(key) = hex::decode(&key_hex) else { return };
    // La clave del archivo es la del celular que lo subió al relé.
    if short_id(&key) != sender {
        tracing::warn!("Relé: la clave de una jornada no es la del celular que la subió; no se vincula");
        return;
    }
    let payload: Value = file.get("payload").and_then(Value::as_str).and_then(|p| serde_json::from_str(p).ok()).unwrap_or(Value::Null);
    let workday_device = payload.pointer("/source/device_id").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
    let workday_worker = payload.pointer("/worker/id").and_then(Value::as_str).map(str::trim).unwrap_or_default();
    let expected = device.worker_ref.clone().unwrap_or_default();
    if workday_device.is_empty() || vendor_folder(workday_worker).to_lowercase() != vendor_folder(&expected).to_lowercase() {
        audit(
            pool,
            "relay_invited_workday_mismatch",
            AuditOutcome::Failure,
            Some(sender),
            format!("Una jornada de «{}» dice ser de otro trabajador que el de su invitación ({expected}); no se vinculó", device.name),
            None,
        )
        .await;
        return;
    }
    let dto = crate::modules::sales::workday_devices::PairDeviceDto {
        device_id: workday_device,
        public_key: key_hex,
        label: Some(device.name.chars().take(100).collect()),
    };
    if let Err(error) = crate::modules::sales::workday_devices::pair_device(pool, dto).await {
        // Típico: el celular ya estaba vinculado con otra clave. Se deja al flujo normal (revocar y vincular).
        tracing::warn!(error = %error, "Relé: no se pudo vincular la clave de un celular invitado");
    }
}

/// ¿La cadena parece un código de vinculación? (para validar lo pegado en pantallas).
pub fn parse_link_code(text: &str) -> Option<(String, String, String)> {
    let raw = text.trim().strip_prefix(LINK_PREFIX)?;
    let bytes = super::wire::unb64(raw)?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let part = |k: &str| value.get(k).and_then(Value::as_str).map(str::to_string);
    Some((part("u")?, part("c")?, part("w").unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_codigo_de_vinculacion_lleva_url_codigo_y_trabajador() {
        let text = link_code("https://rele.toonkirby01.workers.dev", "7K4M-Q9XD", "Ana Pérez");
        assert!(text.starts_with("CFP1.") && !text.contains(['+', '/', '=', ' ']));
        let json = String::from_utf8(super::super::wire::unb64(&text["CFP1.".len()..]).unwrap()).unwrap();
        assert_eq!(json, r#"{"u":"https://rele.toonkirby01.workers.dev","c":"7K4M-Q9XD","w":"Ana Pérez"}"#);
        assert_eq!(parse_link_code(&text), Some(("https://rele.toonkirby01.workers.dev".into(), "7K4M-Q9XD".into(), "Ana Pérez".into())));
        assert_eq!(parse_link_code("CFP1.no-es-base64!"), None);
        assert_eq!(parse_link_code("7K4M-Q9XD"), None);
    }

    #[test]
    fn lee_la_lista_del_rele_con_o_sin_campos_opcionales() {
        let item = json!({"id": "inv_1", "code_masked": "7K4M-****", "worker_ref": "ana", "worker_name": "Ana", "expires_at": 10, "max_uses": 3, "uses": 1});
        let parsed = parse_invitation(&item).unwrap();
        assert_eq!((parsed.id.as_str(), parsed.uses, parsed.max_uses, parsed.code_masked.as_deref()), ("inv_1", 1, 3, Some("7K4M-****")));
        let minimal = parse_invitation(&json!({"id": "x", "expires_at": 5})).unwrap();
        assert_eq!((minimal.max_uses, minimal.uses, minimal.worker_id), (1, 0, None));
        assert!(parse_invitation(&json!({"expires_at": 5})).is_none());
        // Forma real del relé 1.2.
        let real = parse_invitation(&json!({"id": "c_0123456789abcdef", "worker_ref": "w1", "worker_name": "Ana", "auto_approve": true, "uses_left": 2, "max_uses": 3, "expires_at": 9, "code_hint": "Q9XD"})).unwrap();
        assert_eq!((real.uses, real.max_uses, real.code_masked.as_deref()), (1, 3, Some("****-Q9XD")));
        assert!(invitation_id_ok("inv_1-a") && !invitation_id_ok("../x") && !invitation_id_ok(""));
    }
}
