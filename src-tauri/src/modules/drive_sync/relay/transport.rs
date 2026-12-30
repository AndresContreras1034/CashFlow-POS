//! El relé como `SyncTransport`: expone los mensajes `workday` pendientes como si fueran
//! archivos `jornadas/<vendedor>/relay_<id>_<export_id>.json`. Así el escáner, la zona de espera,
//! la importación y la confirmación son EXACTAMENTE los de Drive:
//!
//! * `list("jornadas")`  → `GET /v1/pending` (sondeo con cursor, retroceso y tope diario).
//! * `read(ruta)`        → `GET /v1/messages/:id` (y descifra el sobre si viene cifrado).
//! * `move_verified` / `remove` → `POST /v1/messages/:id/ack`: SOLO se llama tras importar bien
//!   o tras rechazar con motivo (el rechazo también cierra el mensaje: sin bucles infinitos).
//! * `write`             → no guarda archivos; la nota de rechazo (`….motivo.txt`) se manda al celular
//!   como mensaje `notice` (antes del `ack`).

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::client::RelayError;
use super::config::{fetch_devices, refresh_status, Session};
use super::envelope::{self, OpenError};
use super::runtime::{ReqKind, Refusal};
use crate::errors::app_error::AppError;
use crate::modules::drive_sync::scanner::{sanitize_vendor_id, vendor_folder};
use crate::modules::drive_sync::transport::{sha256_hex, RemoteEntry, SyncTransport};
use crate::modules::drive_sync::DIR_JORNADAS;

/// Prefijo del nombre de archivo virtual de un mensaje del relé.
pub const FILE_PREFIX: &str = "relay_";
const PAGE_LIMIT: u32 = 200;
const MAX_PAGES: usize = 5;
const DEVICES_EVERY: Duration = Duration::from_secs(600);
/// Con invitaciones vigentes se pregunta por celulares nuevos cada dos minutos.
const DEVICES_WATCHING: Duration = Duration::from_secs(120);
/// Si un celular nuevo aparece entre dos refrescos, la lista se vuelve a pedir, pero no más seguido.
const DEVICES_MIN_GAP: Duration = Duration::from_secs(10);

pub struct RelayTransport {
    session: Arc<Session>,
}

impl RelayTransport {
    pub fn new(session: Arc<Session>) -> Self {
        Self { session }
    }
}

/// `…/relay_m_<24 hex>_<export_id>.json` → `m_<24 hex>`.
pub fn message_id_of(path: &str) -> Option<String> {
    let file = path.rsplit('/').next()?;
    let rest = file.strip_prefix(FILE_PREFIX)?;
    let id = rest.get(..26)?;
    let valid = id.starts_with("m_") && id[2..].chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase());
    (valid && rest[26..].starts_with('_')).then(|| id.to_string())
}

/// ¿Es un archivo virtual del relé? (para enrutar cuando se usan Drive y relé a la vez).
pub fn is_relay_path(path: &str) -> bool {
    message_id_of(path).is_some() || path.rsplit('/').next().is_some_and(|f| f.starts_with(FILE_PREFIX))
}

pub fn virtual_path(folder: &str, id: &str, export_id: &str) -> String {
    format!("{DIR_JORNADAS}/{folder}/{FILE_PREFIX}{id}_{export_id}.json")
}

/// Carpeta (vendedor) de un celular: su `worker_ref` saneado; sin él, su id de dispositivo.
pub fn folder_for(worker_ref: Option<&str>, device_id: &str) -> String {
    worker_ref
        .and_then(|w| sanitize_vendor_id(&vendor_folder(w)))
        .or_else(|| sanitize_vendor_id(device_id))
        .unwrap_or_else(|| "celular".into())
}

fn missing(path: &str) -> AppError {
    AppError::Internal(format!("No existe {path}."))
}

/// Un mensaje que no se puede leer (sobre ilegible, clave que este PC no tiene, huella distinta)
/// se entrega al escáner como un aviso `{"relay_error": …}`. H-03: el escáner NO lo ofrece a la
/// importación ni lo confirma (`ack`) en el relé —confirmarlo lo daría por entregado y el reenvío
/// del celular con el mismo `export_id` quedaría como «duplicado» 90 días—: lo deja como
/// `unreadable` en la base local, avisa en el panel y lo reintenta cada tanto.
pub fn unreadable(reason: &str) -> Vec<u8> {
    json!({ "relay_error": reason }).to_string().into_bytes()
}

