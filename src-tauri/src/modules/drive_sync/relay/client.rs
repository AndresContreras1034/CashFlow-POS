//! Cliente HTTP del relé: peticiones firmadas (CONTRATO §2), reloj calibrado, tiempos de espera
//! para el arranque en frío, tope diario y retroceso. Usa el cliente bloqueante: se llama desde
//! `blocking(...)`. Nunca registra ni devuelve claves, cuerpos ni códigos.

use std::time::{Duration, Instant};

use chrono::{Local, Utc};
use ed25519_dalek::SigningKey;
use serde_json::Value;

use super::runtime::{self, ReqKind, Refusal, Shared};
use super::wire::{device_id_of, random_nonce, sign_request};
use crate::errors::app_error::AppError;

/// Respuestas más grandes que esto no se leen (un mensaje cabe en ~1 MiB + sobre).
const MAX_REPLY_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelayError {
    Refused(Refusal),
    /// Sin red, DNS, TLS o tiempo agotado.
    Network(String),
    Http { status: u16, code: String, message: String, retry_after: Option<u64>, server_time: Option<i64> },
    /// Respuesta que no es JSON o no trae lo esperado.
    Invalid(String),
}

impl RelayError {
    pub fn code(&self) -> Option<&str> {
        match self {
            Self::Http { code, .. } => Some(code),
            _ => None,
        }
    }

    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Http { status, .. } => Some(*status),
            _ => None,
        }
    }

    /// El relé está caído o saturado (se reintenta con retroceso).
    pub fn is_outage(&self) -> bool {
        match self {
            Self::Network(_) | Self::Invalid(_) => true,
            Self::Http { code, .. } if code == "quota_exhausted" => false,
            Self::Http { status, code, .. } => *status >= 500 || (*status == 429 && code != "daily_quota" && code != "enrollment_locked"),
            Self::Refused(_) => false,
        }
    }

    /// Cuota diaria del relé agotada (contrato 1.1): pausa, no falla.
    pub fn is_quota_pause(&self) -> bool {
        self.code() == Some("quota_exhausted")
    }

    pub fn is_not_found(&self) -> bool {
        self.code() == Some("not_found")
    }
}

impl std::fmt::Display for RelayError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(Refusal::Backoff(s)) => write!(f, "El relé está en pausa por errores; se reintenta en {s} s"),
            Self::Refused(Refusal::TooSoon) => write!(f, "Demasiado pronto para otro sondeo del relé"),
            Self::Refused(Refusal::PollCapReached) => {
                write!(f, "Se alcanzó el tope diario de sondeos del relé ({}); se reanuda mañana", runtime::POLL_CAP_PER_DAY)
            }
            Self::Refused(Refusal::RequestCapReached) => {
                write!(f, "Se alcanzó el tope diario de peticiones al relé ({}); se reanuda mañana", runtime::REQUEST_CAP_PER_DAY)
            }
            Self::Network(m) => write!(f, "No se pudo hablar con el relé: {m}"),
            Self::Invalid(m) => write!(f, "Respuesta no válida del relé: {m}"),
            Self::Http { status, code, message, .. } => match code.as_str() {
                "unknown_device" => write!(f, "El relé no reconoce este PC (¿perdió sus datos?). Vuelve a registrarlo con el código de arranque."),
                "device_revoked" => write!(f, "El relé tiene revocado este PC. Regístralo de nuevo con el código de arranque."),
                "bad_signature" => write!(f, "El relé rechazó la firma de este PC (clave distinta a la registrada)."),
                "code_invalid" | "code_used" | "code_expired" => write!(f, "El código de arranque no es válido, ya se usó o caducó."),
                "office_exists" => write!(f, "Ya hay un PC registrado en este relé. Para registrar otro hace falta el código de arranque."),
                "open_window_closed" => write!(f, "La ventana de alta sin clave de este relé ya terminó. Hace falta el código de arranque."),
                "enrollment_locked" => write!(f, "El relé bloqueó las altas por demasiados intentos fallidos; espera unos minutos."),
                "quota_exhausted" => write!(f, "El relé agotó su cuota diaria y está en pausa; se reanuda solo (a medianoche UTC). Las jornadas esperan en los celulares."),
                "device_limit" => write!(f, "Ese trabajador ya tiene el máximo de celulares activos (3). Revoca uno que no use y vuelve a vincular."),
                "daily_quota" => write!(f, "El celular alcanzó su tope diario de mensajes en el relé."),
                _ => write!(f, "El relé respondió {status} ({code}): {message}"),
            },
        }
    }
}

