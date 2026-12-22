//! Configuración y administración del relé desde el PC: transporte elegido, alta del PC con el
//! código de arranque, códigos de alta de celulares, revocación, rotación de claves, prueba de
//! conexión y alertas. La clave vive solo en el Administrador de credenciales (`secrets`).

use std::sync::Arc;
use std::time::Instant;

use chrono::{DateTime, Local, NaiveDate, Utc};
use ed25519_dalek::SigningKey;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;

use super::client::{normalize_url, valid_base_url, RelayClient, RelayError};
use super::envelope;
use super::runtime::{self, DeviceInfo, ReqKind, StoreInfo, POLL_CAP_PER_DAY, WARN_PERCENT};
use super::secrets::{Keys, SecretStore};
use super::wire::{b64, rotation_proof, signing_key};
use crate::errors::app_error::AppError;
use crate::modules::audit::models::AuditOutcome;
use crate::modules::drive_sync::service::audit;
use crate::modules::drive_sync::transport::blocking;

pub const OFFICE_NAME: &str = "Oficina (PC)";
/// Prefijo de los destinos de publicación del relé en `drive_publish_targets`.
pub const TARGET_PREFIX: &str = "relay:";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Drive,
    Relay,
    Both,
}

impl Mode {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "drive" => Some(Self::Drive),
            "relay" => Some(Self::Relay),
            "both" => Some(Self::Both),
            _ => None,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Drive => "drive",
            Self::Relay => "relay",
            Self::Both => "both",
        }
    }
    pub fn uses_drive(self) -> bool {
        matches!(self, Self::Drive | Self::Both)
    }
    pub fn uses_relay(self) -> bool {
        matches!(self, Self::Relay | Self::Both)
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Row {
    pub transport_mode: String,
    pub relay_url: Option<String>,
    pub relay_device_id: Option<String>,
    pub relay_since: i64,
    pub relay_store_epoch: Option<String>,
    pub relay_epoch_alert: bool,
    pub relay_last_ok_at: Option<DateTime<Utc>>,
    pub relay_last_error: Option<String>,
    pub relay_fail_streak: i32,
    pub relay_poll_day: Option<NaiveDate>,
    pub relay_poll_count: i32,
    pub relay_request_count: i32,
    pub relay_store_kind: Option<String>,
    pub relay_store_expires_at: Option<i64>,
    pub relay_status_at: Option<DateTime<Utc>>,
    pub relay_paused_until: Option<i64>,
}

impl Row {
    pub fn mode(&self) -> Mode {
        Mode::parse(&self.transport_mode).unwrap_or(Mode::Drive)
    }
    pub fn enrolled(&self) -> bool {
        self.relay_url.is_some() && self.relay_device_id.is_some()
    }
}

pub async fn settings(pool: &PgPool) -> Result<Row, AppError> {
    Ok(sqlx::query_as(
        "SELECT transport_mode, relay_url, relay_device_id, relay_since, relay_store_epoch, relay_epoch_alert,
                relay_last_ok_at, relay_last_error, relay_fail_streak, relay_poll_day, relay_poll_count,
                relay_request_count, relay_store_kind, relay_store_expires_at, relay_status_at, relay_paused_until
         FROM drive_sync_settings WHERE id = 1",
    )
    .fetch_one(pool)
    .await?)
}

pub async fn mode(pool: &PgPool) -> Result<Mode, AppError> {
    Ok(settings(pool).await?.mode())
}

/// ¿Se usa el relé hoy (modo con relé y PC registrado)?
pub async fn relay_active(pool: &PgPool) -> Result<bool, AppError> {
    let row = settings(pool).await?;
    Ok(row.mode().uses_relay() && row.enrolled())
}

/// ¿Se usa Drive hoy (modo con Drive y dirección guardada)?
pub async fn drive_active(pool: &PgPool) -> Result<bool, AppError> {
    let row = settings(pool).await?;
    Ok(row.mode().uses_drive() && crate::modules::drive_sync::remote_config::stored_url(pool).await?.is_some())
}

fn lock_rt() -> std::sync::MutexGuard<'static, runtime::Runtime> {
    static GLOBAL: std::sync::OnceLock<runtime::Shared> = std::sync::OnceLock::new();
    let shared: &'static runtime::Shared = GLOBAL.get_or_init(runtime::global);
    shared.lock().unwrap_or_else(|p| p.into_inner())
}