/// Si `bytes` es el aviso de un mensaje ilegible del relé, el motivo.
pub fn unreadable_reason(relative_path: &str, bytes: &[u8]) -> Option<String> {
    if !is_relay_path(relative_path) || bytes.len() > 4096 {
        return None;
    }
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let object = value.as_object().filter(|o| o.len() == 1)?;
    object.get("relay_error")?.as_str().map(str::to_string)
}

/// Cuerpo en claro del mensaje (descifrado si hace falta).
pub fn message_bytes(message: &Value, x_keys: &[[u8; 32]]) -> Vec<u8> {
    let Some(body) = message.get("body").and_then(Value::as_str) else {
        return unreadable("el mensaje del relé no trae cuerpo");
    };
    if let Some(expected) = message.get("sha256").and_then(Value::as_str) {
        if sha256_hex(body.as_bytes()) != expected {
            return unreadable("el cuerpo del mensaje no coincide con su huella");
        }
    }
    if message.get("encrypted").and_then(Value::as_bool) != Some(true) {
        return body.as_bytes().to_vec();
    }
    let kind = message.get("kind").and_then(Value::as_str).unwrap_or_default();
    let export_id = message.get("export_id").and_then(Value::as_str).unwrap_or_default();
    match envelope::open(body, x_keys, kind, export_id) {
        Ok(plain) => plain,
        Err(OpenError::UnknownKey(_)) => unreadable("sobre cifrado con una clave que este PC no tiene"),
        Err(error) => unreadable(&error.to_string()),
    }
}

/// Tope del motivo: el celular muestra los primeros 300 caracteres.
const NOTICE_MAX_CHARS: usize = 300;

/// Cuerpo del aviso de rechazo que lee el celular:
/// `{"type":"workday_rejected","export_id":"<de la jornada>","reason":"<motivo>"}`.
/// El motivo sale de la línea `Motivo: …` de la nota de rechazo.
pub fn rejection_notice(export_id: &str, note: &[u8]) -> String {
    let note = String::from_utf8_lossy(note);
    let reason = note.split_once("Motivo: ").map_or("sin detalle", |(_, rest)| rest.trim());
    let reason: String = reason.chars().take(NOTICE_MAX_CHARS).collect();
    json!({ "type": "workday_rejected", "export_id": export_id, "reason": reason }).to_string()
}

/// `export_id` de la jornada que va dentro del mensaje (firmada o no).
fn workday_export_id(bytes: &[u8]) -> Option<String> {
    let file: Value = serde_json::from_slice(bytes).ok()?;
    let payload = match file.get("payload").and_then(Value::as_str) {
        Some(text) => serde_json::from_str(text).ok()?,
        None => file,
    };
    payload.get("export_id").and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_string)
}

fn app(error: RelayError) -> AppError {
    AppError::from(error)
}

impl RelayTransport {
    fn x_keys(&self) -> &[[u8; 32]] {
        &self.session.keys.x
    }