impl From<RelayError> for AppError {
    fn from(error: RelayError) -> Self {
        match &error {
            RelayError::Http { status, .. } if *status < 500 && !error.is_outage() => AppError::Validation(error.to_string()),
            _ => AppError::Internal(error.to_string()),
        }
    }
}

/// Solo HTTPS. En pruebas también `http://localhost` / `127.0.0.1` (el servidor local del relé).
pub fn valid_base_url(url: &str) -> bool {
    if url.is_empty() || url.contains(char::is_whitespace) || url.ends_with('/') {
        return false;
    }
    let host_of = |rest: &str| rest.split(['/', '?', '#']).next().unwrap_or_default().to_string();
    if let Some(rest) = url.strip_prefix("https://") {
        let host = host_of(rest);
        return !host.is_empty() && !host.contains('@') && host.contains('.');
    }
    #[cfg(test)]
    if let Some(rest) = url.strip_prefix("http://") {
        let host = rest.split(['/', ':']).next().unwrap_or_default();
        return host == "127.0.0.1" || host == "localhost";
    }
    false
}

pub fn normalize_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

#[derive(Debug, Clone)]
pub struct Reply {
    pub json: Value,
}

pub struct RelayClient {
    base: String,
    key: SigningKey,
    pub device_id: String,
    rt: Shared,
    /// Acción explícita del administrador: no espera retroceso.
    user: bool,
}

// A mano: la clave nunca sale en un registro.
impl std::fmt::Debug for RelayClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelayClient").field("base", &self.base).field("key", &"***").finish()
    }
}

impl RelayClient {
    pub fn new(base: &str, key: SigningKey, rt: Shared) -> Result<Self, AppError> {
        let base = normalize_url(base);
        if !valid_base_url(&base) {
            return Err(AppError::validation("La dirección del relé debe empezar por https:// (sin barra final)"));
        }
        let device_id = device_id_of(&key);
        Ok(Self { base, key, device_id, rt, user: false })
    }

    pub fn as_user(mut self) -> Self {
        self.user = true;
        self
    }