/// Carga el estado en memoria desde la base (una vez por proceso).
pub async fn load_runtime(pool: &PgPool) -> Result<(), AppError> {
    let row = settings(pool).await?;
    let mut rt = lock_rt();
    if rt.loaded {
        return Ok(());
    }
    rt.loaded = true;
    rt.since = row.relay_since;
    rt.server_epoch_seen = row.relay_store_epoch.clone();
    rt.restore_counters(row.relay_poll_day, row.relay_poll_count.max(0) as u32, row.relay_request_count.max(0) as u32, Local::now().date_naive());
    Ok(())
}

/// Vuelca a la base lo que se supo en este ciclo (contadores, época, último error…).
pub async fn persist(pool: &PgPool) {
    let (since, epoch, ok_at, error, streak, polls, requests, store, status_known, paused) = {
        let rt = lock_rt();
        (
            rt.since,
            rt.server_epoch_seen.clone(),
            rt.last_ok_at,
            rt.last_error.clone(),
            rt.fail_streak,
            rt.polls_today(),
            rt.requests_today(),
            rt.store.clone(),
            rt.status_at.is_some(),
            rt.paused_until_ts,
        )
    };
    let result = sqlx::query(
        "UPDATE drive_sync_settings SET
            relay_since = $1, relay_store_epoch = COALESCE($2, relay_store_epoch),
            relay_last_ok_at = COALESCE($3, relay_last_ok_at), relay_last_error = $4,
            relay_fail_streak = $5, relay_poll_day = $6, relay_poll_count = $7, relay_request_count = $8,
            relay_store_kind = COALESCE($9, relay_store_kind),
            relay_store_expires_at = CASE WHEN $10 THEN $11 ELSE relay_store_expires_at END,
            relay_status_at = CASE WHEN $10 THEN NOW() ELSE relay_status_at END,
            relay_paused_until = $12
         WHERE id = 1",
    )
    .bind(since)
    .bind(epoch)
    .bind(ok_at)
    .bind(error)
    .bind(streak as i32)
    .bind(Local::now().date_naive())
    .bind(polls as i32)
    .bind(requests as i32)
    .bind(store.as_ref().map(|s| s.kind.clone()))
    .bind(status_known)
    .bind(store.as_ref().and_then(|s| s.expires_at))
    .bind(paused)
    .execute(pool)
    .await;
    if let Err(e) = result {
        tracing::warn!(error = %e, "No se pudo guardar el estado del relé");
    }
}

/// Cliente y claves listos para hablar con el relé; `None` si el PC aún no está registrado.
pub struct Session {
    pub client: RelayClient,
    pub keys: Keys,
}

pub async fn session(pool: &PgPool, store: &dyn SecretStore, user: bool) -> Result<Option<Session>, AppError> {
    let row = settings(pool).await?;
    let (Some(url), Some(device)) = (&row.relay_url, &row.relay_device_id) else { return Ok(None) };
    let keys = Keys::load(store)?
        .ok_or_else(|| AppError::validation("Falta la clave de este PC para el relé. Quita la conexión y vuelve a registrarla."))?;
    let client = RelayClient::new(url, signing_key(&keys.ed), runtime::global())?;
    if &client.device_id != device {
        return Err(AppError::validation("La clave guardada no corresponde al PC registrado en el relé. Registra el PC de nuevo."));
    }
    Ok(Some(Session { client: if user { client.as_user() } else { client }, keys }))
}

// ---------------------------------------------------------------------------------------------
// Alertas
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RelayAlert {
    pub code: String,
    /// `critical` (rojo) o `warning` (amarillo).
    pub level: String,
    pub message: String,
}

