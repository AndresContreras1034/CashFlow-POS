//! DOBLE FIEL del servidor del relé (`rele-render`) para pruebas sin red: valida de verdad la firma
//! Ed25519 con la cadena canónica del contrato, el reloj (±120 s), la repetición de nonce, roles,
//! idempotencia por `export_id`, estados `pending → received_by_office → acked`, códigos de alta,
//! revocación y rotación. Permite simular un relé que se reinicia (`reset_store`), reloj
//! desfasado (`skew`) y caídas (`fail_next`). Solo para pruebas. La prueba contra el servidor
//! REAL está en `relay_tests::contra_el_servidor_real` (`#[ignore]`, con variables de entorno).

use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::wire::{b64, canonical_string, short_id, unb64, unb64_array};

#[derive(Clone, Debug, Default)]
pub struct Dev {
    pub id: String,
    pub pk: [u8; 32],
    pub enc: Option<String>,
    pub role: String,
    pub name: String,
    pub worker_ref: Option<String>,
    pub status: String,
    /// Contrato 1.2: entró con una invitación.
    pub invitation: Option<String>,
    pub worker_name: Option<String>,
    pub approved: bool,
    /// Último contacto del celular con el relé (`last_seen_at`); `None` = nulo.
    pub last_seen: Option<i64>,
}

#[derive(Clone, Debug)]
pub struct Inv {
    pub id: String,
    pub code: String,
    pub worker_ref: String,
    pub worker_name: String,
    pub expires_at: i64,
    pub max_uses: i64,
    pub uses: i64,
    pub revoked: bool,
}

#[derive(Clone, Debug)]
pub struct Msg {
    pub id: String,
    pub seq: i64,
    pub device_id: String,
    pub direction: String,
    pub kind: String,
    pub export_id: String,
    pub encrypted: bool,
    pub body: String,
    pub status: String,
    pub created_at: i64,
    /// Contrato 1.3: `replaced` si lo sustituyó un `down` más nuevo del mismo tipo.
    pub ack_reason: Option<String>,
}

pub struct State {
    pub epoch: String,
    pub store_kind: String,
    pub expires_at: Option<i64>,
    pub bootstrap: String,
    pub devices: Vec<Dev>,
    pub codes: Vec<(String, i64)>,
    pub invitations: Vec<Inv>,
    /// Simula un relé con contrato 1.1: ignora los campos de invitación.
    pub contract_11: bool,
    /// Simula un relé 1.3: reemplaza `down` viejos, responde `replaced`, `ack_reason` y almacenamiento en `/v1/status`.
    pub contract_13: bool,
    /// (`storage_bytes`, `storage_limit_bytes`) que dice `/v1/status` con contrato 1.3.
    pub storage: (Option<u64>, u64),
    /// Entrega la clave pública de cada celular en `GET /v1/devices`.
    pub expose_public_key: bool,
    pub max_per_worker: usize,
    /// `FIRST_OFFICE_OPEN`: el alta del PC no exige código mientras no haya PC activo («el primero gana»).
    pub first_office_open: bool,
    /// La ventana `FIRST_OFFICE_WINDOW_HOURS` ya venció.
    pub open_window_closed: bool,
    /// El reclamo atómico del primer PC ya se usó (una sola vez en la vida del relé).
    pub office_claimed: bool,
    /// `INVITE_TTL_HOURS=0`: las invitaciones aceptan `ttl_minutes: 0` (sin caducidad).
    pub invite_no_expiry: bool,
    pub messages: Vec<Msg>,
    seq: i64,
    nonces: HashSet<(String, String)>,
    /// Segundos que el reloj del relé adelanta (negativo: atrasa).
    pub skew: i64,
    /// Las próximas N peticiones autenticadas responden 503.
    pub fail_next: u32,
    /// Cuota diaria agotada: toda petición autenticada da `503 quota_exhausted` con este `retry_after`.
    pub quota_pause: Option<u64>,
    pub log: Vec<String>,
}