    pub fn runtime(&self) -> &Shared {
        &self.rt
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, runtime::Runtime> {
        self.rt.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Una vuelta HTTP, firmada o no. Devuelve (estado, Retry-After, cuerpo).
    fn send(&self, method: &str, target: &str, body: &[u8], signed: bool, offset: i64, timeout: Duration) -> Result<(u16, Option<u64>, Vec<u8>), RelayError> {
        let client = reqwest::blocking::Client::builder()
            .timeout(timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| RelayError::Network("no se pudo preparar la conexión".into()))?;
        let url = format!("{}{target}", self.base);
        let http_method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| RelayError::Invalid("método".into()))?;
        let mut request = client.request(http_method, url);
        if signed {
            let ts = (Utc::now().timestamp() + offset).to_string();
            let nonce = random_nonce();
            let signature = sign_request(&self.key, method, target, body, &ts, &nonce, &self.device_id);
            request = request
                .header("X-Device", &self.device_id)
                .header("X-Ts", ts)
                .header("X-Nonce", nonce)
                .header("X-Sig", signature);
        }
        if !body.is_empty() || method == "POST" || method == "PUT" {
            request = request.header("Content-Type", "application/json").body(body.to_vec());
        }
        let response = request.send().map_err(|e| {
            // El texto del error de reqwest puede traer la URL; solo se resume el tipo.
            RelayError::Network(if e.is_timeout() {
                "se agotó el tiempo de espera".into()
            } else if e.is_connect() {
                "no hay conexión con el servidor".into()
            } else {
                "falló la conexión".into()
            })
        })?;
        let status = response.status().as_u16();
        let retry_after = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
        let bytes = response.bytes().map_err(|_| RelayError::Network("se cortó la respuesta".into()))?;
        if bytes.len() > MAX_REPLY_BYTES {
            return Err(RelayError::Invalid("respuesta demasiado grande".into()));
        }
        Ok((status, retry_after, bytes.to_vec()))
    }

    fn parse(status: u16, retry_after: Option<u64>, bytes: &[u8]) -> Result<Reply, RelayError> {
        let json: Value = serde_json::from_slice(bytes).map_err(|_| {
            if status >= 500 {
                RelayError::Http { status, code: "internal".into(), message: "error del servidor".into(), retry_after, server_time: None }
            } else {
                RelayError::Invalid("no es JSON".into())
            }
        })?;
        if (200..300).contains(&status) {
            return Ok(Reply { json });
        }
        let error = json.get("error");
        Err(RelayError::Http {
            status,
            code: error.and_then(|e| e.get("code")).and_then(Value::as_str).unwrap_or("unknown").to_string(),
            message: error.and_then(|e| e.get("message")).and_then(Value::as_str).unwrap_or_default().chars().take(200).collect(),
            retry_after: retry_after.or_else(|| error.and_then(|e| e.get("retry_after")).and_then(Value::as_u64)),
            server_time: error.and_then(|e| e.get("server_time")).and_then(Value::as_i64),
        })
    }

    fn account(&self, outcome: &Result<Reply, RelayError>) {
        let mut rt = self.lock();
        match outcome {
            Ok(_) => rt.on_success(Instant::now(), Utc::now()),
            Err(RelayError::Http { retry_after, code, .. }) if code == "quota_exhausted" => {
                rt.on_pause(Instant::now(), retry_after.unwrap_or(3600), Utc::now().timestamp(), runtime::jitter());
            }
            Err(error) if error.is_outage() => {
                let retry_after = match error {
                    RelayError::Http { retry_after, .. } => *retry_after,
                    _ => None,
                };
                rt.on_outage(Instant::now(), error.to_string(), retry_after, runtime::jitter());
            }
            Err(error @ RelayError::Http { code, .. }) if matches!(code.as_str(), "unknown_device" | "device_revoked" | "bad_signature") => {
                rt.on_rejected(Instant::now(), code, error.to_string());
            }
            // Un 4xx definitivo (no existe, formato) no dice nada de la salud del relé.
            Err(_) => rt.on_success(Instant::now(), Utc::now()),
        }
    }

    /// Petición firmada. Una sola recalibración del reloj si el relé dice `clock_skew`.
    pub fn call(&self, method: &str, target: &str, body: Option<&[u8]>, kind: ReqKind) -> Result<Reply, RelayError> {
        self.call_inner(method, target, body.unwrap_or_default(), kind, true)
    }

    /// Sin firma (`/healthz`).
    pub fn call_public(&self, target: &str) -> Result<Reply, RelayError> {
        self.call_inner("GET", target, &[], ReqKind::Other, false)
    }

    fn call_inner(&self, method: &str, target: &str, body: &[u8], kind: ReqKind, signed: bool) -> Result<Reply, RelayError> {
        let mut recalibrated = false;
        loop {
            let (timeout, offset) = {
                let mut rt = self.lock();
                rt.allow(kind, Instant::now(), Local::now().date_naive(), self.user).map_err(RelayError::Refused)?;
                (rt.timeout(Instant::now()), rt.clock_offset)
            };
            let outcome = self
                .send(method, target, body, signed, offset, timeout)
                .and_then(|(status, retry_after, bytes)| Self::parse(status, retry_after, &bytes));
            if let Err(RelayError::Http { code, server_time: Some(server), .. }) = &outcome {
                if code == "clock_skew" && !recalibrated {
                    recalibrated = true;
                    self.lock().clock_offset = server - Utc::now().timestamp();
                    continue;
                }
            }
            self.account(&outcome);
            return outcome;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solo_https_y_sin_barra_final() {
        assert!(valid_base_url("https://rele-abc.onrender.com"));
        assert!(!valid_base_url("http://rele-abc.onrender.com"));
        assert!(!valid_base_url("https://rele-abc.onrender.com/"));
        assert!(!valid_base_url("ftp://rele.onrender.com"));
        assert!(!valid_base_url("https://"));
        assert!(!valid_base_url("https://usuario@rele.onrender.com"));
        assert!(!valid_base_url("https://rele onrender.com"));
        assert!(!valid_base_url("javascript:alert(1)"));
        assert!(!valid_base_url(""));
        // En pruebas, el servidor local del relé.
        assert!(valid_base_url("http://127.0.0.1:8099"));
        assert!(valid_base_url("http://localhost:3000"));
        assert!(!valid_base_url("http://127.0.0.1.evil.com"));
        assert_eq!(normalize_url("  https://x.onrender.com/ "), "https://x.onrender.com");
    }

    #[test]
    fn clasifica_las_fallas() {
        let http = |status, code: &str| RelayError::Http { status, code: code.into(), message: String::new(), retry_after: None, server_time: None };
        assert!(RelayError::Network("x".into()).is_outage());
        assert!(http(503, "store_unavailable").is_outage());
        assert!(http(429, "rate_limited").is_outage());
        assert!(!http(429, "daily_quota").is_outage());
        assert!(!http(503, "quota_exhausted").is_outage() && http(503, "quota_exhausted").is_quota_pause());
        assert!(!http(404, "not_found").is_outage());
        assert!(!http(403, "device_revoked").is_outage());
        assert!(http(404, "not_found").is_not_found());
        assert!(http(401, "unknown_device").to_string().contains("código de arranque"));
        // Los mensajes no incluyen cuerpos ni claves.
        assert!(!http(400, "bad_request").to_string().contains("body"));
    }
}