fn alert(code: &str, level: &str, message: impl Into<String>) -> RelayAlert {
    RelayAlert { code: code.into(), level: level.into(), message: message.into() }
}

/// Alertas visibles para el administrador. Pura: se prueba sin red ni base.
pub fn compute_alerts(row: &Row, now: DateTime<Utc>) -> Vec<RelayAlert> {
    let mut alerts = Vec::new();
    if !row.mode().uses_relay() || !row.enrolled() {
        return alerts;
    }
    if row.relay_epoch_alert {
        alerts.push(alert(
            "epoch_changed",
            "critical",
            "El relé perdió datos o se reinició (su base es otra). Se vuelve a publicar la agenda y la configuración a los celulares; los celulares reenvían lo que no vieron confirmado. Avísales que revisen la sincronización.",
        ));
    }
    if row.relay_store_kind.as_deref() == Some("memory") {
        alerts.push(alert(
            "store_memory",
            "critical",
            "El relé guarda todo solo en memoria: se olvida con cada reinicio. Configura su base de datos antes de usarlo en serio.",
        ));
    }
    if let Some(expires) = row.relay_store_expires_at {
        let days = (expires - now.timestamp()).div_euclid(86_400);
        if expires <= now.timestamp() {
            alerts.push(alert("store_expired", "critical", "La base del relé ya caducó: se perderán los datos. Crea una base nueva."));
        } else if days < 7 {
            let level = if days <= 2 { "critical" } else { "warning" };
            alerts.push(alert(
                "store_expiring",
                level,
                format!("La base del relé caduca en {days} día(s). Renueva o migra la base antes de esa fecha."),
            ));
        }
    }
    if let Some(until) = row.relay_paused_until.filter(|until| *until > now.timestamp()) {
        alerts.push(alert(
            "relay_paused",
            "warning",
            format!("El relé agotó su cuota diaria y está en pausa hasta {} (hora de este PC). Las jornadas esperan en los celulares y no se pierde nada; no es una falla.",
                DateTime::<Utc>::from_timestamp(until, 0).unwrap_or(now).with_timezone(&Local).format("%H:%M")),
        ));
    }
    if row.relay_fail_streak >= 3 {
        let long = row.relay_fail_streak >= 6 || row.relay_last_ok_at.is_none_or(|at| now.signed_duration_since(at) > chrono::Duration::hours(1));
        alerts.push(alert(
            "unreachable",
            if long { "critical" } else { "warning" },
            format!(
                "El relé no responde ({} intento(s) seguidos){}. Las jornadas esperan en los celulares; se reintenta solo.",
                row.relay_fail_streak,
                row.relay_last_error.as_deref().map(|e| format!(": {e}")).unwrap_or_default()
            ),
        ));
    }
    if let Some(error) = row.relay_last_error.as_deref().filter(|e| e.contains("no reconoce") || e.contains("revocado") || e.contains("firma de este PC")) {
        alerts.push(alert("pc_rejected", "critical", error.to_string()));
    }
    let today_polls = if row.relay_poll_day == Some(now.with_timezone(&Local).date_naive()) { row.relay_poll_count.max(0) as u32 } else { 0 };
    if today_polls >= POLL_CAP_PER_DAY {
        alerts.push(alert(
            "quota_reached",
            "critical",
            format!("Se alcanzó el tope de {POLL_CAP_PER_DAY} sondeos del día: el PC no revisa el relé hasta mañana. Los celulares siguen enviando; Drive no se afecta."),
        ));
    } else if today_polls * 100 >= POLL_CAP_PER_DAY * WARN_PERCENT {
        alerts.push(alert(
            "quota_70",
            "warning",
            format!("Llevas {today_polls} de {POLL_CAP_PER_DAY} sondeos del día ({}%). El tope protege las horas gratis de la base del relé.", today_polls * 100 / POLL_CAP_PER_DAY),
        ));
    }
    alerts
}