pub struct FakeRelay {
    pub url: String,
    pub state: Arc<Mutex<State>>,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn sha_hex(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

type Reply = (u16, Value, Vec<(&'static str, String)>);

fn error(status: u16, code: &str, message: &str) -> Reply {
    (status, json!({"error": {"code": code, "message": message}}), vec![])
}

impl State {
    pub fn server_time(&self) -> i64 {
        now() + self.skew
    }

    fn msg_json(m: &Msg, with_body: bool) -> Value {
        let mut v = json!({
            "id": m.id, "seq": m.seq, "device_id": m.device_id, "direction": m.direction, "kind": m.kind,
            "export_id": m.export_id, "encrypted": m.encrypted, "size": m.body.len(), "sha256": sha_hex(&m.body),
            "status": m.status, "created_at": m.created_at,
        });
        if let Some(reason) = &m.ack_reason {
            v["ack_reason"] = json!(reason);
        }
        if with_body {
            v["body"] = json!(m.body);
        }
        v
    }

    fn dev_json(d: &Dev, expose_pk: bool) -> Value {
        let mut v = json!({"device_id": d.id, "name": d.name, "worker_ref": d.worker_ref, "role": d.role, "status": d.status,
               "created_at": 0, "last_seen_at": d.last_seen, "enc_public_key": d.enc,
               "enrolled_via": if d.invitation.is_some() { "invitation" } else { "code" }, "invitation_id": d.invitation,
               "worker_name": d.worker_name, "approved_by_office": d.approved, "enrolled_at": 0});
        if expose_pk {
            v["public_key"] = json!(b64(&d.pk));
        }
        v
    }

    fn office(&self) -> Option<&Dev> {
        self.devices.iter().find(|d| d.role == "office" && d.status == "active")
    }

    fn add_message(&mut self, device: &str, direction: &str, kind: &str, export_id: &str, encrypted: bool, body: &str) -> Reply {
        if let Some(existing) = self.messages.iter().find(|m| m.direction == direction && m.device_id == device && m.export_id == export_id) {
            if existing.body == body && existing.kind == kind {
                return (200, json!({"id": existing.id, "seq": existing.seq, "status": existing.status, "duplicate": true, "created_at": existing.created_at}), vec![]);
            }
            return error(409, "export_id_conflict", "mismo export_id con otro contenido");
        }
        self.seq += 1;
        let id = format!("m_{}", &hex::encode(Sha256::digest(format!("{}{}{}", self.seq, device, export_id)))[..24]);
        let created = self.server_time();
        self.messages.push(Msg {
            id: id.clone(),
            seq: self.seq,
            device_id: device.into(),
            direction: direction.into(),
            kind: kind.into(),
            export_id: export_id.into(),
            encrypted,
            body: body.into(),
            status: "pending".into(),
            created_at: created,
            ack_reason: None,
        });
        let mut replaced = 0;
        if self.contract_13 && direction == "down" && ["inventory", "agenda", "config"].contains(&kind) {
            let newest = self.seq;
            for old in self.messages.iter_mut().filter(|m| m.direction == "down" && m.device_id == device && m.kind == kind && m.status != "acked" && m.seq < newest) {
                old.status = "acked".into();
                old.ack_reason = Some("replaced".into());
                old.body = String::new();
                replaced += 1;
            }
        }
        let mut reply = json!({"id": id, "seq": self.seq, "status": "pending", "duplicate": false, "created_at": created});
        if self.contract_13 && direction == "down" {
            reply["replaced"] = json!(replaced);
        }
        (201, reply, vec![])
    }
}

fn query_of(target: &str) -> (String, Vec<(String, String)>) {
    match target.split_once('?') {
        None => (target.to_string(), vec![]),
        Some((path, query)) => (
            path.to_string(),
            query.split('&').filter_map(|p| p.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        ),
    }
}

fn handle(shared: &Mutex<State>, method: &str, target: &str, headers: &[(String, String)], body: &[u8]) -> Reply {
    let mut st = shared.lock().unwrap();
    let (path, query) = query_of(target);
    st.log.push(format!("{method} {path}"));
    let q = |name: &str| query.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
    if method == "GET" && path == "/healthz" {
        return (200, json!({"ok": true, "api": "v1", "server_time": st.server_time()}), vec![]);
    }
    let header = |name: &str| headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.clone());
    let (Some(device), Some(ts), Some(nonce), Some(sig)) = (header("x-device"), header("x-ts"), header("x-nonce"), header("x-sig")) else {
        return error(401, "missing_auth", "faltan cabeceras");
    };
    if let Some(wait) = st.quota_pause {
        return (503, json!({"error": {"code": "quota_exhausted", "message": "cuota diaria agotada", "retry_after": wait}}), vec![("Retry-After", wait.to_string())]);
    }
    if st.fail_next > 0 {
        st.fail_next -= 1;
        return (503, json!({"error": {"code": "store_unavailable", "message": "base no disponible"}}), vec![("Retry-After", "1".into())]);
    }
    let enrolling = method == "POST" && path == "/v1/devices";
    let known = st.devices.iter().find(|d| d.id == device).cloned();
    let public_key: [u8; 32] = if enrolling {
        let parsed: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        match parsed.get("public_key").and_then(Value::as_str).and_then(unb64_array::<32>) {
            Some(pk) if short_id(&pk) == device => pk,
            _ => return error(400, "bad_request", "public_key no corresponde al X-Device"),
        }
    } else {
        match &known {
            Some(d) => d.pk,
            None => return error(401, "unknown_device", "dispositivo no registrado"),
        }
    };
    let Ok(ts_value) = ts.parse::<i64>() else { return error(401, "bad_auth_headers", "X-Ts") };
    if (ts_value - st.server_time()).abs() > 120 {
        let mut reply = error(401, "clock_skew", "reloj desfasado");
        reply.1["error"]["server_time"] = json!(st.server_time());
        return reply;
    }
    let canonical = canonical_string(method, target, body, &ts, &nonce, &device);
    let verified = unb64(&sig)
        .and_then(|s| Signature::from_slice(&s).ok())
        .zip(VerifyingKey::from_bytes(&public_key).ok())
        .is_some_and(|(signature, key)| key.verify(canonical.as_bytes(), &signature).is_ok());
    if !verified {
        return error(401, "bad_signature", "la firma no verifica");
    }
    if !st.nonces.insert((device.clone(), nonce)) {
        return error(401, "nonce_replay", "nonce repetido");
    }
    if let Some(d) = &known {
        if d.status == "revoked" {
            return error(403, "device_revoked", "dispositivo revocado");
        }
    }
    let role = known.as_ref().map(|d| d.role.clone()).unwrap_or_default();
    let json_body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let text = |name: &str| json_body.get(name).and_then(Value::as_str).map(str::to_string);

    match (method, path.as_str()) {
        ("POST", "/v1/devices") => {
            let (Some(role_wanted), Some(name)) = (text("role"), text("name")) else {
                return error(400, "bad_request", "faltan campos");
            };
            let given_code = text("code").filter(|c| !c.is_empty());
            let mut open_claim = false;
            let code = match given_code {
                Some(code) => code,
                None if role_wanted == "office" && st.first_office_open => String::new(),
                None if role_wanted == "office" => return error(400, "bad_request", "code requerido"),
                None => return error(400, "bad_request", "faltan campos"),
            };
            // Modo abierto (contrato «sin clave»): decide el servidor en este orden.
            if role_wanted == "office" && st.first_office_open && code != st.bootstrap {
                if st.devices.iter().any(|d| d.id == device && d.role == "office" && d.status == "active") {
                    return (200, json!({"device_id": device, "role": "office", "status": "active", "store_epoch": st.epoch, "server_time": st.server_time()}), vec![]);
                }
                let has_code = !code.is_empty();
                if st.office().is_some() {
                    return if has_code { error(403, "code_invalid", "código inválido") } else { error(409, "office_exists", "Ya hay un PC registrado en este relé") };
                }
                if st.open_window_closed {
                    return if has_code { error(403, "code_invalid", "código inválido") } else { error(403, "open_window_closed", "La ventana de alta sin clave ya terminó") };
                }
                if st.devices.iter().any(|d| d.id == device) {
                    return error(409, "device_exists", "ya registrado");
                }
                if st.office_claimed {
                    return if has_code { error(403, "code_invalid", "código inválido") } else { error(409, "office_exists", "Ya hay un PC registrado en este relé") };
                }
                st.office_claimed = true;
                open_claim = true;
            }
            let normalized = code.replace(['-', ' '], "").to_uppercase();
            let at = st.server_time();
            let mut invitation: Option<Inv> = None;
            if role_wanted != "office" && !st.contract_11 {
                if let Some(inv) = st.invitations.iter().find(|v| v.code == normalized).cloned() {
                    if inv.revoked || inv.expires_at <= at {
                        return error(403, "code_expired", "invitación caducada o revocada");
                    }
                    // El mismo celular (misma clave) que ya entró con esta invitación: idempotente.
                    if let Some(d) = st.devices.iter().find(|d| d.id == device && d.status == "active") {
                        if d.invitation.as_deref() == Some(inv.id.as_str()) {
                            let office = st.office().map(|o| json!({"device_id": o.id, "enc_public_key": o.enc}));
                            return (200, json!({"device_id": device, "role": "mobile", "status": "active", "office": office, "store_epoch": st.epoch, "server_time": at}), vec![]);
                        }
                        return error(409, "device_exists", "ya registrado");
                    }
                    if inv.uses >= inv.max_uses {
                        return error(403, "code_used", "invitación agotada");
                    }
                    if text("worker_ref").is_some_and(|w| w != inv.worker_ref) {
                        return error(400, "worker_ref_mismatch", "worker_ref no coincide con el de la invitación");
                    }
                    let active = st.devices.iter().filter(|d| d.role == "mobile" && d.status == "active" && d.worker_ref.as_deref() == Some(inv.worker_ref.as_str())).count();
                    if active >= st.max_per_worker {
                        return error(409, "device_limit", "máximo de celulares activos por trabajador");
                    }
                    invitation = Some(inv);
                }
            }
            if invitation.is_none() {
                if st.devices.iter().any(|d| d.id == device && d.status == "active") {
                    return error(409, "device_exists", "ya registrado");
                }
                if role_wanted == "office" && open_claim {
                    // Alta sin clave: no hay secreto que consumir ni PC que sustituir.
                } else if role_wanted == "office" {
                    if code != st.bootstrap {
                        return error(403, "code_invalid", "código inválido");
                    }
                    for d in st.devices.iter_mut().filter(|d| d.role == "office") {
                        d.status = "revoked".into();
                    }
                } else {
                    match st.codes.iter().position(|(c, exp)| *c == normalized && *exp > at) {
                        Some(i) => {
                            st.codes.remove(i);
                        }
                        None => return error(403, "code_invalid", "código inválido"),
                    }
                }
            }
            let (worker_ref, worker_name, via, approved) = match &invitation {
                Some(inv) => (Some(inv.worker_ref.clone()), Some(inv.worker_name.clone()), Some(inv.id.clone()), true),
                None => (text("worker_ref"), None, None, false),
            };
            if let Some(inv) = &invitation {
                if let Some(v) = st.invitations.iter_mut().find(|v| v.id == inv.id) {
                    v.uses += 1;
                }
            }
            st.devices.push(Dev { id: device.clone(), pk: public_key, enc: text("enc_public_key"), role: role_wanted.clone(), name, worker_ref, status: "active".into(), invitation: via, worker_name, approved, last_seen: None });
            let office = st.office().map(|o| json!({"device_id": o.id, "enc_public_key": o.enc}));
            (201, json!({"device_id": device, "role": role_wanted, "status": "active", "office": office, "store_epoch": st.epoch, "server_time": st.server_time()}), vec![])
        }
        ("GET", "/v1/status") => (
            200,
            {
                let mut v = json!({"server_time": st.server_time(), "api": "v1", "store_kind": st.store_kind, "store_epoch": st.epoch, "store_expires_at": st.expires_at,
                   "device": {"device_id": device, "role": role, "status": "active"}});
                if st.contract_13 {
                    let (bytes, limit) = st.storage;
                    v["counts"] = json!({"pending": 0, "received_by_office": 0, "devices_active": 1, "open_by_kind": {"up": {"workday": 2}, "down": {"inventory": 3}}});
                    v["storage_bytes"] = json!(bytes);
                    v["storage_limit_bytes"] = json!(limit);
                    v["storage_used_ratio"] = json!(bytes.map(|b| b as f64 / limit as f64));
                    v["campo_futuro_desconocido"] = json!({"x": 1});
                }
                v
            },
            vec![],
        ),
        ("GET", "/v1/office-key") => match st.office() {
            Some(o) => (200, json!({"device_id": o.id, "enc_public_key": o.enc, "kid": o.enc.as_deref().and_then(unb64_array::<32>).map(|k| short_id(&k))}), vec![]),
            None => error(404, "not_found", "sin PC"),
        },
        _ if role != "office" && path != "/v1/outbox" => error(403, "forbidden_role", "solo el PC"),
        ("POST", "/v1/enrollment-codes") => {
            let code: String = hex::encode(Sha256::digest(format!("{}{}", st.seq, st.codes.len() + st.devices.len() + st.invitations.len())))[..8].to_uppercase();
            let invite = !st.contract_11 && (json_body.get("worker_ref").is_some() || json_body.get("auto_approve").is_some());
            if invite {
                let asked = json_body.get("ttl_minutes").and_then(Value::as_i64);
                let forever = st.invite_no_expiry && matches!(asked, None | Some(0));
                let minutes = if forever { 0 } else { asked.unwrap_or(10) };
                if !forever && !(1..=10080).contains(&minutes) {
                    return error(400, "bad_request", "ttl_minutes fuera de rango");
                }
                let max_uses = json_body.get("max_uses").and_then(Value::as_i64).unwrap_or(1);
                if !(1..=5).contains(&max_uses) {
                    return error(400, "bad_request", "max_uses fuera de rango");
                }
                let expires = if forever { 253_402_300_799 } else { st.server_time() + minutes * 60 };
                let id = format!("inv_{}", code[..6].to_lowercase());
                st.invitations.push(Inv {
                    id: id.clone(),
                    code: code.clone(),
                    worker_ref: text("worker_ref").unwrap_or_default(),
                    worker_name: text("worker_name").unwrap_or_default(),
                    expires_at: expires,
                    max_uses,
                    uses: 0,
                    revoked: false,
                });
                let mut reply = json!({"id": id, "code": format!("{}-{}", &code[..4], &code[4..]), "expires_at": expires, "ttl_seconds": minutes * 60, "max_uses": max_uses, "auto_approve": true});
                if forever {
                    reply["no_expiry"] = json!(true);
                }
                return (201, reply, vec![]);
            }
            let expires = st.server_time() + json_body.get("ttl_seconds").and_then(Value::as_i64).unwrap_or(600);
            st.codes.push((code.clone(), expires));
            (201, json!({"code": format!("{}-{}", &code[..4], &code[4..]), "expires_at": expires, "ttl_seconds": expires - st.server_time()}), vec![])
        }
        ("GET", "/v1/enrollment-codes") => {
            let at = st.server_time();
            let items: Vec<Value> = st
                .invitations
                .iter()
                .filter(|v| !v.revoked && v.expires_at > at && v.uses < v.max_uses)
                .map(|v| json!({"id": v.id, "code_hint": &v.code[4..], "worker_ref": v.worker_ref, "worker_name": v.worker_name,
                                "expires_at": v.expires_at, "max_uses": v.max_uses, "uses_left": v.max_uses - v.uses, "auto_approve": true,
                                "no_expiry": v.expires_at == 253_402_300_799}))
                .collect();
            (200, json!({"items": items}), vec![])
        }
        (m, p) if m == "DELETE" && p.starts_with("/v1/enrollment-codes/") => {
            let id = p.trim_start_matches("/v1/enrollment-codes/").to_string();
            match st.invitations.iter_mut().find(|v| v.id == id) {
                Some(v) => {
                    v.revoked = true;
                    (200, json!({"id": id, "revoked": true}), vec![])
                }
                None => error(404, "not_found", "no existe"),
            }
        }
        ("GET", "/v1/devices") => (200, json!({"items": st.devices.iter().map(|d| State::dev_json(d, st.expose_public_key)).collect::<Vec<_>>()}), vec![]),
        ("POST", "/v1/devices/rotate") => {
            let (Some(new_pk), Some(proof)) = (text("new_public_key").and_then(|k| unb64_array::<32>(&k)), text("proof")) else {
                return error(400, "bad_request", "faltan campos");
            };
            let new_id = short_id(&new_pk);
            let proof_ok = unb64(&proof)
                .and_then(|s| Signature::from_slice(&s).ok())
                .zip(VerifyingKey::from_bytes(&new_pk).ok())
                .is_some_and(|(s, k)| k.verify(format!("RELE1-ROTATE\n{device}\n{new_id}").as_bytes(), &s).is_ok());
            if !proof_ok {
                return error(400, "bad_request", "prueba de posesión inválida");
            }
            let enc = text("new_enc_public_key");
            let name = known.as_ref().map(|d| d.name.clone()).unwrap_or_default();
            for d in st.devices.iter_mut().filter(|d| d.id == device) {
                d.status = "revoked".into();
            }
            st.devices.push(Dev { id: new_id.clone(), pk: new_pk, enc, role: "office".into(), name, worker_ref: None, status: "active".into(), ..Default::default() });
            (200, json!({"device_id": new_id, "old_device_id": device, "status": "active"}), vec![])
        }
        ("GET", "/v1/pending") => {
            let since = q("since").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
            let limit = q("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(50).min(200);
            let mut items: Vec<Value> = st
                .messages
                .iter()
                .filter(|m| m.direction == "up" && m.seq > since && matches!(m.status.as_str(), "pending" | "received_by_office"))
                .map(|m| {
                    let mut v = State::msg_json(m, false);
                    v["device_name"] = json!(st.devices.iter().find(|d| d.id == m.device_id).map(|d| d.name.clone()));
                    v
                })
                .collect();
            let has_more = items.len() > limit;
            items.truncate(limit);
            let next = items.last().and_then(|i| i["seq"].as_i64()).unwrap_or(since);
            (200, json!({"items": items, "next_since": next, "has_more": has_more}), vec![])
        }
        ("POST", "/v1/devices/revoke") => error(404, "not_found", "ruta"),
        (m, p) if m == "POST" && p.starts_with("/v1/devices/") && p.ends_with("/revoke") => {
            let id = p.trim_start_matches("/v1/devices/").trim_end_matches("/revoke").to_string();
            match st.devices.iter_mut().find(|d| d.id == id) {
                Some(d) if d.role == "office" => error(400, "cannot_revoke_self", "use rotación"),
                Some(d) => {
                    d.status = "revoked".into();
                    (200, json!({"device_id": id, "status": "revoked"}), vec![])
                }
                None => error(404, "not_found", "no existe"),
            }
        }
        (m, p) if m == "GET" && p.starts_with("/v1/messages/") => {
            let id = p.trim_start_matches("/v1/messages/").to_string();
            match st.messages.iter_mut().find(|x| x.id == id && x.direction == "up") {
                Some(msg) => {
                    if msg.status == "pending" {
                        msg.status = "received_by_office".into();
                    }
                    (200, State::msg_json(msg, true), vec![])
                }
                None => error(404, "not_found", "no existe"),
            }
        }
        (m, p) if m == "POST" && p.starts_with("/v1/messages/") && p.ends_with("/ack") => {
            let id = p.trim_start_matches("/v1/messages/").trim_end_matches("/ack").to_string();
            match st.messages.iter_mut().find(|x| x.id == id && x.direction == "up") {
                Some(msg) => {
                    msg.status = "acked".into();
                    (200, json!({"id": id, "status": "acked", "acked_at": now()}), vec![])
                }
                None => error(404, "not_found", "no existe"),
            }
        }
        (m, p) if m == "PUT" && p.starts_with("/v1/config/") => {
            let target_device = p.trim_start_matches("/v1/config/").to_string();
            if !st.devices.iter().any(|d| d.id == target_device && d.status == "active" && d.role == "mobile") {
                return error(404, "not_found", "celular no existe");
            }
            let (Some(kind), Some(export_id), Some(body_text)) = (text("kind"), text("export_id"), text("body")) else {
                return error(400, "bad_request", "faltan campos");
            };
            if !["agenda", "config", "notice", "inventory"].contains(&kind.as_str()) {
                return error(400, "unknown_kind", "kind no permitido");
            }
            let encrypted = json_body.get("encrypted").and_then(Value::as_bool).unwrap_or(false);
            st.add_message(&target_device, "down", &kind, &export_id, encrypted, &body_text)
        }
        _ => error(405, "method_not_allowed", "método no soportado"),
    }
}

impl FakeRelay {
    pub fn start(bootstrap: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(State {
            epoch: "e_inicial0001".into(),
            store_kind: "postgres".into(),
            expires_at: None,
            bootstrap: bootstrap.into(),
            devices: vec![],
            codes: vec![],
            invitations: vec![],
            contract_11: false,
            contract_13: false,
            storage: (Some(1_000_000), 500_000_000),
            expose_public_key: false,
            max_per_worker: 3,
            first_office_open: false,
            open_window_closed: false,
            office_claimed: false,
            invite_no_expiry: false,
            messages: vec![],
            seq: 0,
            nonces: HashSet::new(),
            skew: 0,
            fail_next: 0,
            quota_pause: None,
            log: vec![],
        }));
        let shared = state.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut raw = Vec::new();
                let mut chunk = [0u8; 8192];
                let (head, body) = loop {
                    let read = stream.read(&mut chunk).unwrap_or(0);
                    raw.extend_from_slice(&chunk[..read]);
                    if let Some(end) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&raw[..end]).to_string();
                        let length = head
                            .lines()
                            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                            .unwrap_or(0);
                        if raw.len() >= end + 4 + length {
                            break (head, raw[end + 4..end + 4 + length].to_vec());
                        }
                    }
                    if read == 0 {
                        break (String::new(), Vec::new());
                    }
                };
                let mut lines = head.lines();
                let mut first = lines.next().unwrap_or_default().split_whitespace();
                let (method, target) = (first.next().unwrap_or_default().to_string(), first.next().unwrap_or_default().to_string());
                let headers: Vec<(String, String)> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_string(), v.trim().to_string())).collect();
                let (status, json_reply, extra) = handle(&shared, &method, &target, &headers, &body);
                let text = json_reply.to_string();
                let extra: String = extra.iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect();
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{text}",
                    text.len()
                );
            }
        });
        Self { url, state }
    }

    /// Un celular ya dado de alta (como si hubiera usado un código). Devuelve su id.
    pub fn add_phone(&self, name: &str, worker_ref: Option<&str>, enc_public_key: Option<&[u8; 32]>) -> String {
        let mut st = self.state.lock().unwrap();
        let id = format!("{:032x}", st.devices.len() + 1);
        st.devices.push(Dev {
            id: id.clone(),
            pk: [0u8; 32],
            enc: enc_public_key.map(|k| b64(k)),
            role: "mobile".into(),
            name: name.into(),
            worker_ref: worker_ref.map(str::to_string),
            status: "active".into(),
            ..Default::default()
        });
        id
    }

    /// El celular envía un mensaje (`POST /v1/outbox`). Devuelve el id del mensaje.
    pub fn phone_sends(&self, device_id: &str, kind: &str, export_id: &str, body: &str, encrypted: bool) -> String {
        let reply = self.state.lock().unwrap().add_message(device_id, "up", kind, export_id, encrypted, body);
        reply.1["id"].as_str().unwrap_or_default().to_string()
    }

    pub fn status_of(&self, message_id: &str) -> Option<String> {
        self.state.lock().unwrap().messages.iter().find(|m| m.id == message_id).map(|m| m.status.clone())
    }

    pub fn count(&self, entry: &str) -> usize {
        self.state.lock().unwrap().log.iter().filter(|l| l.as_str() == entry).count()
    }

    pub fn down_messages(&self, device_id: &str) -> Vec<Msg> {
        self.state.lock().unwrap().messages.iter().filter(|m| m.direction == "down" && m.device_id == device_id).cloned().collect()
    }

    /// El relé pierde todo y arranca con otra época (reinicio con memoria, base nueva o restaurada).
    pub fn reset_store(&self, new_epoch: &str) {
        let mut st = self.state.lock().unwrap();
        st.epoch = new_epoch.into();
        st.devices.clear();
        st.messages.clear();
        st.codes.clear();
    }

    /// Cambia de época SIN perder el registro de dispositivos (restauración de una copia).
    pub fn change_epoch_keep_devices(&self, new_epoch: &str) {
        self.state.lock().unwrap().epoch = new_epoch.into();
    }
}