    fn poll(&self) -> Result<Vec<RemoteEntry>, AppError> {
        let client = &self.session.client;
        let now = std::time::Instant::now();
        let (since, status_due) = {
            let rt = client.runtime().lock().unwrap_or_else(|p| p.into_inner());
            (rt.since, rt.status_due(now))
        };
        if status_due {
            // La época puede cambiar (base nueva): `on_status` pone el cursor en 0.
            refresh_status(client).map_err(app)?;
        }
        let since = if status_due { client.runtime().lock().unwrap_or_else(|p| p.into_inner()).since } else { since };

        let mut cursor = since;
        let mut items: Vec<Value> = Vec::new();
        for page in 0..MAX_PAGES {
            let target = format!("/v1/pending?since={cursor}&limit={PAGE_LIMIT}");
            // Solo el primer pedido es «sondeo»; las páginas siguientes son del mismo ciclo.
            let kind = if page == 0 { ReqKind::Poll } else { ReqKind::Other };
            let reply = match client.call("GET", &target, None, kind) {
                Ok(reply) => reply,
                Err(RelayError::Refused(Refusal::TooSoon)) => return Ok(Vec::new()),
                Err(error) => return Err(app(error)),
            };
            let page_items = reply.json.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
            cursor = reply.json.get("next_since").and_then(Value::as_i64).unwrap_or(cursor).max(cursor);
            items.extend(page_items);
            if reply.json.get("has_more").and_then(Value::as_bool) != Some(true) {
                break;
            }
        }
        client.runtime().lock().unwrap_or_else(|p| p.into_inner()).candidate_since = Some(cursor);

        let watching = client.runtime().lock().unwrap_or_else(|p| p.into_inner()).watch_invitations;
        if items.is_empty() && !watching {
            return Ok(Vec::new());
        }
        self.refresh_devices_if_needed(&items);
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let mut rt = client.runtime().lock().unwrap_or_else(|p| p.into_inner());
        let mut entries = Vec::new();
        for item in &items {
            if item.get("kind").and_then(Value::as_str) != Some("workday") {
                continue;
            }
            // Contrato 1.3: un mensaje reemplazado (`ack_reason:"replaced"`) ya no tiene cuerpo ni dueño
            // pendiente; no se ofrece a la importación.
            if item.get("ack_reason").and_then(Value::as_str) == Some("replaced") {
                continue;
            }
            let (Some(id), Some(export_id), Some(device)) = (
                item.get("id").and_then(Value::as_str),
                item.get("export_id").and_then(Value::as_str),
                item.get("device_id").and_then(Value::as_str),
            ) else {
                continue;
            };
            rt.remember_sender(id, device);
            let worker_ref = rt.device(device).and_then(|d| d.worker_ref.clone());
            entries.push(RemoteEntry {
                relative_path: virtual_path(&folder_for(worker_ref.as_deref(), device), id, export_id),
                size: item.get("size").and_then(Value::as_u64).unwrap_or(0),
                modified_ms: item.get("created_at").and_then(Value::as_i64).unwrap_or(0).saturating_mul(1000),
            });
        }
        Ok(entries)
    }

    /// Los celulares (nombre y vendedor) se piden de vez en cuando, o si llega uno desconocido.
    fn refresh_devices_if_needed(&self, items: &[Value]) {
        let client = &self.session.client;
        let now = std::time::Instant::now();
        let needs = {
            let rt = client.runtime().lock().unwrap_or_else(|p| p.into_inner());
            let unknown = items.iter().any(|i| i.get("device_id").and_then(Value::as_str).is_some_and(|d| rt.device(d).is_none()));
            rt.devices_stale(now, if rt.watch_invitations { DEVICES_WATCHING } else { DEVICES_EVERY }) || (unknown && rt.devices_stale(now, DEVICES_MIN_GAP))
        };
        if needs {
            let _ = fetch_devices(client);
        }
    }

    /// Avisa al celular que mandó el mensaje `id` que su jornada se rechazó. Sin red o con el relé
    /// pausado devuelve error: el mensaje no se confirma y se reintenta. El `export_id` del aviso sale
    /// del mensaje y de su texto: repetir el mismo rechazo no duplica y otro rechazo es otro aviso.
    fn notify_rejection(&self, id: &str, path: &str, note: &[u8]) -> Result<(), AppError> {
        let client = &self.session.client;
        let known = client.runtime().lock().unwrap_or_else(|p| p.into_inner()).sender_of(id);
        let mut workday = self.read(path).ok().and_then(|bytes| workday_export_id(&bytes));
        let device = match known.filter(|_| workday.is_some()) {
            Some(device) => device,
            // Tras reiniciar la app (o si el contenido no se lee) se pregunta al relé quién lo envió.
            None => match client.call("GET", &format!("/v1/messages/{id}"), None, ReqKind::Other) {
                Ok(reply) => {
                    workday = workday.or_else(|| reply.json.get("export_id").and_then(Value::as_str).map(str::to_string));
                    match reply.json.get("device_id").and_then(Value::as_str) {
                        Some(device) => device.to_string(),
                        None => return Ok(()),
                    }
                }
                Err(error) if error.is_not_found() => return Ok(()),
                Err(error) => return Err(app(error)),
            },
        };
        let notice = rejection_notice(workday.as_deref().unwrap_or_default(), note);
        let body = json!({
            "kind": "notice",
            "export_id": format!("notice-{id}-{}", &sha256_hex(notice.as_bytes())[..8]),
            "encrypted": false,
            "body": notice,
        })
        .to_string();
        match client.call("PUT", &format!("/v1/config/{device}"), Some(body.as_bytes()), ReqKind::Other) {
            Ok(_) => {
                let now = chrono::Utc::now().timestamp();
                client.runtime().lock().unwrap_or_else(|p| p.into_inner()).note_down(&device, now);
                Ok(())
            }
            Err(error) if error.is_outage() || error.is_quota_pause() || matches!(error, RelayError::Refused(_)) => {
                Err(app(error))
            }
            // Celular revocado, aviso ya enviado con otro texto, etc.: no frena el rechazo.
            Err(error) => {
                tracing::warn!(error = %error, "Relé: no se pudo avisar el rechazo al celular");
                Ok(())
            }
        }
    }