// ---------------------------------------------------------------------------------------------
// Estado para la pantalla
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayStatus {
    /// `drive`, `relay` o `both`.
    pub mode: String,
    pub url: Option<String>,
    /// El PC ya está registrado en el relé. La clave nunca se devuelve.
    pub enrolled: bool,
    pub device_id: Option<String>,
    pub last_ok_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub polls_today: i32,
    pub poll_cap: u32,
    pub store_kind: Option<String>,
    pub store_epoch: Option<String>,
    pub store_expires_at: Option<i64>,
    pub alerts: Vec<RelayAlert>,
}

pub fn status_of(row: Row, now: DateTime<Utc>) -> RelayStatus {
    let today = now.with_timezone(&Local).date_naive();
    let alerts = compute_alerts(&row, now);
    RelayStatus {
        mode: row.mode().as_str().into(),
        enrolled: row.enrolled(),
        device_id: row.relay_device_id,
        last_ok_at: row.relay_last_ok_at,
        last_error: row.relay_last_error,
        polls_today: if row.relay_poll_day == Some(today) { row.relay_poll_count } else { 0 },
        poll_cap: POLL_CAP_PER_DAY,
        store_kind: row.relay_store_kind,
        store_epoch: row.relay_store_epoch,
        store_expires_at: row.relay_store_expires_at,
        url: row.relay_url,
        alerts,
    }
}

pub async fn status(pool: &PgPool) -> Result<RelayStatus, AppError> {
    Ok(status_of(settings(pool).await?, Utc::now()))
}

// ---------------------------------------------------------------------------------------------
// Acciones del administrador
// ---------------------------------------------------------------------------------------------

fn parse_store(json: &Value) -> Option<StoreInfo> {
    Some(StoreInfo {
        kind: json.get("store_kind")?.as_str()?.to_string(),
        epoch: json.get("store_epoch")?.as_str()?.to_string(),
        expires_at: json.get("store_expires_at").and_then(Value::as_i64),
    })
}

