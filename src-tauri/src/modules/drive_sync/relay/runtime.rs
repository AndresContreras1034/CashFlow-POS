//! Estado en memoria del relé: tope diario de peticiones, retroceso exponencial, reloj calibrado,
//! cursor de sondeo y lo último que dijo `GET /v1/status`. Es puro (recibe `Instant`/fecha), así
//! que se prueba sin red ni reloj. Se vuelca a la base (`drive_sync_settings`) tras cada ciclo.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, Utc};

/// Sondeos (`GET /v1/pending`) por día. Contrato §7.10: 30 s en línea = 2 880.
pub const POLL_CAP_PER_DAY: u32 = 2880;
/// Techo de seguridad para TODAS las peticiones del día (sondeos, descargas, acks, publicaciones).
pub const REQUEST_CAP_PER_DAY: u32 = 6000;
/// Porcentaje del tope diario a partir del cual se avisa.
pub const WARN_PERCENT: u32 = 70;
/// Separación mínima entre dos sondeos automáticos.
pub const MIN_POLL_GAP: Duration = Duration::from_secs(10);
/// Retroceso máximo tras errores (CONTRATO §3).
pub const MAX_BACKOFF: Duration = Duration::from_secs(300);
/// Cada cuánto se consulta `GET /v1/status` (época, tipo de almacén, caducidad).
pub const STATUS_EVERY: Duration = Duration::from_secs(600);
/// Si hubo éxito hace menos de esto, el relé está despierto: tiempo de espera normal.
pub const WARM_FOR: Duration = Duration::from_secs(10 * 60);
pub const TIMEOUT_COLD: Duration = Duration::from_secs(90);
pub const TIMEOUT_WARM: Duration = Duration::from_secs(30);
const BODY_CACHE_MAX: usize = 24;
/// H-03: un mensaje que no se pudo abrir se vuelve a pedir al relé cada tanto (no en cada escaneo:
/// cada lectura cuenta contra el tope diario de peticiones).
pub const UNREADABLE_RETRY: Duration = Duration::from_secs(15 * 60);
const UNREADABLE_MAX: usize = 200;
const SENDERS_MAX: usize = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReqKind {
    /// Sondeo `GET /v1/pending`: cuenta contra el tope de sondeos.
    Poll,
    /// Cualquier otra petición.
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// Hay que esperar tras un error (segundos).
    Backoff(u64),
    /// Demasiado pronto para otro sondeo automático.
    TooSoon,
    PollCapReached,
    RequestCapReached,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct StoreInfo {
    pub kind: String,
    pub epoch: String,
    pub expires_at: Option<i64>,
    /// Contrato 1.3 (todo opcional: un relé 1.2 no lo trae). `None` también si el relé dice `null`.
    pub storage_bytes: Option<u64>,
    pub storage_limit_bytes: Option<u64>,
    /// Fracción 0..1 usada del almacenamiento. Solo existe si el relé conoce `storage_bytes`.
    pub storage_used_ratio: Option<f64>,
    /// `counts.open_by_kind` tal como llega (`{"up":{"workday":2},"down":{…}}`).
    pub open_by_kind: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DeviceInfo {
    pub device_id: String,
    pub name: String,
    pub worker_ref: Option<String>,
    pub role: String,
    pub status: String,
    pub enc_public_key: Option<String>,
    pub last_seen_at: Option<i64>,
    /// Contrato 1.2: `code` (código de un solo uso) o `invitation` (código de vinculación).
    pub enrolled_via: Option<String>,
    pub invitation_id: Option<String>,
    pub worker_name: Option<String>,
    /// El relé lo dejó activo por invitación: el PC no tiene que aceptarlo.
    pub approved_by_office: bool,
    pub enrolled_at: Option<i64>,
    /// Clave pública Ed25519 (base64url), si el relé la entrega.
    pub public_key: Option<String>,
}

impl DeviceInfo {
    /// Entró con un código de vinculación (invitación) y quedó aprobado sin pasar por el PC.
    pub fn by_invitation(&self) -> bool {
        self.approved_by_office && self.enrolled_via.as_deref() == Some("invitation")
    }
}

#[derive(Debug, Default)]
pub struct Runtime {
    pub loaded: bool,
    day: Option<NaiveDate>,
    polls: u32,
    requests: u32,
    pub fail_streak: u32,
    next_attempt: Option<Instant>,
    /// Pausa por cuota diaria agotada del relé (no cuenta como falla).
    pause_until: Option<Instant>,
    /// Segundos Unix hasta los que dura la pausa (para mostrarla).
    pub paused_until_ts: Option<i64>,
    /// Tope de cuerpo que declara el relé en `/v1/status` (`limits.max_body_bytes`).
    pub max_body_bytes: Option<u64>,
    last_poll: Option<Instant>,
    last_success: Option<Instant>,
    pub last_ok_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    /// Segundos a sumar a la hora local para firmar (calibrado con `clock_skew`).
    pub clock_offset: i64,
    pub store: Option<StoreInfo>,
    pub server_epoch_seen: Option<String>,
    pub status_at: Option<Instant>,
    /// La época cambió y falta reaccionar en el lado async (alerta, republicar, cursor a 0).
    pub epoch_changed: bool,
    pub since: i64,
    pub candidate_since: Option<i64>,
    /// El relé no reconoce o revocó a este PC: mientras tanto no se sondea más seguido.
    pub rejected: Option<String>,
    pub devices: Vec<DeviceInfo>,
    devices_at: Option<Instant>,
    /// Solo pruebas: cambia la separación mínima entre sondeos.
    pub poll_gap_override: Option<Duration>,
    pub devices_gap_override: Option<Duration>,
    bodies: VecDeque<(String, Vec<u8>)>,
    /// Mensajes ilegibles: (id, no reintentar antes de, aviso que se entrega al escáner).
    unreadable: VecDeque<(String, Instant, Vec<u8>)>,
    /// Solo pruebas: cambia la espera entre reintentos de un mensaje ilegible.
    pub unreadable_gap_override: Option<Duration>,
    /// Quién envió cada mensaje reciente (id del mensaje → id del dispositivo).
    senders: VecDeque<(String, String)>,
    /// Hay invitaciones vigentes: la lista de celulares se refresca más seguido para vincularlos pronto.
    pub watch_invitations: bool,
    /// Mensajes `down` enviados por celular en las últimas 24 h (segundos Unix). Presupuesto local
    /// contra el tope `MAX_DOWN_PER_DAY` del relé; se pierde al reiniciar la app (ver docs).
    down_log: std::collections::HashMap<String, VecDeque<i64>>,
}

impl Runtime {
    /// Mensajes `down` que este PC envió a `device` en las últimas 24 h.
    pub fn down_in_last_day(&mut self, device: &str, now_ts: i64) -> usize {
        let Some(log) = self.down_log.get_mut(device) else { return 0 };
        while log.front().is_some_and(|at| now_ts - *at >= 86_400) {
            log.pop_front();
        }
        log.len()
    }

    pub fn note_down(&mut self, device: &str, now_ts: i64) {
        self.down_in_last_day(device, now_ts);
        self.down_log.entry(device.to_string()).or_default().push_back(now_ts);
    }

    /// Segundos hasta que el envío más viejo de las últimas 24 h deje de contar (0 si no hay).
    pub fn down_frees_in(&self, device: &str, now_ts: i64) -> i64 {
        self.down_log.get(device).and_then(|log| log.front()).map_or(0, |at| (*at + 86_400 - now_ts).max(0))
    }

    fn roll_day(&mut self, today: NaiveDate) {
        if self.day != Some(today) {
            self.day = Some(today);
            self.polls = 0;
            self.requests = 0;
        }
    }

    pub fn polls_today(&self) -> u32 {
        self.polls
    }

    pub fn requests_today(&self) -> u32 {
        self.requests
    }

    pub fn restore_counters(&mut self, day: Option<NaiveDate>, polls: u32, requests: u32, today: NaiveDate) {
        if day == Some(today) {
            self.day = day;
            self.polls = self.polls.max(polls);
            self.requests = self.requests.max(requests);
        } else {
            self.roll_day(today);
        }
    }

    /// Pide permiso para una petición. `user` = acción explícita del administrador (probar,
    /// publicar, código): se salta el retroceso y la separación, nunca los topes.
    pub fn allow(&mut self, kind: ReqKind, now: Instant, today: NaiveDate, user: bool) -> Result<(), Refusal> {
        self.roll_day(today);
        if self.requests >= REQUEST_CAP_PER_DAY {
            return Err(Refusal::RequestCapReached);
        }
        if kind == ReqKind::Poll && self.polls >= POLL_CAP_PER_DAY {
            return Err(Refusal::PollCapReached);
        }
        if let Some(at) = self.pause_until.filter(|at| *at > now) {
            return Err(Refusal::Backoff((at - now).as_secs() + 1));
        }
        if !user {
            if let Some(at) = self.next_attempt.filter(|at| *at > now) {
                return Err(Refusal::Backoff((at - now).as_secs() + 1));
            }
            if kind == ReqKind::Poll
                && self.last_poll.is_some_and(|last| now.duration_since(last) < self.poll_gap_override.unwrap_or(MIN_POLL_GAP))
            {
                return Err(Refusal::TooSoon);
            }
        }
        self.requests += 1;
        if kind == ReqKind::Poll {
            self.polls += 1;
            self.last_poll = Some(now);
        }
        Ok(())
    }

    /// Quita la espera por errores (solo pruebas y acciones explícitas).
    pub fn reset_backoff(&mut self) {
        self.next_attempt = None;
    }

    pub fn timeout(&self, now: Instant) -> Duration {
        match self.last_success {
            Some(at) if now.duration_since(at) < WARM_FOR => TIMEOUT_WARM,
            _ => TIMEOUT_COLD,
        }
    }

    pub fn on_success(&mut self, now: Instant, at: DateTime<Utc>) {
        self.fail_streak = 0;
        self.next_attempt = None;
        self.last_success = Some(now);
        self.last_ok_at = Some(at);
        self.last_error = None;
        self.rejected = None;
        self.pause_until = None;
        self.paused_until_ts = None;
    }

    /// Fallo del relé (red, 5xx, 429): sube el retroceso. `jitter` en [0,1) viene de fuera.
    pub fn on_outage(&mut self, now: Instant, message: String, retry_after: Option<u64>, jitter: f64) {
        self.fail_streak = self.fail_streak.saturating_add(1);
        self.last_error = Some(message);
        let wait = backoff(self.fail_streak, jitter).max(Duration::from_secs(retry_after.unwrap_or(0)).min(MAX_BACKOFF));
        self.next_attempt = Some(now + wait);
    }

    /// El relé agotó su cuota diaria (`503 quota_exhausted`): se pausa hasta `retry_after` segundos
    /// (más una variación para que no todos reanuden a la vez). No es una falla: la cola se conserva.
    pub fn on_pause(&mut self, now: Instant, retry_after: u64, unix_now: i64, jitter: f64) {
        let wait = retry_after.max(60) + (jitter.clamp(0.0, 1.0) * 300.0) as u64;
        self.pause_until = Some(now + Duration::from_secs(wait));
        self.paused_until_ts = Some(unix_now + wait as i64);
        self.last_success = Some(now);
    }

    /// El relé no acepta a este PC (`unknown_device`, `device_revoked`): se espera lo máximo.
    pub fn on_rejected(&mut self, now: Instant, code: &str, message: String) {
        self.rejected = Some(code.to_string());
        self.last_error = Some(message);
        self.next_attempt = Some(now + MAX_BACKOFF);
    }

    pub fn status_due(&self, now: Instant) -> bool {
        self.status_at.is_none_or(|at| now.duration_since(at) >= STATUS_EVERY) || self.fail_streak > 0
    }

    /// Guarda lo que dijo el relé. Devuelve `true` si la época cambió respecto de la conocida.
    pub fn on_status(&mut self, now: Instant, info: StoreInfo) -> bool {
        self.status_at = Some(now);
        let changed = self.server_epoch_seen.as_ref().is_some_and(|known| *known != info.epoch);
        if changed {
            self.epoch_changed = true;
            self.since = 0;
            self.candidate_since = None;
        }
        self.server_epoch_seen = Some(info.epoch.clone());
        self.store = Some(info);
        changed
    }

    pub fn devices_stale(&self, now: Instant, max_age: Duration) -> bool {
        let max_age = self.devices_gap_override.map_or(max_age, |gap| max_age.min(gap));
        self.devices_at.is_none_or(|at| now.duration_since(at) >= max_age)
    }

    pub fn set_devices(&mut self, now: Instant, devices: Vec<DeviceInfo>) {
        self.devices = devices;
        self.devices_at = Some(now);
    }

    pub fn device(&self, id: &str) -> Option<&DeviceInfo> {
        self.devices.iter().find(|d| d.device_id == id)
    }

    pub fn remember_body(&mut self, id: &str, bytes: Vec<u8>) {
        self.bodies.retain(|(known, _)| known != id);
        self.bodies.push_back((id.to_string(), bytes));
        while self.bodies.len() > BODY_CACHE_MAX {
            self.bodies.pop_front();
        }
    }

    pub fn body(&self, id: &str) -> Option<Vec<u8>> {
        self.bodies.iter().find(|(known, _)| known == id).map(|(_, b)| b.clone())
    }

    pub fn forget_body(&mut self, id: &str) {
        self.bodies.retain(|(known, _)| known != id);
        self.unreadable.retain(|(known, _, _)| known != id);
    }

    /// El aviso de «ilegible» de un mensaje, mientras no toque reintentarlo.
    pub fn unreadable_cached(&self, id: &str, now: Instant) -> Option<Vec<u8>> {
        self.unreadable.iter().find(|(known, until, _)| known == id && *until > now).map(|(_, _, b)| b.clone())
    }

    pub fn remember_unreadable(&mut self, id: &str, now: Instant, notice: Vec<u8>) {
        self.unreadable.retain(|(known, _, _)| known != id);
        let gap = self.unreadable_gap_override.unwrap_or(UNREADABLE_RETRY);
        self.unreadable.push_back((id.to_string(), now + gap, notice));
        while self.unreadable.len() > UNREADABLE_MAX {
            self.unreadable.pop_front();
        }
    }

    pub fn remember_sender(&mut self, message_id: &str, device_id: &str) {
        if self.senders.iter().any(|(m, _)| m == message_id) {
            return;
        }
        self.senders.push_back((message_id.to_string(), device_id.to_string()));
        while self.senders.len() > SENDERS_MAX {
            self.senders.pop_front();
        }
    }

    pub fn sender_of(&self, message_id: &str) -> Option<String> {
        self.senders.iter().find(|(m, _)| m == message_id).map(|(_, d)| d.clone())
    }
}

/// 2, 4, 8 … hasta 5 min, con ±20 % de variación (`jitter` en [0,1)).
pub fn backoff(streak: u32, jitter: f64) -> Duration {
    let base = 2u64.saturating_pow(streak.clamp(1, 12)).min(MAX_BACKOFF.as_secs());
    let factor = 0.8 + 0.4 * jitter.clamp(0.0, 1.0);
    Duration::from_secs_f64((base as f64 * factor).min(MAX_BACKOFF.as_secs() as f64))
}

pub fn jitter() -> f64 {
    use rand::Rng;
    rand::rngs::OsRng.gen::<f64>()
}

pub type Shared = Arc<Mutex<Runtime>>;

/// El estado de este PC (un único relé configurado a la vez).
pub fn global() -> Shared {
    static G: OnceLock<Shared> = OnceLock::new();
    G.get_or_init(Shared::default).clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()
    }

    #[test]
    fn el_retroceso_es_exponencial_con_tope_de_5_minutos() {
        let secs = |s| backoff(s, 0.5).as_secs();
        assert_eq!([secs(1), secs(2), secs(3), secs(4)], [2, 4, 8, 16]);
        assert_eq!(secs(8), 256);
        assert_eq!(secs(9), 300);
        assert_eq!(secs(40), 300);
        // El jitter varía ±20 %, nunca pasa del tope.
        assert!(backoff(2, 0.0) < backoff(2, 1.0));
        assert!(backoff(12, 1.0) <= MAX_BACKOFF);
    }

    #[test]
    fn tras_un_error_no_se_vuelve_a_pedir_hasta_que_pasa_el_retroceso() {
        let mut rt = Runtime::default();
        let t0 = Instant::now();
        assert!(rt.allow(ReqKind::Poll, t0, day(), false).is_ok());
        rt.on_outage(t0, "sin red".into(), None, 0.5);
        assert!(matches!(rt.allow(ReqKind::Other, t0 + Duration::from_secs(1), day(), false), Err(Refusal::Backoff(_))));
        assert!(rt.allow(ReqKind::Other, t0 + Duration::from_secs(3), day(), false).is_ok());
        // Acción explícita del administrador: no espera.
        rt.on_outage(t0, "sin red".into(), None, 0.5);
        assert!(rt.allow(ReqKind::Other, t0, day(), true).is_ok());
        rt.on_success(t0, Utc::now());
        assert_eq!(rt.fail_streak, 0);
        assert!(rt.last_error.is_none());
    }

    #[test]
    fn retry_after_del_relé_se_respeta_con_tope() {
        let mut rt = Runtime::default();
        let t0 = Instant::now();
        rt.on_outage(t0, "429".into(), Some(120), 0.5);
        assert!(matches!(rt.allow(ReqKind::Other, t0 + Duration::from_secs(60), day(), false), Err(Refusal::Backoff(_))));
        assert!(rt.allow(ReqKind::Other, t0 + Duration::from_secs(121), day(), false).is_ok());
        let mut rt = Runtime::default();
        rt.on_outage(t0, "429".into(), Some(86_400), 0.5);
        assert!(rt.allow(ReqKind::Other, t0 + MAX_BACKOFF + Duration::from_secs(1), day(), false).is_ok());
    }

    #[test]
    fn el_tope_diario_de_sondeos_corta_y_se_reinicia_al_dia_siguiente() {
        let mut rt = Runtime::default();
        let mut now = Instant::now();
        for _ in 0..POLL_CAP_PER_DAY {
            now += MIN_POLL_GAP;
            assert!(rt.allow(ReqKind::Poll, now, day(), false).is_ok());
        }
        now += MIN_POLL_GAP;
        assert_eq!(rt.allow(ReqKind::Poll, now, day(), false), Err(Refusal::PollCapReached));
        // Los demás pedidos siguen (hasta su propio techo); un administrador tampoco rompe el tope de sondeos.
        assert!(rt.allow(ReqKind::Other, now, day(), false).is_ok());
        assert_eq!(rt.allow(ReqKind::Poll, now, day(), true), Err(Refusal::PollCapReached));
        let tomorrow = day().succ_opt().unwrap();
        assert!(rt.allow(ReqKind::Poll, now, tomorrow, false).is_ok());
        assert_eq!(rt.polls_today(), 1);
    }

    #[test]
    fn el_techo_total_de_peticiones_tambien_corta() {
        let mut rt = Runtime::default();
        let now = Instant::now();
        for _ in 0..REQUEST_CAP_PER_DAY {
            assert!(rt.allow(ReqKind::Other, now, day(), true).is_ok());
        }
        assert_eq!(rt.allow(ReqKind::Other, now, day(), true), Err(Refusal::RequestCapReached));
    }

    #[test]
    fn dos_sondeos_seguidos_se_separan() {
        let mut rt = Runtime::default();
        let t0 = Instant::now();
        assert!(rt.allow(ReqKind::Poll, t0, day(), false).is_ok());
        assert_eq!(rt.allow(ReqKind::Poll, t0 + Duration::from_secs(2), day(), false), Err(Refusal::TooSoon));
        assert!(rt.allow(ReqKind::Poll, t0 + MIN_POLL_GAP, day(), false).is_ok());
        // Un sondeo rechazado por cercanía no gasta cuota.
        assert_eq!(rt.polls_today(), 2);
    }

    #[test]
    fn el_primer_intento_espera_90_s_y_los_siguientes_30() {
        let mut rt = Runtime::default();
        let t0 = Instant::now();
        assert_eq!(rt.timeout(t0), TIMEOUT_COLD);
        rt.on_success(t0, Utc::now());
        assert_eq!(rt.timeout(t0 + Duration::from_secs(60)), TIMEOUT_WARM);
        // Pasados 10 min sin hablar, el relé pudo dormirse: otra vez 90 s.
        assert_eq!(rt.timeout(t0 + WARM_FOR + Duration::from_secs(1)), TIMEOUT_COLD);
    }

    #[test]
    fn un_cambio_de_epoca_se_detecta_y_reinicia_el_cursor() {
        let mut rt = Runtime::default();
        let t0 = Instant::now();
        let info = |epoch: &str| StoreInfo { kind: "postgres".into(), epoch: epoch.into(), ..Default::default() };
        assert!(!rt.on_status(t0, info("e_1")), "la primera vez no es un cambio");
        rt.since = 40;
        assert!(!rt.on_status(t0, info("e_1")));
        assert_eq!(rt.since, 40);
        assert!(rt.on_status(t0, info("e_2")));
        assert!(rt.epoch_changed);
        assert_eq!(rt.since, 0);
    }

    #[test]
    fn el_cache_de_cuerpos_tiene_tope() {
        let mut rt = Runtime::default();
        for i in 0..40 {
            rt.remember_body(&format!("m_{i}"), vec![i as u8]);
        }
        assert!(rt.body("m_0").is_none());
        assert_eq!(rt.body("m_39"), Some(vec![39]));
        rt.forget_body("m_39");
        assert!(rt.body("m_39").is_none());
    }

    #[test]
    fn rechazado_por_el_relé_espera_el_maximo() {
        let mut rt = Runtime::default();
        let t0 = Instant::now();
        rt.on_rejected(t0, "unknown_device", "no reconocido".into());
        assert!(matches!(rt.allow(ReqKind::Poll, t0 + Duration::from_secs(100), day(), false), Err(Refusal::Backoff(_))));
        assert_eq!(rt.rejected.as_deref(), Some("unknown_device"));
    }
}