    fn ack(&self, path: &str) -> Result<(), AppError> {
        let Some(id) = message_id_of(path) else { return Err(missing(path)) };
        let result = self.session.client.call("POST", &format!("/v1/messages/{id}/ack"), Some(b"{}"), ReqKind::Other);
        self.session.client.runtime().lock().unwrap_or_else(|p| p.into_inner()).forget_body(&id);
        match result {
            Ok(_) => Ok(()),
            // El relé ya no lo tiene (se reinició o pasó la retención): ya está importado, no hay nada que cerrar.
            Err(error) if error.is_not_found() => Ok(()),
            Err(error) => Err(app(error)),
        }
    }
}

impl SyncTransport for RelayTransport {
    fn list(&self, prefix: &str) -> Result<Vec<RemoteEntry>, AppError> {
        if prefix != DIR_JORNADAS {
            return Ok(Vec::new());
        }
        self.poll()
    }

    fn read(&self, relative_path: &str) -> Result<Vec<u8>, AppError> {
        let Some(id) = message_id_of(relative_path) else { return Err(missing(relative_path)) };
        let client = &self.session.client;
        {
            let rt = client.runtime().lock().unwrap_or_else(|p| p.into_inner());
            if let Some(bytes) = rt.body(&id) {
                return Ok(bytes);
            }
            // Ilegible hace poco: no se vuelve a pedir en cada escaneo (cuenta contra el tope diario).
            if let Some(notice) = rt.unreadable_cached(&id, std::time::Instant::now()) {
                return Ok(notice);
            }
        }
        let reply = match client.call("GET", &format!("/v1/messages/{id}"), None, ReqKind::Other) {
            Ok(reply) => reply,
            Err(error) if error.is_not_found() => return Err(missing(relative_path)),
            Err(error) => return Err(app(error)),
        };
        let bytes = message_bytes(&reply.json, self.x_keys());
        let mut rt = client.runtime().lock().unwrap_or_else(|p| p.into_inner());
        if unreadable_reason(relative_path, &bytes).is_some() {
            rt.remember_unreadable(&id, std::time::Instant::now(), bytes.clone());
        } else {
            rt.remember_body(&id, bytes.clone());
        }
        Ok(bytes)
    }

    fn write(&self, relative_path: &str, bytes: &[u8]) -> Result<(), AppError> {
        // La nota del rechazo (`….motivo.txt`) no se guarda en el relé: se le manda al celular como
        // aviso. Cualquier otra escritura no corresponde.
        if relative_path.ends_with(".motivo.txt") {
            return match message_id_of(relative_path) {
                Some(id) => self.notify_rejection(&id, relative_path, bytes),
                None => Ok(()),
            };
        }
        Err(AppError::validation("El relé no guarda archivos sueltos"))
    }

    fn move_verified(&self, from: &str, _to: &str) -> Result<(), AppError> {
        self.ack(from)
    }

    fn remove(&self, relative_path: &str) -> Result<(), AppError> {
        self.ack(relative_path)
    }
}

/// Drive y relé a la vez: cada archivo va a su origen según su nombre (`relay_…` = relé).
pub struct MultiTransport {
    pub drive: Arc<dyn SyncTransport>,
    pub relay: Arc<dyn SyncTransport>,
}

impl MultiTransport {
    fn route(&self, path: &str) -> &Arc<dyn SyncTransport> {
        if is_relay_path(path) {
            &self.relay
        } else {
            &self.drive
        }
    }
}