/// Consulta `GET /v1/status` y anota época, tipo y caducidad en el estado en memoria.
/// Devuelve `true` si la época cambió.
pub fn refresh_status(client: &RelayClient) -> Result<bool, RelayError> {
    let reply = client.call("GET", "/v1/status", None, ReqKind::Other)?;
    let info = parse_store(&reply.json).ok_or_else(|| RelayError::Invalid("el estado no trae la época".into()))?;
    let max_body = reply.json.get("limits").and_then(|l| l.get("max_body_bytes")).and_then(Value::as_u64);
    let mut rt = client.runtime().lock().unwrap_or_else(|p| p.into_inner());
    rt.max_body_bytes = max_body;
    Ok(rt.on_status(Instant::now(), info))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayTest {
    pub reachable: bool,
    pub millis: u64,
    /// Segundos de diferencia entre el reloj del relé y el de este PC.
    pub clock_diff_seconds: Option<i64>,
    pub enrolled: bool,
    pub store_kind: Option<String>,
    pub message: String,
}

/// Prueba: despierta el relé (`/healthz`) y, si el PC está registrado, consulta su estado.
pub async fn test_connection(pool: &PgPool, store: Arc<dyn SecretStore>, url: Option<String>) -> Result<RelayTest, AppError> {
    load_runtime(pool).await?;
    let row = settings(pool).await?;
    let target = normalize_url(&url.filter(|u| !u.trim().is_empty()).or(row.relay_url.clone()).unwrap_or_default());
    if !valid_base_url(&target) {
        return Err(AppError::validation("La dirección del relé debe empezar por https:// (sin barra final)"));
    }
    let same_as_saved = row.relay_url.as_deref() == Some(target.as_str());
    let session = if same_as_saved { session(pool, &*store, true).await? } else { None };
    let probe = RelayClient::new(&target, SigningKey::from_bytes(&[7u8; 32]), runtime::global())?.as_user();
    let started = Instant::now();
    let outcome = blocking(move || {
        let health = probe.call_public("/healthz")?;
        let server_time = health.json.get("server_time").and_then(Value::as_i64);
        let mut store_kind = None;
        let mut changed = false;
        if let Some(session) = &session {
            changed = refresh_status(&session.client)?;
            store_kind = session.client.runtime().lock().unwrap_or_else(|p| p.into_inner()).store.as_ref().map(|s| s.kind.clone());
        }
        Ok((server_time, store_kind, session.is_some(), changed))
    })
    .await;
    let millis = started.elapsed().as_millis() as u64;
    match outcome {
        Ok((server_time, store_kind, enrolled, changed)) => {
            if changed {
                super::sync::on_epoch_changed(pool).await;
            }
            persist(pool).await;
            let diff = server_time.map(|s| s - Utc::now().timestamp());
            let mut message = format!("El relé responde ({millis} ms).");
            if let Some(d) = diff.filter(|d| d.abs() > 120) {
                message.push_str(&format!(" El reloj de este PC difiere {d} s del relé; la app lo corrige sola al firmar, pero conviene ajustar la hora de Windows."));
            }
            if !enrolled {
                message.push_str(" Este PC aún no está registrado en el relé.");
            }
            Ok(RelayTest { reachable: true, millis, clock_diff_seconds: diff, enrolled, store_kind, message })
        }
        Err(error) => Ok(RelayTest { reachable: false, millis, clock_diff_seconds: None, enrolled: false, store_kind: None, message: error.to_string() }),
    }
}

fn reset_runtime() {
    let mut rt = lock_rt();
    rt.since = 0;
    rt.candidate_since = None;
    rt.server_epoch_seen = None;
    rt.store = None;
    rt.status_at = None;
    rt.epoch_changed = false;
    rt.fail_streak = 0;
    rt.rejected = None;
    rt.last_error = None;
    rt.devices.clear();
}

/// Guarda la dirección del relé. Otra dirección = otro relé: lo registrado del anterior se olvida
/// y el transporte vuelve a Drive.
pub async fn save_url(pool: &PgPool, url: &str) -> Result<RelayStatus, AppError> {
    let url = normalize_url(url);
    if !valid_base_url(&url) {
        return Err(AppError::validation("La dirección del relé debe empezar por https:// (sin barra final)"));
    }
    let row = settings(pool).await?;
    if row.relay_url.as_deref() != Some(url.as_str()) {
        sqlx::query(
            "UPDATE drive_sync_settings SET relay_url = $1, relay_device_id = NULL, relay_since = 0, relay_store_epoch = NULL,
                relay_epoch_alert = FALSE, relay_fail_streak = 0, relay_last_error = NULL, relay_store_kind = NULL,
                relay_store_expires_at = NULL, transport_mode = 'drive' WHERE id = 1",
        )
        .bind(&url)
        .execute(pool)
        .await?;
        reset_runtime();
    }
    status(pool).await
}

/// Registra este PC en el relé con el código de arranque (solo la primera vez, o para recuperar
/// el acceso si se perdió la clave). El código no se guarda en ningún sitio.
pub async fn enroll(pool: &PgPool, store: Arc<dyn SecretStore>, url: String, bootstrap_code: String) -> Result<RelayStatus, AppError> {
    let url = normalize_url(&url);
    if !valid_base_url(&url) {
        return Err(AppError::validation("La dirección del relé debe empezar por https:// (sin barra final)"));
    }
    let code = bootstrap_code.trim().to_string();
    if code.is_empty() {
        return Err(AppError::validation("Escribe el código de arranque del relé"));
    }
    load_runtime(pool).await?;
    // Las claves se guardan ANTES de pedir el alta: si la respuesta se pierde, no se pierde la clave.
    let keys = match Keys::load(&*store)? {
        Some(keys) => keys,
        None => {
            let keys = Keys::generate();
            keys.save(&*store)?;
            keys
        }
    };
    let key = signing_key(&keys.ed);
    let public_key = key.verifying_key().to_bytes();
    let client = RelayClient::new(&url, key, runtime::global())?.as_user();
    let body = json!({
        "code": code,
        "role": "office",
        "name": OFFICE_NAME,
        "public_key": b64(&public_key),
        "enc_public_key": b64(&envelope::public_of(&keys.current_x())),
    })
    .to_string()
    .into_bytes();
    let (device_id, epoch) = blocking(move || match client.call("POST", "/v1/devices", Some(&body), ReqKind::Other) {
        Ok(reply) => {
            let device = reply.json.get("device_id").and_then(Value::as_str).unwrap_or(&client.device_id).to_string();
            let epoch = reply.json.get("store_epoch").and_then(Value::as_str).map(str::to_string);
            Ok((device, epoch))
        }
        // Ya estaba registrado con esta misma clave: se confirma consultando el estado.
        Err(error) if error.code() == Some("device_exists") => {
            refresh_status(&client)?;
            let epoch = client.runtime().lock().unwrap_or_else(|p| p.into_inner()).store.as_ref().map(|s| s.epoch.clone());
            Ok((client.device_id.clone(), epoch))
        }
        Err(error) => Err(AppError::from(error)),
    })
    .await?;
    sqlx::query(
        "UPDATE drive_sync_settings SET relay_url = $1, relay_device_id = $2, relay_store_epoch = $3, relay_epoch_alert = FALSE,
            relay_since = 0, relay_fail_streak = 0, relay_last_error = NULL WHERE id = 1",
    )
    .bind(&url)
    .bind(&device_id)
    .bind(&epoch)
    .execute(pool)
    .await?;
    {
        let mut rt = lock_rt();
        rt.since = 0;
        rt.candidate_since = None;
        rt.server_epoch_seen = epoch;
        rt.fail_streak = 0;
        rt.rejected = None;
        rt.last_error = None;
        rt.epoch_changed = false;
    }
    audit(pool, "relay_enroll", AuditOutcome::Success, Some(device_id), "PC registrado en el relé".into(), None).await;
    status(pool).await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuedCode {
    /// Se muestra una sola vez al administrador; no se guarda ni se registra.
    pub code: String,
    pub expires_at: i64,
    pub ttl_seconds: i64,
}

impl IssuedCode {
    fn parse(json: &Value) -> Option<Self> {
        Some(Self {
            code: json.get("code")?.as_str()?.to_string(),
            expires_at: json.get("expires_at")?.as_i64()?,
            ttl_seconds: json.get("ttl_seconds").and_then(Value::as_i64).unwrap_or(600),
        })
    }
}

async fn require_session(pool: &PgPool, store: &dyn SecretStore) -> Result<Session, AppError> {
    load_runtime(pool).await?;
    session(pool, store, true).await?.ok_or_else(|| AppError::validation("Primero registra este PC en el relé"))
}

pub async fn issue_code(pool: &PgPool, store: Arc<dyn SecretStore>, label: Option<String>, ttl_seconds: Option<u32>) -> Result<IssuedCode, AppError> {
    let session = require_session(pool, &*store).await?;
    let label: Option<String> = label.map(|l| l.trim().chars().take(60).collect::<String>()).filter(|l| !l.is_empty());
    let ttl = ttl_seconds.unwrap_or(600).clamp(60, 900);
    let body = json!({ "ttl_seconds": ttl, "label": label }).to_string().into_bytes();
    let reply = blocking(move || Ok(session.client.call("POST", "/v1/enrollment-codes", Some(&body), ReqKind::Other)?)).await?;
    let issued = IssuedCode::parse(&reply.json).ok_or_else(|| AppError::internal("El relé no devolvió el código de alta"))?;
    // El código NO va al registro ni a la auditoría: solo que se emitió y para quién.
    audit(
        pool,
        "relay_code_issued",
        AuditOutcome::Success,
        None,
        format!("Código de alta de celular emitido{}", label.map(|l| format!(" para «{l}»")).unwrap_or_default()),
        None,
    )
    .await;
    Ok(issued)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RelayPhone {
    pub device_id: String,
    pub name: String,
    pub worker_ref: Option<String>,
    pub status: String,
    pub last_seen_at: Option<i64>,
    pub encrypted: bool,
}

pub fn parse_devices(json: &Value) -> Vec<DeviceInfo> {
    json.get("items")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    Some(DeviceInfo {
                        device_id: item.get("device_id")?.as_str()?.to_string(),
                        name: item.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
                        worker_ref: item.get("worker_ref").and_then(Value::as_str).map(str::to_string).filter(|w| !w.trim().is_empty()),
                        role: item.get("role").and_then(Value::as_str).unwrap_or("mobile").to_string(),
                        status: item.get("status").and_then(Value::as_str).unwrap_or("active").to_string(),
                        enc_public_key: item.get("enc_public_key").and_then(Value::as_str).map(str::to_string),
                        last_seen_at: item.get("last_seen_at").and_then(Value::as_i64),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `GET /v1/devices` y refresco del caché.
pub fn fetch_devices(client: &RelayClient) -> Result<Vec<DeviceInfo>, RelayError> {
    let reply = client.call("GET", "/v1/devices", None, ReqKind::Other)?;
    let devices = parse_devices(&reply.json);
    client.runtime().lock().unwrap_or_else(|p| p.into_inner()).set_devices(Instant::now(), devices.clone());
    Ok(devices)
}

fn to_phones(devices: Vec<DeviceInfo>) -> Vec<RelayPhone> {
    devices
        .into_iter()
        .filter(|d| d.role == "mobile")
        .map(|d| RelayPhone { encrypted: d.enc_public_key.is_some(), device_id: d.device_id, name: d.name, worker_ref: d.worker_ref, status: d.status, last_seen_at: d.last_seen_at })
        .collect()
}

pub async fn phones(pool: &PgPool, store: Arc<dyn SecretStore>) -> Result<Vec<RelayPhone>, AppError> {
    let session = require_session(pool, &*store).await?;
    let devices = blocking(move || Ok(fetch_devices(&session.client)?)).await?;
    Ok(to_phones(devices))
}

pub async fn revoke(pool: &PgPool, store: Arc<dyn SecretStore>, device_id: String) -> Result<Vec<RelayPhone>, AppError> {
    if device_id.is_empty() || device_id.len() > 64 || !device_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::validation("Celular no válido"));
    }
    let session = require_session(pool, &*store).await?;
    let target = format!("/v1/devices/{device_id}/revoke");
    let devices = blocking(move || {
        session.client.call("POST", &target, Some(b"{}"), ReqKind::Other)?;
        Ok(fetch_devices(&session.client)?)
    })
    .await?;
    audit(pool, "relay_device_revoked", AuditOutcome::Success, Some(device_id), "Celular revocado en el relé".into(), None).await;
    Ok(to_phones(devices))
}

/// Rota las claves del PC (Ed25519 y X25519). Las nuevas se guardan antes de pedir el cambio.
pub async fn rotate(pool: &PgPool, store: Arc<dyn SecretStore>) -> Result<RelayStatus, AppError> {
    let mut session = require_session(pool, &*store).await?;
    let (new_ed, new_x) = session.keys.begin_rotation(&*store)?;
    let new_key = signing_key(&new_ed);
    let new_id = super::wire::device_id_of(&new_key);
    let old_id = session.client.device_id.clone();
    let body = json!({
        "new_public_key": b64(new_key.verifying_key().as_bytes()),
        "new_enc_public_key": b64(&envelope::public_of(&new_x)),
        "proof": rotation_proof(&new_key, &old_id, &new_id),
    })
    .to_string()
    .into_bytes();
    let client = RelayClient::new(&session_url(pool).await?, signing_key(&session.keys.ed), runtime::global())?.as_user();
    let outcome = blocking(move || Ok(client.call("POST", "/v1/devices/rotate", Some(&body), ReqKind::Other)?)).await;
    match outcome {
        Ok(_) => {
            session.keys.commit_rotation(&*store)?;
            sqlx::query("UPDATE drive_sync_settings SET relay_device_id = $1 WHERE id = 1").bind(&new_id).execute(pool).await?;
            audit(pool, "relay_rotate", AuditOutcome::Success, Some(new_id), "Claves del PC rotadas en el relé".into(), None).await;
            status(pool).await
        }
        Err(error) => {
            // Un rechazo definitivo (4xx) descarta las claves pendientes. Si falló por la red no
            // sabemos si el relé aplicó el cambio: quedan guardadas hasta el siguiente intento.
            if matches!(&error, AppError::Validation(_)) {
                session.keys.abort_rotation(&*store)?;
            }
            Err(error)
        }
    }
}

async fn session_url(pool: &PgPool) -> Result<String, AppError> {
    settings(pool).await?.relay_url.ok_or_else(|| AppError::validation("Primero registra este PC en el relé"))
}

pub async fn set_mode(pool: &PgPool, new_mode: Mode) -> Result<RelayStatus, AppError> {
    let row = settings(pool).await?;
    if new_mode.uses_relay() && !row.enrolled() {
        return Err(AppError::validation("Primero guarda la dirección del relé y registra este PC con el código de arranque"));
    }
    let drive_saved = crate::modules::drive_sync::remote_config::stored_url(pool).await?.is_some();
    if new_mode == Mode::Both && !drive_saved {
        return Err(AppError::validation("Para usar ambos transportes configura también Google Drive"));
    }
    let enabling_relay = new_mode.uses_relay() && !row.mode().uses_relay();
    sqlx::query("UPDATE drive_sync_settings SET transport_mode = $1, relay_since = CASE WHEN $2 THEN 0 ELSE relay_since END WHERE id = 1")
        .bind(new_mode.as_str())
        .bind(enabling_relay)
        .execute(pool)
        .await?;
    if enabling_relay {
        // Al activar el relé se vuelve a ver toda la cola: lo que quedó sin confirmar reaparece.
        {
            let mut rt = lock_rt();
            rt.since = 0;
            rt.candidate_since = None;
        }
        // Como con Drive: por un canal en internet se exige la firma de las jornadas.
        crate::modules::sales::workday_devices::set_require_signature(pool, true).await?;
    }
    audit(pool, "relay_mode", AuditOutcome::Success, None, format!("Transporte de sincronización: {}", new_mode.as_str()), None).await;
    if new_mode.uses_relay() {
        crate::modules::drive_sync::publish::request_publish(pool, "cambio de transporte").await;
    }
    status(pool).await
}

pub async fn dismiss_epoch_alert(pool: &PgPool) -> Result<RelayStatus, AppError> {
    sqlx::query("UPDATE drive_sync_settings SET relay_epoch_alert = FALSE WHERE id = 1").execute(pool).await?;
    status(pool).await
}

/// Quita la conexión con el relé: dirección, registro y claves. Vuelve a Drive.
pub async fn clear(pool: &PgPool, store: Arc<dyn SecretStore>) -> Result<RelayStatus, AppError> {
    store.delete()?;
    sqlx::query(
        "UPDATE drive_sync_settings SET transport_mode = 'drive', relay_url = NULL, relay_device_id = NULL, relay_since = 0,
            relay_store_epoch = NULL, relay_epoch_alert = FALSE, relay_last_ok_at = NULL, relay_last_error = NULL,
            relay_fail_streak = 0, relay_store_kind = NULL, relay_store_expires_at = NULL, relay_status_at = NULL WHERE id = 1",
    )
    .execute(pool)
    .await?;
    sqlx::query("DELETE FROM drive_publish_targets WHERE target LIKE 'relay:%'").execute(pool).await?;
    reset_runtime();
    audit(pool, "relay_clear", AuditOutcome::Success, None, "Conexión con el relé quitada".into(), None).await;
    status(pool).await
}