impl SyncTransport for MultiTransport {
    fn list(&self, prefix: &str) -> Result<Vec<RemoteEntry>, AppError> {
        let drive = self.drive.list(prefix);
        if prefix != DIR_JORNADAS {
            return drive;
        }
        let relay = self.relay.list(prefix);
        match (drive, relay) {
            (Ok(mut a), Ok(b)) => {
                a.extend(b);
                Ok(a)
            }
            // Un medio caído no frena al otro: el estado del relé muestra su alerta aparte.
            (Ok(a), Err(error)) => {
                tracing::warn!(error = %error, "Relé: sondeo fallido (Drive sigue)");
                Ok(a)
            }
            (Err(error), Ok(b)) => {
                tracing::warn!(error = %error, "Drive: listado fallido (el relé sigue)");
                Ok(b)
            }
            (Err(error), Err(_)) => Err(error),
        }
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, AppError> {
        self.route(path).read(path)
    }
    fn write(&self, path: &str, bytes: &[u8]) -> Result<(), AppError> {
        self.route(path).write(path, bytes)
    }
    fn move_verified(&self, from: &str, to: &str) -> Result<(), AppError> {
        self.route(from).move_verified(from, to)
    }
    fn remove(&self, path: &str) -> Result<(), AppError> {
        self.route(path).remove(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "m_5f0c1a7e93b24d6a8c01e7f2";

    #[test]
    fn el_id_del_mensaje_va_dentro_del_nombre_del_archivo() {
        let path = virtual_path("vendedor-03", ID, "wd-2026-12-22-ana");
        assert_eq!(path, "jornadas/vendedor-03/relay_m_5f0c1a7e93b24d6a8c01e7f2_wd-2026-12-22-ana.json");
        assert_eq!(message_id_of(&path).as_deref(), Some(ID));
        assert!(is_relay_path(&path));
        // El escáner de Drive lo acepta como candidato (carpeta + .json).
        assert!(crate::modules::drive_sync::scanner::parse_candidate(&path).is_some());
        // Rutas de Drive no se confunden.
        assert!(message_id_of("jornadas/v1/Jornada_v1_2026-12-14_ab12cd34.json").is_none());
        assert!(!is_relay_path("jornadas/v1/Jornada_v1_2026-12-14_ab12cd34.json"));
        assert!(message_id_of("jornadas/v/relay_m_XYZ_x.json").is_none());
        assert!(message_id_of("jornadas/v/relay_m_5F0C1A7E93B24D6A8C01E7F2_x.json").is_none());
        // La nota de un rechazo sigue siendo del relé.
        assert!(is_relay_path(&format!("{path}.motivo.txt")));
    }

    #[test]
    fn la_carpeta_sale_del_vendedor_del_celular_o_de_su_id() {
        assert_eq!(folder_for(Some("vendedor-03"), "10ba682c"), "vendedor-03");
        assert_eq!(folder_for(Some("Ana Pérez/1"), "10ba682c"), "Ana_P_rez_1");
        assert_eq!(folder_for(None, "10ba682c8ad13513971e8b56881aab8b"), "10ba682c8ad13513971e8b56881aab8b");
        assert_eq!(folder_for(Some("../x"), "abc"), "__x");
        assert_eq!(folder_for(Some(""), "abc"), "abc");
    }

    #[test]
    fn un_mensaje_corrupto_se_entrega_como_archivo_invalido_para_rechazarlo() {
        let ok = json!({"body": "{\"a\":1}", "encrypted": false, "sha256": sha256_hex(b"{\"a\":1}")});
        assert_eq!(message_bytes(&ok, &[]), b"{\"a\":1}");
        // Huella distinta: el cuerpo fue alterado en el relé o en el camino.
        let altered = json!({"body": "{\"a\":2}", "encrypted": false, "sha256": sha256_hex(b"{\"a\":1}")});
        let text = String::from_utf8(message_bytes(&altered, &[])).unwrap();
        assert!(text.contains("relay_error") && text.contains("huella"), "{text}");
        // Sobre ilegible o de otra clave.
        let bad_env = json!({"body": "no es un sobre", "encrypted": true, "kind": "workday", "export_id": "x"});
        assert!(String::from_utf8(message_bytes(&bad_env, &[[1u8; 32]])).unwrap().contains("relay_error"));
        assert!(String::from_utf8(message_bytes(&json!({}), &[])).unwrap().contains("relay_error"));
        // Siempre es JSON válido: el importador lo rechaza como archivo inválido, no se queda reintentando.
        assert!(serde_json::from_slice::<Value>(&message_bytes(&altered, &[])).is_ok());
    }
}
