//! Casos de uso del relé contra el DOBLE FIEL (`fake_relay.rs`): firma real, reloj, nonce, estados,
//! idempotencia. Y, con variables de entorno, el servidor REAL del relé (`contra_el_servidor_real`).
//!
//! Corren con `node scripts/probar-bd.mjs --lib relay_tests`. Se ejecutan de una en una (comparten
//! el estado global del relé y el almacén de claves de prueba).

use std::time::{Duration, Instant};

use chrono::Local;
use serde_json::{json, Value};
use sqlx::PgPool;

use super::config::{self, Mode};
use super::fake_relay::FakeRelay;
use super::runtime::{self, Runtime, POLL_CAP_PER_DAY};
use super::sync::secret_store;
use super::wire::{b64, unb64_array};
use super::{envelope, secrets::Keys};
use crate::modules::drive_sync::publish;
use crate::modules::drive_sync::service::{self, DriveAck, DriveFile};
use crate::modules::drive_sync::testing::{fake_script, SCAN_GATE as GATE};
use crate::modules::sales::workday_import::import_workday_sales;

const BOOT: &str = "codigo-de-arranque-de-prueba-123456";
const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;

async fn fresh() -> tokio::sync::MutexGuard<'static, ()> {
    let guard = GATE.lock().await;
    rt(|r| {
        *r = Runtime::default();
        r.poll_gap_override = Some(Duration::ZERO);
        r.devices_gap_override = Some(Duration::ZERO);
    });
    secret_store().delete().unwrap();
    // La publicación no crea invitaciones sola (la capacidad está encendida): cada prueba lo pide si lo necesita.
    auto::suspend_publishing_links(true);
    guard
}

fn rt<R>(f: impl FnOnce(&mut Runtime) -> R) -> R {
    let shared = runtime::global();
    let mut guard = shared.lock().unwrap();
    f(&mut guard)
}

fn workday(export_id: &str, quantity: i64) -> Value {
    let total = PRICE * quantity;
    json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": format!("movil-{export_id}") },
        "worker": { "id": "w1", "name": "Andrés Rojas" }, "route": null,
        "shift": { "id": format!("shift-{export_id}"), "opened_at": "2026-12-09T09:00:00-05:00", "closed_at": "2026-12-09T09:01:00-05:00",
                   "timezone": "America/Bogota", "start_location": null, "end_location": null, "breaks": [] },
        "cash": null,
        "customers_registered": [{ "key": "local:store-1", "registered_at": "2026-12-09T09:00:00-05:00", "name": "Tienda La Esquina",
            "document_type": null, "document_number": null, "phone": null, "email": null, "address": "Calle 4", "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": "w1" }],
        "visits": [{ "id": format!("visit-{export_id}"), "sequence": 1, "planned_stop": null, "customer_key": "local:store-1", "customer_name": "Tienda La Esquina",
            "arrived_at": "2026-12-09T09:00:00-05:00", "departed_at": null, "checkin_method": "manual", "location": null,
            "outcome": "invoiced", "no_sale_reason": null, "notes": null }],
        "sales": [{ "id": format!("sale-{export_id}"), "invoice": format!("W1-{export_id}"), "visit_id": format!("visit-{export_id}"), "customer_key": "local:store-1",
            "created_at": "2026-12-09T09:00:00-05:00", "observations": null, "status": "completed",
            "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [{ "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": quantity, "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total }],
            "payments": [{ "method": "cash", "amount": total }] }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

async fn seed_catalog(pool: &PgPool) {
    let category_id: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id").fetch_one(pool).await.unwrap();
    let product_id: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu 80 g') RETURNING id")
        .bind(category_id).fetch_one(pool).await.unwrap();
    sqlx::query("INSERT INTO product_variants (product_id, attributes, barcode, price, stock) VALUES ($1, '{}'::jsonb, $2, $3, 10)")
        .bind(product_id).bind(BARCODE).bind(PRICE).execute(pool).await.unwrap();
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('w1', 'Andrés Rojas')").execute(pool).await.unwrap();
}

async fn stock(pool: &PgPool) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1").bind(BARCODE).fetch_one(pool).await.unwrap()
}

async fn sales(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM sales").fetch_one(pool).await.unwrap()
}

async fn rows(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM drive_sync_files").fetch_one(pool).await.unwrap()
}

/// Relé nuevo con el PC ya registrado y el transporte elegido. Sin firma obligatoria (para importar
/// jornadas de prueba sin firmar).
async fn setup(pool: &PgPool, mode: Mode) -> FakeRelay {
    let relay = FakeRelay::start(BOOT);
    config::enroll(pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    config::set_mode(pool, mode).await.unwrap();
    crate::modules::sales::workday_devices::set_require_signature(pool, false).await.unwrap();
    relay
}

async fn ack(pool: &PgPool, file: &DriveFile, outcome: &str) {
    let results = service::ack(
        pool,
        vec![DriveAck {
            relative_path: file.relative_path.clone(),
            sha256: file.sha256.clone(),
            outcome: outcome.into(),
            reason: (outcome != "processed").then(|| "motivo de prueba".to_string()),
            export_ids: None,
        }],
    )
    .await
    .unwrap();
    assert!(results.iter().all(|r| r.ok), "{results:?}");
}

/// Simula que pasó tiempo desde la última publicación al relé (reloj simulado: se retrocede `published_at`).
async fn age_targets(pool: &PgPool, secs: i64) {
    sqlx::query("UPDATE drive_publish_targets SET published_at = published_at - make_interval(secs => $1::DOUBLE PRECISION) WHERE target LIKE 'relay:%'")
        .bind(secs)
        .execute(pool)
        .await
        .unwrap();
}

fn live(relay: &FakeRelay, device: &str, kind: &str) -> Vec<super::fake_relay::Msg> {
    relay.down_messages(device).into_iter().filter(|m| m.kind == kind && m.ack_reason.is_none()).collect()
}

fn office_public(relay: &FakeRelay) -> [u8; 32] {
    let st = relay.state.lock().unwrap();
    unb64_array(st.devices.iter().find(|d| d.role == "office" && d.status == "active").unwrap().enc.as_deref().unwrap()).unwrap()
}

// ---------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn el_alta_guarda_las_claves_fuera_de_la_base_y_no_guarda_el_codigo(pool: PgPool) {
    let _gate = fresh().await;
    let relay = FakeRelay::start(BOOT);
    // Sin https: ni siquiera se generan claves.
    let bad = config::enroll(&pool, secret_store(), "http://rele.ejemplo.com".into(), BOOT.into()).await.unwrap_err();
    assert!(bad.to_string().contains("https"), "{bad}");
    assert!(secret_store().get().unwrap().is_none());
    // Código de arranque equivocado.
    let wrong = config::enroll(&pool, secret_store(), relay.url.clone(), "otro-codigo-cualquiera-123".into()).await.unwrap_err();
    assert!(wrong.to_string().contains("código de arranque"), "{wrong}");
    assert!(!wrong.to_string().contains("otro-codigo"));

    let status = config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    assert!(status.enrolled && status.mode == "relay", "sin Drive configurado, el relé solo; con Drive, ambos");
    let keys = Keys::load(&*secret_store()).unwrap().unwrap();
    let device = status.device_id.clone().unwrap();
    assert_eq!(device, super::wire::device_id_of(&super::wire::signing_key(&keys.ed)));
    // El relé conoce al PC con su clave de cifrado (office-key).
    assert_eq!(office_public(&relay), envelope::public_of(&keys.current_x()));
    // Ni las claves ni el código de arranque están en la base.
    let dump: String = sqlx::query_scalar("SELECT row_to_json(s)::text FROM drive_sync_settings s").fetch_one(&pool).await.unwrap();
    assert!(!dump.contains(&b64(&keys.ed)) && !dump.contains(&b64(&keys.current_x())) && !dump.contains(BOOT), "{dump}");
    let audit_text: String = sqlx::query_scalar("SELECT COALESCE(string_agg(row_to_json(a)::text, ' '), '') FROM audit_events a").fetch_one(&pool).await.unwrap();
    assert!(!audit_text.contains(BOOT) && !audit_text.contains(&b64(&keys.ed)));
    // Repetir el alta con la misma clave no rompe nada (el relé dice device_exists y se confirma).
    let again = config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    assert_eq!(again.device_id, status.device_id);
}

#[sqlx::test(migrations = "./migrations")]
async fn una_jornada_del_rele_se_importa_se_confirma_y_no_vuelve(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = FakeRelay::start(BOOT);
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    // Activar el relé exige firma de jornadas (como con Drive).
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    let policy: bool = sqlx::query_scalar("SELECT require_signature FROM workday_sync_policy WHERE id = 1").fetch_one(&pool).await.unwrap();
    assert!(policy, "al activar el relé se exige firma");
    crate::modules::sales::workday_devices::set_require_signature(&pool, false).await.unwrap();

    let original = workday("exp-w1-1", 2);
    let body = serde_json::to_string(&original).unwrap();
    let message = relay.phone_sends(&phone, "workday", "exp-w1-1", &body, false);

    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!((status.ready, status.errors, status.processed), (1, 0, 0));
    assert_eq!(status.transport_mode, "relay");
    assert_eq!(sales(&pool).await, 0, "el escáner no importa");
    // Para fijar su huella el PC ya bajó el cuerpo: el relé lo ve «recibido por la oficina», aún sin confirmar.
    assert_eq!(relay.status_of(&message).as_deref(), Some("received_by_office"));
    let pending = service::fetch_new(&pool).await.unwrap();
    assert_eq!(pending.len(), 1);
    assert!(pending[0].relative_path.starts_with("jornadas/w1/relay_m_"), "{}", pending[0].relative_path);
    assert_eq!(pending[0].raw, body, "el cuerpo llega byte a byte");
    assert_eq!(relay.status_of(&message).as_deref(), Some("received_by_office"));

    // Escanear de nuevo no duplica ni baja otra vez el cuerpo.
    let gets_before = relay.count(&format!("GET /v1/messages/{message}"));
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 1);
    assert_eq!(relay.count(&format!("GET /v1/messages/{message}")), gets_before);

    // «Agregar»: importación real y confirmación → ack en el relé.
    let report = import_workday_sales(&pool, serde_json::from_str(&pending[0].raw).unwrap()).await.unwrap();
    assert_eq!((sales(&pool).await, stock(&pool).await), (1, 8));
    ack(&pool, &pending[0], "processed").await;
    assert_eq!(relay.status_of(&message).as_deref(), Some("acked"));
    assert!(service::fetch_new(&pool).await.unwrap().is_empty());
    assert_eq!(report.imported.len(), 1);

    // El cursor avanzó: el siguiente sondeo no vuelve a listar lo viejo.
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(service::status(&pool).await.unwrap().processed, 1);
    assert!(rt(|r| r.since) > 0);
    // Si el celular reenvía la misma jornada (mismo export_id y contenido) el relé responde duplicado.
    assert_eq!(relay.phone_sends(&phone, "workday", "exp-w1-1", &body, false), message);
}

#[sqlx::test(migrations = "./migrations")]
async fn una_jornada_cifrada_llega_en_claro_y_una_ilegible_no_se_confirma_y_deja_rastro(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    let plain = serde_json::to_string(&workday("exp-w1-1", 1)).unwrap();
    let sealed = envelope::seal(plain.as_bytes(), &office_public(&relay), "workday", "exp-w1-1").unwrap();
    let _ok = relay.phone_sends(&phone, "workday", "exp-w1-1", &sealed, true);
    // Sobre cifrado para OTRA clave (p. ej. el celular cifró con una office-key vieja) y texto corrupto.
    let wrong_key = envelope::seal(plain.as_bytes(), &envelope::public_of(&[3u8; 32]), "workday", "exp-w1-2").unwrap();
    let unreadable = relay.phone_sends(&phone, "workday", "exp-w1-2", &wrong_key, true);
    let garbage = relay.phone_sends(&phone, "workday", "exp-w1-3", "esto ni es un sobre", true);
    // Un sobre alterado en un carácter del texto cifrado.
    let tampered = sealed.replacen("\"ct\":\"", "\"ct\":\"AA", 1);
    let altered = relay.phone_sends(&phone, "workday", "exp-w1-4", &tampered, true);

    // H-03: solo la legible llega a la importación; las otras tres quedan `unreadable`.
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!((status.ready, status.unreadable), (1, 3));
    let files = service::fetch_new(&pool).await.unwrap();
    assert_eq!(files.len(), 1, "lo ilegible no se ofrece a la importación");
    assert_eq!(files[0].raw, plain, "el PC descifra con su clave");
    // Aviso visible en el panel de sincronización (con el motivo y qué hacer).
    let alerts = config::status(&pool).await.unwrap().alerts;
    let alert = alerts.iter().find(|a| a.code == "messages_unreadable").expect("alerta de mensajes ilegibles");
    assert!(alert.message.contains("3 mensaje(s)") && alert.message.contains("Qué hacer"), "{}", alert.message);
    // NUNCA se confirman en el relé: siguen pendientes y el reenvío del celular no sería «duplicado».
    for bad in [&unreadable, &garbage, &altered] {
        assert_ne!(relay.status_of(bad).as_deref(), Some("acked"), "{bad}");
    }
    // Aunque algo (el front, una versión vieja) intente rechazarlo, el ack no llega al relé.
    let bad_path: String = sqlx::query_scalar("SELECT relative_path FROM drive_sync_files WHERE state = 'unreadable' ORDER BY relative_path LIMIT 1")
        .fetch_one(&pool).await.unwrap();
    let bad_sha: String = sqlx::query_scalar("SELECT sha256 FROM drive_sync_files WHERE relative_path = $1").bind(&bad_path).fetch_one(&pool).await.unwrap();
    let forced = service::ack(&pool, vec![DriveAck { relative_path: bad_path.clone(), sha256: bad_sha, outcome: "rejected".into(), reason: Some("x".into()), export_ids: None }]).await.unwrap();
    assert!(forced.iter().all(|r| r.ok), "{forced:?}");
    for bad in [&unreadable, &garbage, &altered] {
        assert_ne!(relay.status_of(bad).as_deref(), Some("acked"), "{bad}");
    }
    // Sin bucle de pedidos: el reintento espera (el segundo escaneo no vuelve a bajar el mensaje).
    let gets = |relay: &FakeRelay| [&unreadable, &garbage, &altered].iter().map(|m| relay.count(&format!("GET /v1/messages/{m}"))).sum::<usize>();
    let before = gets(&relay);
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(gets(&relay), before, "no se pide de nuevo antes de tiempo");
    assert_eq!(service::fetch_new(&pool).await.unwrap().len(), 1);
    let rejected: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM drive_sync_files WHERE state = 'rejected'").fetch_one(&pool).await.unwrap();
    assert_eq!(rejected, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn lo_ilegible_se_reintenta_y_se_importa_cuando_el_pc_recupera_la_clave(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    rt(|r| r.unreadable_gap_override = Some(Duration::ZERO));
    // El celular cifró con una clave de oficina que este PC ya no tiene (PC reinstalado).
    let lost_secret = [7u8; 32];
    let plain = serde_json::to_string(&workday("exp-w1-9", 1)).unwrap();
    let sealed = envelope::seal(plain.as_bytes(), &envelope::public_of(&lost_secret), "workday", "exp-w1-9").unwrap();
    let message = relay.phone_sends(&phone, "workday", "exp-w1-9", &sealed, true);

    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!((status.ready, status.unreadable), (0, 1));
    assert_ne!(relay.status_of(&message).as_deref(), Some("acked"));
    assert_eq!(sales(&pool).await, 0);
    // Otro ciclo: sigue igual (un solo aviso, sin duplicar filas).
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(rows(&pool).await, 1);

    // El administrador restaura el respaldo de claves: el siguiente ciclo lo abre y lo ofrece.
    let mut keys = Keys::load(&*secret_store()).unwrap().unwrap();
    keys.x.push(lost_secret);
    keys.save(&*secret_store()).unwrap();
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!((status.ready, status.unreadable), (1, 0), "el aviso desaparece al poder abrirlo");
    let files = service::fetch_new(&pool).await.unwrap();
    assert_eq!(files[0].raw, plain);
    ack(&pool, &files[0], "processed").await;
    assert_eq!(relay.status_of(&message).as_deref(), Some("acked"));
}

#[sqlx::test(migrations = "./migrations")]
async fn la_misma_jornada_por_drive_y_por_rele_no_se_duplica(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let (drive_url, drive_files) = fake_script();
    sqlx::query("UPDATE drive_sync_settings SET remote_url = $1 WHERE id = 1").bind(&drive_url).execute(&pool).await.unwrap();
    let relay = FakeRelay::start(BOOT);
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    config::set_mode(&pool, Mode::Both).await.unwrap();
    crate::modules::sales::workday_devices::set_require_signature(&pool, false).await.unwrap();
    let phone = relay.add_phone("Andrés", Some("w1"), None);

    let body = serde_json::to_string(&workday("exp-w1-1", 2)).unwrap();
    drive_files.lock().unwrap().insert("jornadas/w1/Jornada_w1_20261209_ab12cd34.json".into(), body.clone());
    // Mismo contenido pero formateado distinto (otra huella): solo la idempotencia por export_id lo frena.
    let pretty = serde_json::to_string_pretty(&workday("exp-w1-1", 2)).unwrap();
    let message = relay.phone_sends(&phone, "workday", "exp-w1-1", &pretty, false);

    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(status.ready, 2, "las dos copias se ofrecen");
    let files = service::fetch_new(&pool).await.unwrap();
    assert_eq!(files.len(), 2);
    let mut outcomes = Vec::new();
    for file in &files {
        let report = import_workday_sales(&pool, serde_json::from_str(&file.raw).unwrap()).await.unwrap();
        outcomes.push(report.replayed);
        ack(&pool, file, "processed").await;
    }
    outcomes.sort();
    assert_eq!(outcomes, vec![false, true], "una se importa y la otra es una repetición");
    assert_eq!((sales(&pool).await, stock(&pool).await), (1, 8), "nada se duplica");
    assert_eq!(relay.status_of(&message).as_deref(), Some("acked"), "el relé queda cerrado");
    assert!(!drive_files.lock().unwrap().keys().any(|k| k.starts_with("jornadas/")), "Drive quedó cerrado");

    // Después, el celular reenvía por el relé lo que ya se importó (idéntico a lo de Drive): ni se ofrece.
    let again = relay.phone_sends(&phone, "workday", "exp-w1-1-reenvio", &body, false);
    drive_files.lock().unwrap().insert("jornadas/w1/Jornada_w1_copia.json".into(), body.clone());
    let status = service::scan_once(None, &pool).await.unwrap();
    // La copia idéntica a la de Drive ya procesada se confirma sola en ambos medios.
    assert_eq!(status.ready, 0, "{status:?}");
    assert_eq!(relay.status_of(&again).as_deref(), Some("acked"));
}

#[sqlx::test(migrations = "./migrations")]
async fn con_el_rele_caido_drive_sigue_y_el_rele_se_recupera(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let (drive_url, drive_files) = fake_script();
    sqlx::query("UPDATE drive_sync_settings SET remote_url = $1 WHERE id = 1").bind(&drive_url).execute(&pool).await.unwrap();
    let relay = FakeRelay::start(BOOT);
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    config::set_mode(&pool, Mode::Both).await.unwrap();
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    drive_files.lock().unwrap().insert("jornadas/w1/Jornada_w1_a.json".into(), serde_json::to_string(&workday("exp-d", 1)).unwrap());
    relay.phone_sends(&phone, "workday", "exp-r", &serde_json::to_string(&workday("exp-r", 1)).unwrap(), false);

    relay.state.lock().unwrap().fail_next = 20;
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(status.ready, 1, "Drive sigue aunque el relé no responda");
    let fails = rt(|r| r.fail_streak);
    assert!(fails >= 1);
    // Tras errores hay retroceso: otro escaneo inmediato no martilla al relé.
    let before = relay.count("GET /v1/status") + relay.count("GET /v1/pending");
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(relay.count("GET /v1/status") + relay.count("GET /v1/pending"), before, "en retroceso no se pregunta");

    // Se recupera: el mensaje que esperaba en el relé ahora llega, y el contador de fallos se limpia.
    relay.state.lock().unwrap().fail_next = 0;
    rt(|r| r.reset_backoff());
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(status.ready, 2);
    assert_eq!(rt(|r| r.fail_streak), 0);
    let relay_status = config::status(&pool).await.unwrap();
    assert!(relay_status.alerts.iter().all(|a| a.code != "unreachable"), "{:?}", relay_status.alerts);
}

#[sqlx::test(migrations = "./migrations")]
async fn un_rele_inalcanzable_da_una_alerta_visible(pool: PgPool) {
    let _gate = fresh().await;
    let relay = setup(&pool, Mode::Relay).await;
    relay.state.lock().unwrap().fail_next = 1000;
    for _ in 0..4 {
        rt(|r| r.reset_backoff());
        let _ = service::scan_once(None, &pool).await;
    }
    let status = config::status(&pool).await.unwrap();
    assert!(status.alerts.iter().any(|a| a.code == "unreachable"), "{:?}", status.alerts);
    assert!(service::status(&pool).await.unwrap().last_error.is_some(), "en solo-relé el error se ve en el estado");
}

#[sqlx::test(migrations = "./migrations")]
async fn la_cuota_diaria_avisa_al_70_y_corta_al_tope(pool: PgPool) {
    let _gate = fresh().await;
    let relay = setup(&pool, Mode::Relay).await;
    let today = Local::now().date_naive();
    let set = |count: i32| {
        let pool = pool.clone();
        async move {
            sqlx::query("UPDATE drive_sync_settings SET relay_poll_day = $1, relay_poll_count = $2 WHERE id = 1").bind(today).bind(count).execute(&pool).await.unwrap();
        }
    };
    set(100).await;
    assert!(config::status(&pool).await.unwrap().alerts.is_empty());
    set(2015).await;
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| a.code != "quota_70"));
    set(2016).await;
    let alerts = config::status(&pool).await.unwrap().alerts;
    assert!(alerts.iter().any(|a| a.code == "quota_70" && a.level == "warning"), "{alerts:?}");
    set(POLL_CAP_PER_DAY as i32).await;
    assert!(config::status(&pool).await.unwrap().alerts.iter().any(|a| a.code == "quota_reached" && a.level == "critical"));

    // Con el contador al tope, el PC deja de sondear (y no toca al relé).
    rt(|r| *r = Runtime::default());
    rt(|r| {
        r.poll_gap_override = Some(Duration::ZERO);
        r.devices_gap_override = Some(Duration::ZERO);
    });
    sqlx::query("UPDATE drive_sync_settings SET relay_since = 0 WHERE id = 1").execute(&pool).await.unwrap();
    let polls_before = relay.count("GET /v1/pending");
    let status = service::scan_once(None, &pool).await.unwrap();
    assert!(status.last_error.as_deref().unwrap_or_default().contains("tope diario"), "{:?}", status.last_error);
    assert_eq!(relay.count("GET /v1/pending"), polls_before);
    // Al día siguiente los contadores se reinician.
    sqlx::query("UPDATE drive_sync_settings SET relay_poll_day = $1 WHERE id = 1").bind(today.pred_opt().unwrap()).execute(&pool).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| !a.code.starts_with("quota")));
}

#[sqlx::test(migrations = "./migrations")]
async fn si_el_rele_pierde_sus_datos_hay_alerta_cursor_a_cero_y_se_vuelve_a_publicar(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = FakeRelay::start(BOOT);
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    let published = relay.down_messages(&phone).len();
    assert!(published >= 2, "agenda/configuración/inventario salieron al activar el relé ({published})");
    service::scan_once(None, &pool).await.unwrap();
    rt(|r| r.since = 77);

    // El relé restauró una copia: otra época, los celulares siguen registrados.
    tokio::time::sleep(Duration::from_millis(1100)).await;
    relay.change_epoch_keep_devices("e_restaurada1");
    rt(|r| r.status_at = None);
    service::scan_once(None, &pool).await.unwrap();
    let status = config::status(&pool).await.unwrap();
    let alert = status.alerts.iter().find(|a| a.code == "epoch_changed").unwrap_or_else(|| panic!("{:?}", status.alerts));
    assert_eq!(alert.level, "critical");
    assert_eq!(status.store_epoch.as_deref(), Some("e_restaurada1"));
    assert_eq!(rt(|r| r.since), 0, "cursor a 0");
    // Vuelve a publicar a cada celular (en segundo plano).
    let started = Instant::now();
    while relay.down_messages(&phone).len() < published * 2 && started.elapsed() < Duration::from_secs(20) {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(relay.down_messages(&phone).len() >= published * 2, "no se republicó: {}", relay.down_messages(&phone).len());
    // «Entendido» apaga la alerta.
    let cleared = config::dismiss_epoch_alert(&pool).await.unwrap();
    assert!(cleared.alerts.iter().all(|a| a.code != "epoch_changed"));
}

#[sqlx::test(migrations = "./migrations")]
async fn alertas_de_almacen_en_memoria_y_base_por_caducar(pool: PgPool) {
    let _gate = fresh().await;
    let relay = setup(&pool, Mode::Relay).await;
    {
        let mut st = relay.state.lock().unwrap();
        st.store_kind = "memory".into();
        st.expires_at = Some(chrono::Utc::now().timestamp() + 5 * 86_400);
    }
    let test = config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(test.reachable && test.enrolled, "{test:?}");
    assert_eq!(test.store_kind.as_deref(), Some("memory"));
    let alerts = config::status(&pool).await.unwrap().alerts;
    assert!(alerts.iter().any(|a| a.code == "store_memory" && a.level == "critical"), "{alerts:?}");
    assert!(alerts.iter().any(|a| a.code == "store_expiring" && a.level == "warning"), "{alerts:?}");
    // A 2 días o menos es rojo; vencida, también.
    relay.state.lock().unwrap().expires_at = Some(chrono::Utc::now().timestamp() + 86_400);
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().any(|a| a.code == "store_expiring" && a.level == "critical"));
    relay.state.lock().unwrap().expires_at = Some(chrono::Utc::now().timestamp() - 10);
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().any(|a| a.code == "store_expired"));
    // Sin motivo de alarma no hay alertas.
    {
        let mut st = relay.state.lock().unwrap();
        st.store_kind = "postgres".into();
        st.expires_at = None;
    }
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn el_reloj_del_pc_desfasado_se_calibra_solo(pool: PgPool) {
    let _gate = fresh().await;
    let relay = FakeRelay::start(BOOT);
    relay.state.lock().unwrap().skew = 3600;
    let status = config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    assert!(status.enrolled);
    let offset = rt(|r| r.clock_offset);
    assert!((3590..=3610).contains(&offset), "{offset}");
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    relay.add_phone("Andrés", Some("w1"), None);
    // Las siguientes peticiones ya salen calibradas, sin reintento.
    let test = config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(test.reachable);
    assert!(test.message.contains("difiere"), "avisa del desfase: {}", test.message);
}

#[sqlx::test(migrations = "./migrations")]
async fn si_el_rele_olvida_al_pc_se_pide_volver_a_registrarlo(pool: PgPool) {
    let _gate = fresh().await;
    let relay = setup(&pool, Mode::Relay).await;
    relay.reset_store("e_nueva0000001");
    rt(|r| {
        r.status_at = None;
        r.reset_backoff();
    });
    let _ = service::scan_once(None, &pool).await;
    let status = config::status(&pool).await.unwrap();
    let alert = status.alerts.iter().find(|a| a.code == "pc_rejected").unwrap_or_else(|| panic!("{:?}", status.alerts));
    assert!(alert.message.contains("código de arranque"), "{}", alert.message);
    // No insiste: queda en retroceso.
    let calls = relay.count("GET /v1/status");
    let _ = service::scan_once(None, &pool).await;
    assert_eq!(relay.count("GET /v1/status"), calls);
    // Se vuelve a registrar con el código de arranque y todo sigue.
    let again = config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    assert!(again.enrolled);
    assert!(service::scan_once(None, &pool).await.is_ok());
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| a.code != "pc_rejected"));
}

#[sqlx::test(migrations = "./migrations")]
async fn publicacion_a_cada_celular_cifrada_sin_repetir_lo_que_no_cambio(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = FakeRelay::start(BOOT);
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let phone_seed = [5u8; 32];
    let ana = relay.add_phone("Andrés", Some("w1"), Some(&envelope::public_of(&phone_seed)));
    let sin_clave = relay.add_phone("Otro celular", Some("w1"), None);
    let sin_vendedor = relay.add_phone("Sin vendedor", None, None);
    config::set_mode(&pool, Mode::Relay).await.unwrap();

    let first = relay.down_messages(&ana);
    let kinds: Vec<&str> = first.iter().map(|m| m.kind.as_str()).collect();
    assert!(kinds.contains(&"agenda") && kinds.contains(&"config") && kinds.contains(&"inventory"), "{kinds:?}");
    // Hacia el celular todo va en claro (`encrypted:false`), aunque tenga clave registrada.
    let _ = phone_seed;
    let setup_msg = first.iter().find(|m| m.export_id.starts_with("config-")).unwrap();
    assert!(!setup_msg.encrypted);
    let setup: Value = serde_json::from_str(&setup_msg.body).unwrap();
    assert_eq!(setup["format"], "cashflow-worker-setup");
    assert_eq!(setup["worker"]["id"], "w1");
    let open_one = relay.down_messages(&sin_clave);
    assert_eq!(open_one.len(), first.len(), "dos celulares del mismo vendedor reciben lo mismo");
    assert!(open_one.iter().all(|m| !m.encrypted));
    let setup_open: Value = serde_json::from_str(&open_one.iter().find(|m| m.export_id.starts_with("config-")).unwrap().body).unwrap();
    assert_eq!(setup_open["format"], "cashflow-worker-setup");
    let inventory = open_one.iter().find(|m| m.export_id.starts_with("inventory-")).unwrap();
    assert!(serde_json::from_str::<Value>(&inventory.body).unwrap()["products"].is_array());
    assert!(relay.down_messages(&sin_vendedor).is_empty(), "sin vendedor no hay a quién publicar");

    // Sin cambios: no se repite nada.
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(report.published.is_empty() && report.errors.is_empty(), "{report:?}");
    assert_eq!(relay.down_messages(&ana).len(), first.len());
    // Cambia el nombre del negocio: solo se reenvía la configuración (pasada la ventana de coalescencia).
    sqlx::query("UPDATE app_settings SET business_name = 'Dulces del Sur' WHERE id = 1").execute(&pool).await.unwrap();
    age_targets(&pool, 10 * 60).await;
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(report.errors.is_empty(), "{report:?}");
    let after = relay.down_messages(&ana);
    assert_eq!(after.len(), first.len() + 1, "{:?}", report.published);
    assert!(after.last().unwrap().export_id.starts_with("config-"));
}

#[sqlx::test(migrations = "./migrations")]
async fn un_celular_revocado_ya_no_recibe_pero_sus_jornadas_siguen_disponibles(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    let message = relay.phone_sends(&phone, "workday", "exp-w1-1", &serde_json::to_string(&workday("exp-w1-1", 1)).unwrap(), false);
    let listed = config::phones(&pool, secret_store()).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert!(config::revoke(&pool, secret_store(), "no es un id!".into()).await.is_err());
    let after = config::revoke(&pool, secret_store(), phone.clone()).await.unwrap();
    assert_eq!(after[0].status, "revoked");
    // No se le publica más.
    let before = relay.down_messages(&phone).len();
    sqlx::query("UPDATE app_settings SET business_name = 'Otro nombre' WHERE id = 1").execute(&pool).await.unwrap();
    publish::publish_all(&pool, "prueba").await.unwrap();
    assert_eq!(relay.down_messages(&phone).len(), before);
    // Lo que ya había enviado sigue llegando al PC.
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 1);
    assert_eq!(service::fetch_new(&pool).await.unwrap().len(), 1);
    assert_eq!(relay.status_of(&message).as_deref(), Some("received_by_office"));
}

#[sqlx::test(migrations = "./migrations")]
async fn dos_celulares_del_mismo_vendedor_aportan_sus_jornadas(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let a = relay.add_phone("Celular A", Some("w1"), None);
    let b = relay.add_phone("Celular B", Some("w1"), None);
    relay.phone_sends(&a, "workday", "exp-a", &serde_json::to_string(&workday("exp-a", 1)).unwrap(), false);
    relay.phone_sends(&b, "workday", "exp-b", &serde_json::to_string(&workday("exp-b", 1)).unwrap(), false);
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 2);
    let files = service::fetch_new(&pool).await.unwrap();
    assert!(files.iter().all(|f| f.relative_path.starts_with("jornadas/w1/")));
    for file in &files {
        import_workday_sales(&pool, serde_json::from_str(&file.raw).unwrap()).await.unwrap();
        ack(&pool, file, "processed").await;
    }
    assert_eq!(stock(&pool).await, 8);
}

#[sqlx::test(migrations = "./migrations")]
async fn un_fallo_a_mitad_de_importacion_no_confirma_y_se_reintenta(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    let message = relay.phone_sends(&phone, "workday", "exp-w1-1", &serde_json::to_string(&workday("exp-w1-1", 1)).unwrap(), false);
    service::scan_once(None, &pool).await.unwrap();
    let file = service::fetch_new(&pool).await.unwrap().remove(0);
    ack(&pool, &file, "error").await;
    assert_ne!(relay.status_of(&message).as_deref(), Some("acked"), "con error no se confirma en el relé");
    // Reaparece en la lista de pendientes (estado error) y el siguiente sondeo no la duplica.
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(rows(&pool).await, 1);
    let again = service::fetch_new(&pool).await.unwrap();
    assert_eq!(again.len(), 1);
    import_workday_sales(&pool, serde_json::from_str(&again[0].raw).unwrap()).await.unwrap();
    ack(&pool, &again[0], "processed").await;
    assert_eq!(relay.status_of(&message).as_deref(), Some("acked"));
}

#[sqlx::test(migrations = "./migrations")]
async fn cambiar_de_transporte_con_cola_pendiente_no_pierde_ni_duplica(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    let message = relay.phone_sends(&phone, "workday", "exp-w1-1", &serde_json::to_string(&workday("exp-w1-1", 1)).unwrap(), false);
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(rows(&pool).await, 1);
    // Pasa a Drive (sin configurar): el relé deja de sondearse, la cola local queda como está.
    let polls = relay.count("GET /v1/pending");
    let status = config::set_mode(&pool, Mode::Drive).await.unwrap();
    assert_eq!(status.mode, "drive");
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(relay.count("GET /v1/pending"), polls, "con Drive no se sondea el relé");
    assert_eq!(rows(&pool).await, 1);
    // Vuelve al relé: el cursor se reinicia, lo pendiente reaparece sin duplicarse y se confirma.
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    crate::modules::sales::workday_devices::set_require_signature(&pool, false).await.unwrap();
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(rows(&pool).await, 1);
    let file = service::fetch_new(&pool).await.unwrap().remove(0);
    import_workday_sales(&pool, serde_json::from_str(&file.raw).unwrap()).await.unwrap();
    ack(&pool, &file, "processed").await;
    assert_eq!(relay.status_of(&message).as_deref(), Some("acked"));
    // Elegir el relé o ambos sin PC registrado no se deja.
    config::clear(&pool, secret_store()).await.unwrap();
    assert!(config::set_mode(&pool, Mode::Relay).await.is_err());
    assert!(config::set_mode(&pool, Mode::Both).await.is_err());
    assert!(secret_store().get().unwrap().is_none(), "quitar la conexión borra las claves");
}

#[sqlx::test(migrations = "./migrations")]
async fn un_cuerpo_enorme_se_ignora_con_aviso_y_no_traba_a_los_demas(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    relay.phone_sends(&phone, "workday", "exp-grande", &"x".repeat(9 * 1024 * 1024), false);
    relay.phone_sends(&phone, "workday", "exp-w1-1", &serde_json::to_string(&workday("exp-w1-1", 1)).unwrap(), false);
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(status.ready, 1);
    assert!(status.last_error.as_deref().unwrap_or_default().contains("supera"), "{:?}", status.last_error);
}

#[sqlx::test(migrations = "./migrations")]
async fn codigos_de_alta_un_solo_uso_y_sin_rastro_en_la_auditoria(pool: PgPool) {
    let _gate = fresh().await;
    let relay = setup(&pool, Mode::Drive).await;
    let issued = config::issue_code(&pool, secret_store(), Some("Ana".into()), Some(5000)).await.unwrap();
    assert_eq!(issued.code.len(), 9);
    assert_eq!(issued.code.as_bytes()[4], b'-');
    assert!(issued.ttl_seconds <= 900, "el tiempo de vida se acota: {}", issued.ttl_seconds);
    let audit_text: String = sqlx::query_scalar("SELECT COALESCE(string_agg(row_to_json(a)::text, ' '), '') FROM audit_events a").fetch_one(&pool).await.unwrap();
    assert!(!audit_text.contains(&issued.code) && audit_text.contains("Ana"), "el código no se audita, el nombre sí");
    // El celular se da de alta con el código (firmando con su clave nueva); la segunda vez ya no sirve.
    let phone_key = super::wire::signing_key(&[42u8; 32]);
    let client = super::client::RelayClient::new(&relay.url, phone_key.clone(), runtime::global()).unwrap().as_user();
    let body = json!({"code": issued.code, "role": "mobile", "name": "Ana", "worker_ref": "w1",
                      "public_key": b64(phone_key.verifying_key().as_bytes())}).to_string();
    let enrolled = crate::modules::drive_sync::transport::blocking(move || {
        client.call("POST", "/v1/devices", Some(body.as_bytes()), runtime::ReqKind::Other).map_err(Into::into)
    })
    .await
    .unwrap();
    assert_eq!(enrolled.json["role"], "mobile");
    let other_key = super::wire::signing_key(&[43u8; 32]);
    let other = super::client::RelayClient::new(&relay.url, other_key.clone(), runtime::global()).unwrap().as_user();
    let body2 = json!({"code": issued.code, "role": "mobile", "name": "Intruso", "public_key": b64(other_key.verifying_key().as_bytes())}).to_string();
    let error = crate::modules::drive_sync::transport::blocking(move || {
        Ok(other.call("POST", "/v1/devices", Some(body2.as_bytes()), runtime::ReqKind::Other).err())
    })
    .await
    .unwrap()
    .unwrap();
    assert_eq!(error.code(), Some("code_invalid"));
}

#[sqlx::test(migrations = "./migrations")]
async fn rotar_las_claves_conserva_el_acceso_y_lo_cifrado_con_la_clave_anterior(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    let old_id = config::status(&pool).await.unwrap().device_id.unwrap();
    // El celular cifra con la office-key de ANTES de la rotación.
    let plain = serde_json::to_string(&workday("exp-w1-1", 1)).unwrap();
    let sealed = envelope::seal(plain.as_bytes(), &office_public(&relay), "workday", "exp-w1-1").unwrap();
    relay.phone_sends(&phone, "workday", "exp-w1-1", &sealed, true);

    let status = config::rotate(&pool, secret_store()).await.unwrap();
    assert_ne!(status.device_id.unwrap(), old_id);
    let keys = Keys::load(&*secret_store()).unwrap().unwrap();
    assert!(keys.pending.is_none() && keys.x.len() == 2);
    // Con la clave nueva todo sigue; lo cifrado con la anterior se descifra porque se conservó.
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 1);
    assert_eq!(service::fetch_new(&pool).await.unwrap()[0].raw, plain);
    // La clave pública de cifrado que ve el celular cambió (debe consultar office-key antes de cifrar).
    assert_eq!(office_public(&relay), envelope::public_of(&keys.current_x()));
}

// ---------------------------------------------------------------------------------------------
// Servidor REAL del relé (`rele-render`), arrancado en local por quien corre la prueba:
//
//   cd rele-render && PORT=8099 OFFICE_BOOTSTRAP_CODE=<≥20 caracteres> node src/server.ts
//   RELE_LOCAL_URL=http://127.0.0.1:8099 RELE_LOCAL_BOOT=<mismo código> \
//     node scripts/probar-bd.mjs --lib contra_el_servidor_real -- --ignored
//
// Un celular simulado hace el alta con un código, manda jornadas (una cifrada) y recibe la
// configuración; el PC las importa, confirma, publica y revoca. Todo con firmas verificadas por el
// servidor de verdad.
// ---------------------------------------------------------------------------------------------

type Phone = std::sync::Arc<super::client::RelayClient>;

async fn phone_call(phone: &Phone, method: &'static str, target: String, body: Option<String>) -> Result<Value, super::client::RelayError> {
    let phone = phone.clone();
    crate::modules::drive_sync::transport::blocking(move || {
        Ok(phone.call(method, &target, body.as_deref().map(str::as_bytes), runtime::ReqKind::Other).map(|r| r.json))
    })
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "necesita el servidor local del relé (RELE_LOCAL_URL y RELE_LOCAL_BOOT)"]
async fn contra_el_servidor_real(pool: PgPool) {
    let (Ok(url), Ok(boot)) = (std::env::var("RELE_LOCAL_URL"), std::env::var("RELE_LOCAL_BOOT")) else {
        panic!("faltan RELE_LOCAL_URL y RELE_LOCAL_BOOT");
    };
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    // 1. Alta del PC con el código de arranque.
    let status = config::enroll(&pool, secret_store(), url.clone(), boot.clone()).await.unwrap();
    assert!(status.enrolled);
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    crate::modules::sales::workday_devices::set_require_signature(&pool, false).await.unwrap();
    let health = config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(health.reachable && health.enrolled, "{health:?}");

    // 2. Un celular se da de alta con un código de un solo uso.
    let code = config::issue_code(&pool, secret_store(), Some("Andrés".into()), Some(600)).await.unwrap();
    let phone_seed = [11u8; 32];
    let phone_x = [12u8; 32];
    let phone_key = super::wire::signing_key(&phone_seed);
    let phone: Phone = std::sync::Arc::new(
        super::client::RelayClient::new(&url, phone_key.clone(), std::sync::Arc::default()).unwrap().as_user(),
    );
    let enroll_body = json!({
        "code": code.code, "role": "mobile", "name": "Andrés (celular)", "worker_ref": "w1",
        "public_key": b64(phone_key.verifying_key().as_bytes()), "enc_public_key": b64(&envelope::public_of(&phone_x)),
    })
    .to_string();
    let enrolled = phone_call(&phone, "POST", "/v1/devices".into(), Some(enroll_body.clone())).await.unwrap();
    assert_eq!(enrolled["role"], "mobile");
    // Reintento seguro (respuesta perdida) y reutilizar el código con otra clave → rechazado.
    assert!(phone_call(&phone, "POST", "/v1/devices".into(), Some(enroll_body)).await.is_ok());
    let thief_key = super::wire::signing_key(&[99u8; 32]);
    let thief: Phone = std::sync::Arc::new(super::client::RelayClient::new(&url, thief_key.clone(), std::sync::Arc::default()).unwrap().as_user());
    let stolen = json!({"code": code.code, "role": "mobile", "name": "Intruso", "public_key": b64(thief_key.verifying_key().as_bytes())}).to_string();
    let error = phone_call(&thief, "POST", "/v1/devices".into(), Some(stolen)).await.unwrap_err();
    assert!(matches!(error.code(), Some("code_used" | "code_invalid")), "{error}");

    // 3. El celular manda una jornada en claro y otra cifrada con la office-key del PC.
    let plain = serde_json::to_string(&workday("exp-real-1", 1)).unwrap();
    let office = phone_call(&phone, "GET", "/v1/office-key".into(), None).await.unwrap();
    let office_pub: [u8; 32] = unb64_array(office["enc_public_key"].as_str().unwrap()).unwrap();
    let second = serde_json::to_string(&workday("exp-real-2", 1)).unwrap();
    let sealed = envelope::seal(second.as_bytes(), &office_pub, "workday", "exp-real-2").unwrap();
    for (export_id, body, encrypted) in [("exp-real-1", &plain, false), ("exp-real-2", &sealed, true)] {
        let sent = phone_call(&phone, "POST", "/v1/outbox".into(), Some(json!({"kind": "workday", "export_id": export_id, "encrypted": encrypted, "body": body}).to_string())).await.unwrap();
        assert_eq!(sent["status"], "pending");
    }

    // 4. El PC las trae (la cifrada llega en claro), las importa y confirma.
    let scan = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(scan.ready, 2, "{scan:?}");
    let files = service::fetch_new(&pool).await.unwrap();
    assert!(files.iter().any(|f| f.raw == plain) && files.iter().any(|f| f.raw == second));
    for file in &files {
        import_workday_sales(&pool, serde_json::from_str(&file.raw).unwrap()).await.unwrap();
        ack(&pool, file, "processed").await;
    }
    assert_eq!(stock(&pool).await, 8);
    for export_id in ["exp-real-1", "exp-real-2"] {
        let seen = phone_call(&phone, "GET", format!("/v1/outbox/{export_id}"), None).await.unwrap();
        assert_eq!(seen["status"], "acked", "el celular ve la confirmación de {export_id}");
    }

    // 5. El PC publica configuración/agenda/inventario al celular (cifrado, tiene clave).
    let report = publish::publish_all(&pool, "prueba real").await.unwrap();
    assert!(report.errors.is_empty(), "{report:?}");
    let inbox = phone_call(&phone, "GET", "/v1/inbox?since=0&limit=50".into(), None).await.unwrap();
    let items = inbox["items"].as_array().unwrap();
    let kinds: Vec<&str> = items.iter().map(|i| i["kind"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"agenda") && kinds.contains(&"config") && kinds.contains(&"inventory"), "{kinds:?}");
    for item in items {
        assert_eq!(item["encrypted"], false);
        assert!(serde_json::from_str::<Value>(item["body"].as_str().unwrap()).is_ok());
        let ack_target = format!("/v1/messages/{}/ack", item["id"].as_str().unwrap());
        phone_call(&phone, "POST", ack_target, Some("{}".into())).await.unwrap();
    }

    // 6. Revocar al celular: ya no puede usar el relé.
    let list = config::phones(&pool, secret_store()).await.unwrap();
    let id = list.iter().find(|p| p.name.starts_with("Andrés")).unwrap().device_id.clone();
    config::revoke(&pool, secret_store(), id).await.unwrap();
    let after = phone_call(&phone, "GET", "/v1/status".into(), None).await.unwrap_err();
    assert_eq!(after.code(), Some("device_revoked"));
    // 7. Rotar las claves del PC y seguir funcionando.
    config::rotate(&pool, secret_store()).await.unwrap();
    assert!(service::scan_once(None, &pool).await.is_ok());
    assert!(config::status(&pool).await.unwrap().last_error.is_none());
}

#[sqlx::test(migrations = "./migrations")]
async fn cuota_agotada_del_rele_es_una_pausa_sin_falla_ni_alerta_roja(pool: PgPool) {
    let _gate = fresh().await;
    let relay = setup(&pool, Mode::Relay).await;
    relay.state.lock().unwrap().quota_pause = Some(3600);
    let status = service::scan_once(None, &pool).await.unwrap();
    assert!(status.last_error.as_deref().unwrap_or_default().contains("pausa"), "{:?}", status.last_error);
    assert_eq!(rt(|r| r.fail_streak), 0, "una pausa no cuenta como falla");
    let alerts = config::status(&pool).await.unwrap().alerts;
    assert!(alerts.iter().any(|a| a.code == "relay_paused" && a.level == "warning"), "{alerts:?}");
    assert!(alerts.iter().all(|a| a.level != "critical" && a.code != "unreachable"), "{alerts:?}");
    // Durante la pausa no se insiste, ni siquiera con el botón de probar.
    let before = relay.count("GET /v1/pending") + relay.count("GET /v1/status");
    let _ = service::scan_once(None, &pool).await;
    assert_eq!(relay.count("GET /v1/pending") + relay.count("GET /v1/status"), before);
    // Al terminar la pausa reanuda y la cola (conservada en el relé) llega.
    relay.state.lock().unwrap().quota_pause = None;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    relay.phone_sends(&phone, "workday", "exp-q", &serde_json::to_string(&workday("exp-q", 1)).unwrap(), false);
    rt(|r| *r = Runtime::default());
    rt(|r| r.poll_gap_override = Some(Duration::ZERO));
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 1);
}

// ---------------------------------------------------------------------------------------------
// Invitaciones (contrato 1.2): el celular se vincula solo, sin el PC.
// ---------------------------------------------------------------------------------------------

use super::invitations;
use ed25519_dalek::{Signer, SigningKey};

fn new_phone(url: &str, seed: u8) -> (Phone, SigningKey) {
    let key = super::wire::signing_key(&[seed; 32]);
    let phone: Phone = std::sync::Arc::new(super::client::RelayClient::new(url, key.clone(), std::sync::Arc::default()).unwrap().as_user());
    (phone, key)
}

/// El alta del celular con lo que trae el código de vinculación (`CFP1.…`).
async fn phone_joins(phone: &Phone, key: &SigningKey, code: &str, name: &str, worker_ref: Option<&str>) -> Result<Value, super::client::RelayError> {
    let mut body = json!({"code": code, "role": "mobile", "name": name, "public_key": b64(key.verifying_key().as_bytes())});
    if let Some(worker) = worker_ref {
        body["worker_ref"] = json!(worker);
    }
    phone_call(phone, "POST", "/v1/devices".into(), Some(body.to_string())).await
}

/// Jornada firmada como la manda el celular: el archivo del contrato `cashflow-signed-workday`.
fn signed_workday(key: &SigningKey, device: &str, worker: &str, export_id: &str, quantity: i64) -> String {
    let mut payload = workday(export_id, quantity);
    payload["source"]["device_id"] = json!(device);
    payload["worker"]["id"] = json!(worker);
    let text = serde_json::to_string(&payload).unwrap();
    json!({
        "format": "cashflow-signed-workday", "format_version": 1, "algorithm": "ed25519",
        "public_key": hex::encode(key.verifying_key().to_bytes()),
        "signature": hex::encode(key.sign(text.as_bytes()).to_bytes()),
        "payload": text,
    })
    .to_string()
}

async fn require_signature(pool: &PgPool) {
    crate::modules::sales::workday_devices::set_require_signature(pool, true).await.unwrap();
}

async fn audit_actions(pool: &PgPool) -> String {
    sqlx::query_scalar("SELECT COALESCE(string_agg(action || ' ' || summary, ' | '), '') FROM audit_events").fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn el_celular_se_vincula_solo_aunque_el_pc_este_apagado_y_el_pc_lo_importa_al_volver(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    require_signature(&pool).await;
    let invitation = invitations::create(&pool, secret_store(), "w1".into(), None, None).await.unwrap();
    assert_eq!((invitation.max_uses, invitation.worker_name.as_str()), (3, "Andrés Rojas"));
    let (url, code, worker) = invitations::parse_link_code(&invitation.link_code).unwrap();
    assert_eq!((url.as_str(), code.as_str(), worker.as_str()), (relay.url.as_str(), invitation.code.as_str(), "Andrés Rojas"));
    let days = (invitation.expires_at - chrono::Utc::now().timestamp()) / 86_400;
    assert!((6..=7).contains(&days), "vigencia de 7 días, salió {days}");
    // El código no queda en la base ni en la auditoría ni en el registro de peticiones del PC.
    let dump: String = sqlx::query_scalar("SELECT COALESCE(string_agg(row_to_json(i)::text, ' '), '') FROM relay_invitations i").fetch_one(&pool).await.unwrap();
    assert!(!dump.contains(&invitation.code) && !audit_actions(&pool).await.contains(&invitation.code));

    // PC APAGADO: el celular se vincula y sube su jornada sin que nadie escanee ni acepte nada.
    let (phone, key) = new_phone(&relay.url, 21);
    let joined = phone_joins(&phone, &key, &code, "Celular de Andrés", None).await.unwrap();
    assert_eq!(joined["status"], "active");
    let device = joined["device_id"].as_str().unwrap().to_string();
    let file = signed_workday(&key, "movil-andres", "w1", "exp-inv-1", 2);
    let message = relay.phone_sends(&device, "workday", "exp-inv-1", &file, false);
    assert_eq!(sales(&pool).await, 0);
    assert_eq!(relay.status_of(&message).as_deref(), Some("pending"));

    // El PC vuelve: reconoce el celular, lo vincula a su trabajador, publica y deja importar SIN «Aceptar».
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(status.ready, 1, "{status:?}");
    let pending = service::fetch_new(&pool).await.unwrap();
    assert!(pending[0].relative_path.starts_with("jornadas/w1/relay_m_"), "{}", pending[0].relative_path);
    let paired: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM workday_devices WHERE device_id = 'movil-andres' AND revoked_at IS NULL").fetch_one(&pool).await.unwrap();
    assert_eq!(paired, 1, "la clave del celular invitado quedó vinculada sola");
    import_workday_sales(&pool, serde_json::from_str(&pending[0].raw).unwrap()).await.unwrap();
    assert_eq!((sales(&pool).await, stock(&pool).await), (1, 8));
    ack(&pool, &pending[0], "processed").await;
    assert_eq!(relay.status_of(&message).as_deref(), Some("acked"));
    // Configuración, agenda e inventario ya salieron hacia ese celular.
    let kinds: Vec<String> = relay.down_messages(&device).into_iter().map(|m| m.kind).collect();
    assert!(kinds.iter().any(|k| k == "config") && kinds.iter().any(|k| k == "inventory"), "{kinds:?}");
    // Auditoría y aviso.
    let audit = audit_actions(&pool).await;
    assert!(audit.contains("relay_phone_joined") && audit.contains("device_pair"), "{audit}");
    let alerts = config::status(&pool).await.unwrap().alerts;
    let joined_alert = alerts.iter().find(|a| a.code == "phone_joined").expect("aviso de celular vinculado");
    assert_eq!(joined_alert.level, "info");
    assert!(joined_alert.message.contains("Celular de Andrés"));
    invitations::dismiss_joined(&pool).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| a.code != "phone_joined"));
    // Escanear otra vez no lo duplica ni lo vuelve a anunciar.
    service::scan_once(None, &pool).await.unwrap();
    let joined_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM relay_invited_devices").fetch_one(&pool).await.unwrap();
    assert_eq!(joined_rows, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn invitacion_agotada_caducada_revocada_reinstalada_y_limite_por_trabajador(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let first = invitations::create(&pool, secret_store(), "w1".into(), Some(7), Some(3)).await.unwrap();

    // Otro trabajador distinto al de la invitación → rechazo.
    let (thief, thief_key) = new_phone(&relay.url, 30);
    let mismatch = phone_joins(&thief, &thief_key, &first.code, "Otro", Some("w2")).await.unwrap_err();
    assert_eq!(mismatch.code(), Some("worker_ref_mismatch"));

    // Tres celulares entran; el mismo celular reinstalado (misma clave) es idempotente y no gasta un uso.
    let mut ids = Vec::new();
    for seed in [31u8, 32, 33] {
        let (phone, key) = new_phone(&relay.url, seed);
        let reply = phone_joins(&phone, &key, &first.code, &format!("Cel {seed}"), None).await.unwrap();
        ids.push(reply["device_id"].as_str().unwrap().to_string());
        if seed == 31 {
            assert!(phone_joins(&phone, &key, &first.code, "Cel 31", None).await.is_ok(), "reinstalado con la misma clave");
        }
    }
    // Agotada: el cuarto no entra.
    let (fourth, fourth_key) = new_phone(&relay.url, 34);
    let exhausted = phone_joins(&fourth, &fourth_key, &first.code, "Cuarto", None).await.unwrap_err();
    assert_eq!(exhausted.code(), Some("code_used"));
    // Con otra invitación del mismo trabajador, el límite de 3 celulares activos por trabajador lo frena.
    let second = invitations::create(&pool, secret_store(), "w1".into(), None, None).await.unwrap();
    let limited = phone_joins(&fourth, &fourth_key, &second.code, "Cuarto", None).await.unwrap_err();
    assert_eq!(limited.code(), Some("device_limit"));
    assert!(limited.to_string().contains("máximo de celulares"), "{limited}");

    // Celular robado: el PC lo revoca y deja de poder usar el relé; los otros siguen.
    config::revoke(&pool, secret_store(), ids[0].clone()).await.unwrap();
    // Ya hay lugar: el cuarto entra.
    assert!(phone_joins(&fourth, &fourth_key, &second.code, "Cuarto", None).await.is_ok());

    // Revocar la invitación: nadie nuevo entra, pero los vinculados siguen activos.
    let listed = invitations::list(&pool, secret_store()).await.unwrap();
    assert!(listed.iter().any(|i| i.id == second.id.clone().unwrap() && i.code_masked.as_deref().is_some_and(|m| m.contains("****"))), "{listed:?}");
    let left = invitations::revoke(&pool, secret_store(), second.id.clone().unwrap()).await.unwrap();
    assert!(left.iter().all(|i| Some(&i.id) != second.id.as_ref()));
    let (late, late_key) = new_phone(&relay.url, 35);
    assert_eq!(phone_joins(&late, &late_key, &second.code, "Tarde", None).await.unwrap_err().code(), Some("code_expired"));
    let (linked, _) = new_phone(&relay.url, 32);
    assert_eq!(phone_call(&linked, "GET", "/v1/status".into(), None).await.unwrap()["device"]["status"], "active");
    // Revocar dos veces no es un error.
    invitations::revoke(&pool, secret_store(), second.id.clone().unwrap()).await.unwrap();

    // Caducada: el tiempo se acaba aunque no se hubiera revocado.
    let third = invitations::create(&pool, secret_store(), "w1".into(), Some(1), Some(1)).await.unwrap();
    relay.state.lock().unwrap().invitations.iter_mut().find(|i| Some(&i.id) == third.id.as_ref()).unwrap().expires_at = 1;
    let (slow, slow_key) = new_phone(&relay.url, 36);
    assert_eq!(phone_joins(&slow, &slow_key, &third.code, "Lento", None).await.unwrap_err().code(), Some("code_expired"));
    // Un código inventado por un tercero tampoco.
    assert_eq!(phone_joins(&slow, &slow_key, "AAAA-BBBB", "Lento", None).await.unwrap_err().code(), Some("code_invalid"));
}

#[sqlx::test(migrations = "./migrations")]
async fn una_jornada_de_otro_trabajador_o_con_otra_clave_no_se_vincula_sola(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('w2', 'Carla')").execute(&pool).await.unwrap();
    let relay = setup(&pool, Mode::Relay).await;
    require_signature(&pool).await;
    let invitation = invitations::create(&pool, secret_store(), "w1".into(), None, None).await.unwrap();
    let (phone, key) = new_phone(&relay.url, 41);
    let device = phone_joins(&phone, &key, &invitation.code, "Celular", None).await.unwrap()["device_id"].as_str().unwrap().to_string();

    // 1. Firma una jornada que dice ser de OTRO trabajador.
    relay.phone_sends(&device, "workday", "exp-otro", &signed_workday(&key, "movil-x", "w2", "exp-otro", 1), false);
    // 2. Firma con una clave que NO es la del celular que la subió.
    let impostor = super::wire::signing_key(&[77u8; 32]);
    relay.phone_sends(&device, "workday", "exp-clave", &signed_workday(&impostor, "movil-y", "w1", "exp-clave", 1), false);
    service::scan_once(None, &pool).await.unwrap();
    let files = service::fetch_new(&pool).await.unwrap();
    assert_eq!(files.len(), 2);
    for file in &files {
        let error = import_workday_sales(&pool, serde_json::from_str(&file.raw).unwrap()).await.unwrap_err();
        assert!(error.detail().contains("no está vinculado"), "{}", error.detail());
    }
    assert_eq!(sales(&pool).await, 0);
    assert!(audit_actions(&pool).await.contains("relay_invited_workday_mismatch"));
}

#[sqlx::test(migrations = "./migrations")]
async fn con_el_rele_caido_o_viejo_la_invitacion_falla_en_claro_y_no_se_pierde_nada(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    relay.state.lock().unwrap().fail_next = 10;
    let error = invitations::create(&pool, secret_store(), "w1".into(), None, None).await.unwrap_err().to_string();
    assert!(error.contains("el relé no responde") && error.contains("No se perdió nada"), "{error}");
    let saved: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM relay_invitations").fetch_one(&pool).await.unwrap();
    assert_eq!(saved, 0);
    // Trabajador inexistente o dado de baja: ni se llama al relé.
    assert!(invitations::create(&pool, secret_store(), "nadie".into(), None, None).await.is_err());
    sqlx::query("UPDATE field_workers SET is_active = FALSE WHERE id = 'w1'").execute(&pool).await.unwrap();
    assert!(invitations::create(&pool, secret_store(), "w1".into(), None, None).await.unwrap_err().to_string().contains("dado de baja"));
    sqlx::query("UPDATE field_workers SET is_active = TRUE WHERE id = 'w1'").execute(&pool).await.unwrap();
    // Relé todavía en contrato 1.1: ignora los campos nuevos; se avisa en lugar de entregar un código que no sirve.
    relay.state.lock().unwrap().fail_next = 0;
    rt(|r| *r = Runtime::default());
    rt(|r| r.poll_gap_override = Some(Duration::ZERO));
    relay.state.lock().unwrap().contract_11 = true;
    let old = invitations::create(&pool, secret_store(), "w1".into(), None, None).await.unwrap_err().to_string();
    assert!(old.contains("contrato 1.2"), "{old}");
}

#[sqlx::test(migrations = "./migrations")]
async fn al_registrar_el_pc_el_transporte_pasa_a_ambos_o_al_rele_y_la_direccion_viene_precargada(pool: PgPool) {
    let _gate = fresh().await;
    let status = config::status(&pool).await.unwrap();
    assert_eq!((status.mode.as_str(), status.enrolled), ("drive", false), "sin relé, Drive como siempre");
    assert_eq!(status.default_url, "https://rele.toonkirby01.workers.dev");
    // Con Drive configurado → ambos.
    let (drive_url, _files) = fake_script();
    sqlx::query("UPDATE drive_sync_settings SET remote_url = $1 WHERE id = 1").bind(&drive_url).execute(&pool).await.unwrap();
    let relay = FakeRelay::start(BOOT);
    let enrolled = config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    assert_eq!(enrolled.mode, "both");
    // Quien eligió el relé solo no se pisa al volver a registrar.
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    assert_eq!(config::status(&pool).await.unwrap().mode, "relay");
}

#[sqlx::test(migrations = "./migrations")]
async fn alertas_del_rele_dicen_desde_cuando_y_que_hacer(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    // Relé caído: desde cuándo y qué hacer.
    sqlx::query("UPDATE drive_sync_settings SET relay_fail_streak = 4, relay_last_ok_at = NOW() - INTERVAL '25 minutes', relay_last_error = 'sin conexión'").execute(&pool).await.unwrap();
    let alerts = config::status(&pool).await.unwrap().alerts;
    let down = alerts.iter().find(|a| a.code == "unreachable").unwrap();
    assert!(down.message.contains("desde las") && down.message.contains("hace 25 min") && down.message.contains("Qué hacer"), "{}", down.message);
    assert_eq!(down.title, "Relé sin respuesta");
    sqlx::query("UPDATE drive_sync_settings SET relay_fail_streak = 0, relay_last_error = NULL").execute(&pool).await.unwrap();
    // Base reiniciada.
    sqlx::query("UPDATE drive_sync_settings SET relay_epoch_alert = TRUE").execute(&pool).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().any(|a| a.code == "epoch_changed" && a.level == "critical"));
    sqlx::query("UPDATE drive_sync_settings SET relay_epoch_alert = FALSE").execute(&pool).await.unwrap();
    // Ventas esperando / fallidas.
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    relay.phone_sends(&phone, "workday", "exp-esp", &serde_json::to_string(&workday("exp-esp", 1)).unwrap(), false);
    service::scan_once(None, &pool).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| a.code != "workdays_waiting"), "recién llegada: aún no es un aviso");
    sqlx::query("UPDATE drive_sync_files SET first_seen_at = NOW() - INTERVAL '2 hours'").execute(&pool).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().any(|a| a.code == "workdays_waiting" && a.level == "warning"));
    sqlx::query("UPDATE drive_sync_files SET state = 'error'").execute(&pool).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().any(|a| a.code == "workdays_failed" && a.level == "critical"));
    // Invitación por caducar (sin celulares vinculados todavía).
    let invitation = invitations::create(&pool, secret_store(), "w1".into(), Some(1), Some(1)).await.unwrap();
    // Una invitación de 1 día ya está «por caducar»; la de 7 días no lo estaría hasta el último día.
    sqlx::query("UPDATE relay_invitations SET expires_at = EXTRACT(EPOCH FROM NOW())::BIGINT + 3 * 3600").execute(&pool).await.unwrap();
    let expiring = config::status(&pool).await.unwrap().alerts;
    let alert = expiring.iter().find(|a| a.code.starts_with("invitation_expiring")).expect("invitación por caducar");
    assert!(alert.message.contains("Andrés Rojas") && alert.message.contains("Qué hacer"), "{}", alert.message);
    // Si alguien ya la usó, el aviso se va.
    sqlx::query("INSERT INTO relay_invited_devices (device_id, worker_id, name, invitation_id, notice_dismissed) VALUES ('d1', 'w1', 'X', $1, TRUE)")
        .bind(invitation.id.unwrap()).execute(&pool).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| !a.code.starts_with("invitation_expiring")));
}

// ---------------------------------------------------------------------------------------------
// Prueba de integración del flujo de invitaciones contra el servidor LOCAL del relé (contrato 1.2).
//
//   cd rele-render && git switch cloudflare-1-2 && PORT=8099 OFFICE_BOOTSTRAP_CODE=<≥20 caracteres> node src/server.ts
//   RELE_LOCAL_URL=http://127.0.0.1:8099 RELE_LOCAL_BOOT=<mismo código> \
//     node scripts/probar-bd.mjs --lib invitacion_contra_el_servidor_real -- --ignored
//
// Crear invitación → el celular se vincula solo con el código `CFP1.…` → su jornada se importa sin
// «Aceptar» → revocar la invitación → el celular ya vinculado sigue activo. NUNCA contra producción.
// ---------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
#[ignore = "necesita el servidor local del relé 1.2 (RELE_LOCAL_URL y RELE_LOCAL_BOOT)"]
async fn invitacion_contra_el_servidor_real(pool: PgPool) {
    let (Ok(url), Ok(boot)) = (std::env::var("RELE_LOCAL_URL"), std::env::var("RELE_LOCAL_BOOT")) else {
        panic!("faltan RELE_LOCAL_URL y RELE_LOCAL_BOOT");
    };
    assert!(url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost"), "solo contra el servidor local, no producción");
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    config::enroll(&pool, secret_store(), url.clone(), boot).await.unwrap();
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    require_signature(&pool).await;

    // 1. Crear la invitación.
    let invitation = invitations::create(&pool, secret_store(), "w1".into(), None, None).await.unwrap();
    assert!(invitation.link_code.starts_with("CFP1."));
    assert!(invitations::list(&pool, secret_store()).await.unwrap().iter().any(|i| Some(&i.id) == invitation.id.as_ref()));

    // 2. El celular se vincula solo con lo que trae el código (sin que el PC haga nada).
    let (u, c, _w) = invitations::parse_link_code(&invitation.link_code).unwrap();
    assert_eq!(u, url);
    let (phone, key) = new_phone(&u, 51);
    let joined = phone_joins(&phone, &key, &c, "Celular de prueba", None).await.unwrap();
    assert_eq!(joined["status"], "active");
    let device = joined["device_id"].as_str().unwrap().to_string();
    let file = signed_workday(&key, "movil-prueba", "w1", "exp-real-inv-1", 1);
    let sent = phone_call(&phone, "POST", "/v1/outbox".into(), Some(json!({"kind": "workday", "export_id": "exp-real-inv-1", "encrypted": false, "body": file}).to_string())).await.unwrap();
    assert_eq!(sent["status"], "pending");

    // 3. El PC importa la jornada sin «Aceptar este celular».
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 1);
    let pending = service::fetch_new(&pool).await.unwrap();
    import_workday_sales(&pool, serde_json::from_str(&pending[0].raw).unwrap()).await.unwrap();
    ack(&pool, &pending[0], "processed").await;
    assert_eq!(stock(&pool).await, 9);
    let phones = config::phones(&pool, secret_store()).await.unwrap();
    let mine = phones.iter().find(|p| p.device_id == device).unwrap();
    assert_eq!((mine.status.as_str(), mine.worker_ref.as_deref()), ("active", Some("w1")));

    // 4. Revocar la invitación: nadie más entra, el celular vinculado sigue activo.
    invitations::revoke(&pool, secret_store(), invitation.id.clone().unwrap()).await.unwrap();
    let (late, late_key) = new_phone(&u, 52);
    assert!(phone_joins(&late, &late_key, &c, "Tarde", None).await.is_err());
    assert_eq!(phone_call(&phone, "GET", "/v1/status".into(), None).await.unwrap()["device"]["status"], "active");
}

// ---------------------------------------------------------------------------------------------
// Relé 1.3: coalescencia de la publicación, celulares activos, almacenamiento y reemplazos
// ---------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn varias_republicaciones_en_la_ventana_son_un_mensaje_y_el_ultimo_estado_siempre_sale(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = FakeRelay::start(BOOT);
    relay.state.lock().unwrap().contract_13 = true;
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let ana = relay.add_phone("Andrés", Some("w1"), None);
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    let first = relay.down_messages(&ana);
    assert!(first.len() >= 3, "agenda, configuración e inventario salen al activar ({})", first.len());
    assert_eq!(live(&relay, &ana, "config").len(), 1);

    // Cinco cambios seguidos del nombre del negocio, cada uno con su republicación: ninguno sale (ventana de 3 min).
    for n in 1..=5 {
        sqlx::query("UPDATE app_settings SET business_name = $1 WHERE id = 1").bind(format!("Dulces {n}")).execute(&pool).await.unwrap();
        let report = publish::publish_all(&pool, "prueba").await.unwrap();
        assert!(report.errors.is_empty(), "{report:?}");
        assert!(report.published.is_empty(), "dentro de la ventana no se publica: {report:?}");
        assert_eq!(report.deferred, 1, "{report:?}");
        assert!(report.retry_in_secs.is_some_and(|s| (1..=crate::modules::drive_sync::relay::publish::MIN_GAP_SECS as u64).contains(&s)), "{report:?}");
    }
    assert_eq!(relay.down_messages(&ana).len(), first.len(), "ningún mensaje nuevo en el relé");
    let pending: bool = sqlx::query_scalar("SELECT publish_pending FROM drive_sync_settings WHERE id = 1").fetch_one(&pool).await.unwrap();
    assert!(pending, "lo que espera su ventana queda pendiente para el ciclo de fondo");

    // Al abrirse la ventana sale UN mensaje con el ÚLTIMO estado; el anterior queda reemplazado.
    age_targets(&pool, 4 * 60).await;
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert_eq!((report.published.len(), report.deferred), (1, 0), "{report:?}");
    assert_eq!(relay.down_messages(&ana).len(), first.len() + 1);
    let configs = live(&relay, &ana, "config");
    assert_eq!(configs.len(), 1, "solo el último queda vivo en el relé");
    let setup: Value = serde_json::from_str(&configs[0].body).unwrap();
    assert!(setup.to_string().contains("Dulces 5"), "salió el último estado, no uno intermedio");
    let replaced = relay.down_messages(&ana).into_iter().filter(|m| m.ack_reason.as_deref() == Some("replaced")).count();
    assert_eq!(replaced, 1);

    // Sin cambios no hay nada más; un cambio posterior vuelve a salir en SU ventana (no antes).
    age_targets(&pool, 4 * 60).await;
    assert!(publish::publish_all(&pool, "prueba").await.unwrap().published.is_empty());
    sqlx::query("UPDATE app_settings SET business_name = 'Dulces 6' WHERE id = 1").execute(&pool).await.unwrap();
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert_eq!((report.published.len(), report.deferred), (1, 0), "tras una ventana vacía el cambio sale de inmediato: {report:?}");
    sqlx::query("UPDATE app_settings SET business_name = 'Dulces 7' WHERE id = 1").execute(&pool).await.unwrap();
    assert_eq!(publish::publish_all(&pool, "prueba").await.unwrap().deferred, 1);
    // Reintentar con el mismo contenido dentro de la misma ventana usa el mismo export_id (idempotente).
    let now = chrono::Utc::now().timestamp();
    assert_eq!(super::publish::window_start(now), super::publish::window_start(now - now.rem_euclid(180) + 1));
}

#[sqlx::test(migrations = "./migrations")]
async fn un_celular_inactivo_no_recibe_y_al_volver_recibe_el_ultimo_estado(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = FakeRelay::start(BOOT);
    relay.state.lock().unwrap().contract_13 = true;
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let now = chrono::Utc::now().timestamp();
    let activo = relay.add_phone("Activo", Some("w1"), None);
    let viejo = relay.add_phone("Hace semanas", Some("w1"), None);
    let nuevo = relay.add_phone("Recién vinculado", Some("w1"), None);
    {
        let mut st = relay.state.lock().unwrap();
        st.devices.iter_mut().find(|d| d.id == activo).unwrap().last_seen = Some(now - 3600);
        st.devices.iter_mut().find(|d| d.id == viejo).unwrap().last_seen = Some(now - 20 * 86_400);
        // `nuevo`: last_seen nulo (aún no sincroniza): no se le niega su configuración.
    }
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    assert!(relay.down_messages(&activo).len() >= 3);
    assert!(relay.down_messages(&nuevo).len() >= 3, "un celular recién vinculado (sin last_seen) sí recibe");
    assert!(relay.down_messages(&viejo).is_empty(), "inactivo hace 20 días: no se gastan mensajes");
    // Cambio de contenido: el inactivo sigue sin recibir.
    sqlx::query("UPDATE app_settings SET business_name = 'Otro nombre' WHERE id = 1").execute(&pool).await.unwrap();
    age_targets(&pool, 600).await;
    publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(relay.down_messages(&viejo).is_empty());
    // Vuelve a conectarse: el siguiente ciclo le entrega el ÚLTIMO estado (una sola vez cada tipo).
    relay.state.lock().unwrap().devices.iter_mut().find(|d| d.id == viejo).unwrap().last_seen = Some(chrono::Utc::now().timestamp());
    rt(|r| r.devices_gap_override = Some(Duration::ZERO));
    publish::publish_all(&pool, "prueba").await.unwrap();
    for kind in ["agenda", "config", "inventory"] {
        assert_eq!(live(&relay, &viejo, kind).len(), 1, "{kind}");
    }
    let setup = live(&relay, &viejo, "config").remove(0);
    assert!(setup.body.contains("Otro nombre"));
}

#[test]
fn la_actividad_del_celular_usa_last_seen_luego_el_alta_y_sin_dato_cuenta_como_activo() {
    use super::publish::{is_active, ACTIVE_DAYS};
    use super::runtime::DeviceInfo;
    let now = 1_800_000_000;
    let device = |seen: Option<i64>, enrolled: Option<i64>| DeviceInfo { last_seen_at: seen, enrolled_at: enrolled, ..Default::default() };
    assert!(is_active(&device(Some(now - 13 * 86_400), None), now, ACTIVE_DAYS));
    assert!(!is_active(&device(Some(now - 15 * 86_400), None), now, ACTIVE_DAYS));
    assert!(is_active(&device(None, Some(now - 86_400)), now, ACTIVE_DAYS));
    assert!(!is_active(&device(None, Some(now - 40 * 86_400)), now, ACTIVE_DAYS));
    assert!(is_active(&device(None, None), now, ACTIVE_DAYS));
    assert!(is_active(&device(Some(0), Some(0)), now, ACTIVE_DAYS), "ceros = desconocido");
}

#[test]
fn el_presupuesto_de_down_por_celular_es_una_ventana_deslizante_de_24_horas() {
    let mut rt = Runtime::default();
    let t0 = 1_800_000_000;
    for i in 0..5 {
        rt.note_down("c1", t0 + i);
    }
    assert_eq!(rt.down_in_last_day("c1", t0 + 100), 5);
    assert_eq!(rt.down_in_last_day("c2", t0 + 100), 0);
    assert_eq!(rt.down_frees_in("c1", t0 + 100), 86_400 - 100);
    assert_eq!(rt.down_in_last_day("c1", t0 + 86_400 + 2), 2, "los tres más viejos ya no cuentan");
}

#[sqlx::test(migrations = "./migrations")]
async fn el_tope_propio_de_down_por_dia_deja_margen_y_lo_pendiente_sale_despues(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = FakeRelay::start(BOOT);
    relay.state.lock().unwrap().contract_13 = true;
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let ana = relay.add_phone("Andrés", Some("w1"), None);
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    let before = relay.down_messages(&ana).len();
    // El PC ya mandó 150 mensajes a este celular hoy: aunque la ventana esté abierta, espera.
    let now = chrono::Utc::now().timestamp();
    rt(|r| {
        for _ in 0..super::publish::DOWN_SOFT_CAP {
            r.note_down(&ana, now - 3600);
        }
    });
    sqlx::query("UPDATE app_settings SET business_name = 'Con tope' WHERE id = 1").execute(&pool).await.unwrap();
    age_targets(&pool, 600).await;
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(report.published.is_empty() && report.deferred >= 1, "{report:?}");
    assert_eq!(relay.down_messages(&ana).len(), before);
    // Pasadas 24 h de los envíos más viejos, el último estado sale.
    rt(|r| *r = Runtime::default());
    rt(|r| {
        r.poll_gap_override = Some(Duration::ZERO);
        r.devices_gap_override = Some(Duration::ZERO);
    });
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert_eq!(report.published.len(), 1, "{report:?}");
}

#[sqlx::test(migrations = "./migrations")]
async fn status_12_y_13_almacenamiento_alerta_al_70_y_90_una_vez_por_umbral_y_dia(pool: PgPool) {
    let _gate = fresh().await;
    let relay = setup(&pool, Mode::Relay).await;
    let notices = |code: &'static str| {
        let pool = pool.clone();
        async move { sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM audit_events WHERE action = $1").bind(code).fetch_one(&pool).await.unwrap() }
    };
    // Relé 1.2: sin campos nuevos. Todo sigue igual y los campos opcionales quedan vacíos.
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    let status = service::status(&pool).await.unwrap();
    assert!(status.relay_active && status.relay_storage_used_ratio.is_none() && status.relay_open_by_kind.is_none());
    let json = serde_json::to_value(&status).unwrap();
    assert!(json.get("relayStorageUsedRatio").is_none(), "aditivo: no aparece si no hay dato");
    assert!(config::status(&pool).await.unwrap().alerts.is_empty());

    // Relé 1.3 al 12 %: se exponen los campos, sin alerta.
    relay.state.lock().unwrap().contract_13 = true;
    relay.state.lock().unwrap().storage = (Some(60_000_000), 500_000_000);
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    let status = service::status(&pool).await.unwrap();
    assert!((status.relay_storage_used_ratio.unwrap() - 0.12).abs() < 1e-9);
    assert_eq!(status.relay_open_by_kind.as_ref().unwrap()["down"]["inventory"], 3);
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| !a.code.starts_with("relay_storage")));
    assert_eq!(serde_json::to_value(&status).unwrap()["relayOpenByKind"]["up"]["workday"], 2);

    // 69 % no avisa; 72 % avisa (amarillo) con el porcentaje.
    relay.state.lock().unwrap().storage = (Some(345_000_000), 500_000_000);
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| !a.code.starts_with("relay_storage")));
    relay.state.lock().unwrap().storage = (Some(360_000_000), 500_000_000);
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    let alerts = config::status(&pool).await.unwrap().alerts;
    let alert = alerts.iter().find(|a| a.code == "relay_storage_70").unwrap_or_else(|| panic!("{alerts:?}"));
    assert_eq!(alert.level, "warning");
    assert!(alert.message.contains("El relé está al 72 % de su almacenamiento"), "{}", alert.message);
    // Sin spam: muchos sondeos el mismo día = UN registro del umbral.
    for _ in 0..4 {
        super::sync::storage_notice(&pool).await;
    }
    assert_eq!(notices("relay_storage_70").await, 1);
    // 91 %: crítica, y su propio aviso del día (el de 70 % no se repite).
    relay.state.lock().unwrap().storage = (Some(455_000_000), 500_000_000);
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    let alerts = config::status(&pool).await.unwrap().alerts;
    assert!(alerts.iter().any(|a| a.code == "relay_storage_90" && a.level == "critical" && a.message.contains("91 %")), "{alerts:?}");
    assert!(alerts.iter().all(|a| a.code != "relay_storage_70"));
    super::sync::storage_notice(&pool).await;
    super::sync::storage_notice(&pool).await;
    assert_eq!((notices("relay_storage_70").await, notices("relay_storage_90").await), (1, 1));
    // Al día siguiente vuelve a quedar constancia (simulado: el aviso de ayer).
    super::sync::storage_notice_on(&pool, Local::now().date_naive() + chrono::Duration::days(1)).await;
    assert_eq!(notices("relay_storage_90").await, 2);
    // `storage_bytes: null` (el relé no lo sabe): se ignora, sin alerta ni dato.
    relay.state.lock().unwrap().storage = (None, 500_000_000);
    config::test_connection(&pool, secret_store(), None).await.unwrap();
    assert!(config::status(&pool).await.unwrap().alerts.iter().all(|a| !a.code.starts_with("relay_storage")));
    assert!(service::status(&pool).await.unwrap().relay_storage_used_ratio.is_none());
}

#[test]
fn el_estado_del_rele_se_lee_con_campos_nuevos_ausentes_nulos_o_desconocidos() {
    use super::config::{storage_ratio_of, storage_threshold};
    assert_eq!(storage_ratio_of(&json!({"store_kind": "d1"})), None);
    assert_eq!(storage_ratio_of(&json!({"storage_bytes": null, "storage_limit_bytes": 5, "storage_used_ratio": null})), None);
    assert_eq!(storage_ratio_of(&json!({"storage_bytes": 7, "storage_used_ratio": 0.5})), Some(0.5));
    assert_eq!(storage_ratio_of(&json!({"storage_bytes": 50, "storage_limit_bytes": 100})), Some(0.5), "se calcula si falta el cociente");
    assert_eq!(storage_ratio_of(&json!({"storage_bytes": 50, "storage_limit_bytes": 0})), None);
    assert_eq!(storage_ratio_of(&json!({"storage_bytes": 1, "storage_used_ratio": -1.0})), None);
    assert!(storage_threshold(0.699).is_none());
    assert_eq!(storage_threshold(0.70).map(|t| t.0), Some("relay_storage_70"));
    assert_eq!(storage_threshold(0.899).map(|t| t.1), Some("warning"));
    assert_eq!(storage_threshold(0.90).map(|t| t.1), Some("critical"));
}

#[sqlx::test(migrations = "./migrations")]
async fn mensajes_con_ack_reason_y_respuestas_con_replaced_no_rompen_ni_se_importan(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = FakeRelay::start(BOOT);
    relay.state.lock().unwrap().contract_13 = true;
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    config::set_mode(&pool, Mode::Relay).await.unwrap();
    crate::modules::sales::workday_devices::set_require_signature(&pool, false).await.unwrap();
    // Una jornada normal (ack_reason ausente) y otra marcada `replaced` (no debería existir hacia arriba: se ignora).
    relay.phone_sends(&phone, "workday", "exp-w1-1", &serde_json::to_string(&workday("exp-w1-1", 1)).unwrap(), false);
    let replaced = relay.phone_sends(&phone, "workday", "exp-w1-2", &serde_json::to_string(&workday("exp-w1-2", 1)).unwrap(), false);
    relay.state.lock().unwrap().messages.iter_mut().find(|m| m.id == replaced).unwrap().ack_reason = Some("replaced".into());
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!((status.ready, status.errors, status.unreadable), (1, 0, 0), "{status:?}");
    // Las publicaciones con `replaced` en la respuesta ya se probaron arriba; aquí además un PUT con `replaced` > 0.
    sqlx::query("UPDATE app_settings SET business_name = 'Nuevo' WHERE id = 1").execute(&pool).await.unwrap();
    age_targets(&pool, 600).await;
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(report.errors.is_empty() && report.published.len() == 1, "{report:?}");
}

// ───────── Relé automático (alta sola del PC + invitación por trabajador en la agenda) ─────────

use super::auto::{self, AutoEnroll};

fn boot_text(url: &str) -> String {
    format!("# archivo del dueño\nRELAY_BOOTSTRAP_CODE={BOOT}\nRELAY_URL={url}\n")
}

async fn agenda_of(pool: &PgPool, worker: &str, relay_auto_link: bool) -> Value {
    let outputs = crate::modules::agenda::publish::outputs_with(pool, Local::now().naive_local(), relay_auto_link).await.unwrap();
    let target = format!("agenda:{worker}");
    let output = outputs.iter().find(|o| o.target == target).unwrap_or_else(|| panic!("sin agenda de {worker}"));
    serde_json::from_slice(&output.bytes).unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn rele_auto_sin_codigo_no_cambia_nada(pool: PgPool) {
    let _gate = fresh().await;
    let _relay = FakeRelay::start(BOOT);
    assert_eq!(auto::auto_enroll(&pool, secret_store(), None).await, AutoEnroll::NoCode);
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some("OTRA=1\nRELAY_BOOTSTRAP_CODE=\n")).await, AutoEnroll::NoCode);
    let status = config::status(&pool).await.unwrap();
    assert!(!status.enrolled && status.mode == "drive", "todo sigue por Drive como hoy: {status:?}");
    assert!(secret_store().get().unwrap().is_none(), "ni siquiera se generan claves");
}

#[sqlx::test(migrations = "./migrations")]
async fn rele_auto_da_de_alta_una_sola_vez_y_el_codigo_no_queda_en_ningun_lado(pool: PgPool) {
    let _gate = fresh().await;
    let relay = FakeRelay::start(BOOT);
    let text = boot_text(&relay.url);
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&text)).await, AutoEnroll::Enrolled);
    let first = config::status(&pool).await.unwrap();
    assert!(first.enrolled);
    let keys_before = secret_store().get().unwrap();
    // Segundo arranque: el código se ignora, no hay otra alta ni otras claves.
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&text)).await, AutoEnroll::AlreadyEnrolled);
    let second = config::status(&pool).await.unwrap();
    assert_eq!(first.device_id, second.device_id);
    assert_eq!(keys_before, secret_store().get().unwrap());
    // Código equivocado en un PC sin alta: falla sin tocar nada y sin repetir el código.
    let dump: String = sqlx::query_scalar("SELECT row_to_json(s)::text FROM drive_sync_settings s").fetch_one(&pool).await.unwrap();
    assert!(!dump.contains(BOOT));
    assert!(!audit_actions(&pool).await.contains(BOOT));
    assert!(!format!("{:?}", auto::parse_env(&text).unwrap()).contains(BOOT));
}

#[sqlx::test(migrations = "./migrations")]
async fn rele_auto_con_codigo_malo_falla_sin_alta(pool: PgPool) {
    let _gate = fresh().await;
    let relay = FakeRelay::start(BOOT);
    let text = format!("RELAY_BOOTSTRAP_CODE=otro-codigo-cualquiera-123\nRELAY_URL={}\n", relay.url);
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&text)).await, AutoEnroll::Failed);
    assert!(!config::status(&pool).await.unwrap().enrolled);
}

#[sqlx::test(migrations = "./migrations")]
async fn rele_auto_publica_la_invitacion_en_la_agenda_y_se_retira_al_vincularse(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let now = chrono::Utc::now().timestamp();
    // Apagada (capacidad en 0): la agenda no trae `relay` aunque haya invitación.
    assert_eq!(auto::ensure_links(&pool, secret_store(), now).await.unwrap(), 1);
    assert!(agenda_of(&pool, "w1", false).await.get("relay").is_none());
    // Encendida: `relay: { url, link_code }`, con el código canjeable; la capacidad viaja en 1.
    let agenda = agenda_of(&pool, "w1", true).await;
    assert_eq!(agenda["capabilities"]["relayAutoLink"], 1);
    assert_eq!(agenda["relay"]["url"], relay.url.as_str());
    let link = agenda["relay"]["link_code"].as_str().unwrap().to_string();
    let (url, code, worker) = invitations::parse_link_code(&link).unwrap();
    assert_eq!((url.as_str(), worker.as_str()), (relay.url.as_str(), "Andrés Rojas"));
    // No se repite: otra preparación no crea otra invitación y la agenda trae el MISMO código.
    assert_eq!(auto::ensure_links(&pool, secret_store(), now).await.unwrap(), 0);
    assert_eq!(agenda_of(&pool, "w1", true).await["relay"]["link_code"].as_str().unwrap(), link);
    // El código nunca está en la auditoría ni en el registro de invitaciones.
    let dump: String = sqlx::query_scalar("SELECT COALESCE(string_agg(row_to_json(i)::text, ' '), '') FROM relay_invitations i").fetch_one(&pool).await.unwrap();
    assert!(!dump.contains(&code) && !audit_actions(&pool).await.contains(&code));

    // El celular canjea el código y el PC lo reconoce: la agenda deja de traer `relay` y no se invita otra vez.
    let (phone, key) = new_phone(&relay.url, 41);
    phone_joins(&phone, &key, &code, "Celular de Andrés", None).await.unwrap();
    service::scan_once(None, &pool).await.unwrap();
    assert!(agenda_of(&pool, "w1", true).await.get("relay").is_none());
    assert_eq!(auto::ensure_links(&pool, secret_store(), now).await.unwrap(), 0);
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM relay_auto_links").fetch_one(&pool).await.unwrap();
    assert_eq!(left, 0, "la invitación usada se descarta sin ruido");
}

#[sqlx::test(migrations = "./migrations")]
async fn rele_auto_una_invitacion_caducada_se_renueva_y_con_drive_solo_no_hace_nada(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let _relay = setup(&pool, Mode::Relay).await;
    let now = chrono::Utc::now().timestamp();
    assert_eq!(auto::ensure_links(&pool, secret_store(), now).await.unwrap(), 1);
    // Caduca: ya no se publica y la siguiente preparación crea una nueva.
    sqlx::query("UPDATE relay_auto_links SET expires_at = $1").bind(now - 5).execute(&pool).await.unwrap();
    assert!(agenda_of(&pool, "w1", true).await.get("relay").is_none());
    assert_eq!(auto::ensure_links(&pool, secret_store(), now).await.unwrap(), 1);
    assert!(agenda_of(&pool, "w1", true).await.get("relay").is_some());
    // Solo Drive: no se crea nada ni se publica `relay`.
    sqlx::query("DELETE FROM relay_auto_links").execute(&pool).await.unwrap();
    config::set_mode(&pool, Mode::Drive).await.unwrap();
    assert_eq!(auto::ensure_links(&pool, secret_store(), now).await.unwrap(), 0);
    assert!(agenda_of(&pool, "w1", true).await.get("relay").is_none());
}

// ───────────────────────── Relé «sin clave» (contrato CONTRATO-SIN-CLAVE) ─────────────────────────

fn open_text(url: &str) -> String {
    format!("RELAY_URL={url}\n")
}

fn open_relay() -> FakeRelay {
    let relay = FakeRelay::start(BOOT);
    relay.state.lock().unwrap().first_office_open = true;
    relay
}

#[sqlx::test(migrations = "./migrations")]
async fn sin_clave_el_primer_pc_se_registra_solo_y_muestra_la_huella(pool: PgPool) {
    let _gate = fresh().await;
    let relay = open_relay();
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&open_text(&relay.url))).await, AutoEnroll::Enrolled);
    let status = config::status(&pool).await.unwrap();
    assert!(status.enrolled && status.mode == "relay", "{status:?}");
    let fingerprint = status.fingerprint.clone().expect("huella para que el dueño compruebe su relé");
    let epoch = status.store_epoch.clone().unwrap();
    assert!(fingerprint.starts_with(&status.device_id.clone().unwrap().to_uppercase()[..4]), "{fingerprint}");
    assert!(fingerprint.ends_with(&epoch.to_uppercase().chars().take(8).collect::<String>()), "{fingerprint}");
    // Segundo arranque: ya está dado de alta; no hay otra alta.
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&open_text(&relay.url))).await, AutoEnroll::AlreadyEnrolled);
    assert_eq!(relay.state.lock().unwrap().devices.iter().filter(|d| d.role == "office").count(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn sin_clave_un_segundo_pc_sin_aprobacion_es_rechazado(pool: PgPool) {
    let _gate = fresh().await;
    let relay = open_relay();
    // Otro PC se adelantó (otra clave): este queda sin alta y se le pide el código.
    relay.state.lock().unwrap().devices.push(super::fake_relay::Dev {
        id: "aa".repeat(16), pk: [9; 32], enc: Some("x".into()), role: "office".into(), name: "Otro PC".into(), status: "active".into(), ..Default::default()
    });
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&open_text(&relay.url))).await, AutoEnroll::NeedsCode);
    assert!(!config::status(&pool).await.unwrap().enrolled);
    let error = config::enroll(&pool, secret_store(), relay.url.clone(), String::new()).await.unwrap_err().to_string();
    assert!(error.contains("Ya hay un PC registrado") && error.contains("código de arranque"), "{error}");
    // Con código de arranque equivocado: sigue rechazado; con el bueno entra (vía de siempre).
    assert!(config::enroll(&pool, secret_store(), relay.url.clone(), "zzzz-zzzz-zzzz-zzzz-zzzz".into()).await.is_err());
    assert!(config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.is_ok());
}

#[sqlx::test(migrations = "./migrations")]
async fn sin_clave_con_la_ventana_vencida_o_el_relé_cerrado_pide_el_codigo(pool: PgPool) {
    let _gate = fresh().await;
    let relay = open_relay();
    relay.state.lock().unwrap().open_window_closed = true;
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&open_text(&relay.url))).await, AutoEnroll::NeedsCode);
    let error = config::enroll(&pool, secret_store(), relay.url.clone(), String::new()).await.unwrap_err().to_string();
    assert!(error.contains("ventana") && error.contains("código de arranque"), "{error}");
    // Un relé sin la bandera responde 400 «code requerido».
    let closed = FakeRelay::start(BOOT);
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&open_text(&closed.url))).await, AutoEnroll::NeedsCode);
    let error = config::enroll(&pool, secret_store(), closed.url.clone(), String::new()).await.unwrap_err().to_string();
    assert!(error.contains("no permite el alta sin clave"), "{error}");
    assert!(!config::status(&pool).await.unwrap().enrolled);
}

#[sqlx::test(migrations = "./migrations")]
async fn sin_clave_la_invitacion_no_caduca_se_canjea_meses_despues_y_se_revoca(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = open_relay();
    relay.state.lock().unwrap().invite_no_expiry = true;
    assert_eq!(auto::auto_enroll(&pool, secret_store(), Some(&open_text(&relay.url))).await, AutoEnroll::Enrolled);
    let now = chrono::Utc::now().timestamp();
    assert_eq!(auto::ensure_links(&pool, secret_store(), now).await.unwrap(), 1);
    let (id, expires): (String, i64) = sqlx::query_as("SELECT invitation_id, expires_at FROM relay_auto_links").fetch_one(&pool).await.unwrap();
    assert_eq!(expires, 253_402_300_799, "el relé la emitió sin caducidad");
    let list = invitations::list(&pool, secret_store()).await.unwrap();
    assert!(list.iter().any(|i| i.id == id && i.no_expiry));
    let agenda = agenda_of(&pool, "w1", true).await;
    let (_, code, _) = invitations::parse_link_code(agenda["relay"]["link_code"].as_str().unwrap()).unwrap();
    // 200 días después el celular la canjea igual.
    relay.state.lock().unwrap().skew = 200 * 86_400;
    let (phone, key) = new_phone(&relay.url, 51);
    phone_joins(&phone, &key, &code, "Celular de Andrés", None).await.unwrap();
    // Agotada (1 uso): otro celular no entra.
    let (phone2, key2) = new_phone(&relay.url, 52);
    assert!(phone_joins(&phone2, &key2, &code, "Otro", None).await.is_err());
    assert!(!audit_actions(&pool).await.contains(&code));

    // Revocada desde el PC: ni siquiera un celular nuevo la canjea.
    sqlx::query("DELETE FROM relay_auto_links").execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM relay_invited_devices").execute(&pool).await.unwrap();
    let created = invitations::create_with(&pool, secret_store(), "w1".into(), invitations::Validity::Forever, Some(2)).await.unwrap();
    assert!(created.no_expiry);
    invitations::revoke(&pool, secret_store(), created.id.clone().unwrap()).await.unwrap();
    let (phone3, key3) = new_phone(&relay.url, 53);
    let refused = phone_joins(&phone3, &key3, &created.code, "Tarde", None).await.unwrap_err();
    assert_eq!(refused.code(), Some("code_expired"));
}

#[sqlx::test(migrations = "./migrations")]
async fn un_rele_sin_politica_de_no_caducar_recibe_la_vigencia_de_siempre(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let before = relay.state.lock().unwrap().server_time();
    let created = invitations::create_with(&pool, secret_store(), "w1".into(), invitations::Validity::Forever, Some(1)).await.unwrap();
    assert!(!created.no_expiry);
    let days = (created.expires_at - before) / 86_400;
    assert!((6..=7).contains(&days), "7 días: {days}");
}

#[sqlx::test(migrations = "./migrations")]
async fn con_la_capacidad_encendida_la_publicacion_prepara_la_invitacion_sin_caducidad(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    auto::suspend_publishing_links(false);
    let relay = FakeRelay::start(BOOT);
    relay.state.lock().unwrap().invite_no_expiry = true;
    config::enroll(&pool, secret_store(), relay.url.clone(), BOOT.into()).await.unwrap();
    let _ = service::scan_once(None, &pool).await;
    let expires: Vec<i64> = sqlx::query_scalar("SELECT expires_at FROM relay_auto_links").fetch_all(&pool).await.unwrap();
    auto::suspend_publishing_links(true);
    assert_eq!(expires, vec![253_402_300_799]);
}

#[sqlx::test(migrations = "./migrations")]
async fn un_rechazo_definitivo_avisa_al_celular_antes_de_confirmar(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    let body = serde_json::to_string(&workday("exp-w1-r", 1)).unwrap();
    // El id del mensaje en el relé no tiene por qué ser el de la jornada: el aviso cita el de la jornada.
    let message = relay.phone_sends(&phone, "workday", "envio-1", &body, false);
    service::scan_once(None, &pool).await.unwrap();
    let files = service::fetch_new(&pool).await.unwrap();

    ack(&pool, &files[0], "rejected").await;
    assert_eq!(relay.status_of(&message).as_deref(), Some("acked"));
    let notices = live(&relay, &phone, "notice");
    assert_eq!(notices.len(), 1, "{notices:?}");
    let notice: Value = serde_json::from_str(&notices[0].body).unwrap();
    assert_eq!(notice, json!({ "type": "workday_rejected", "export_id": "exp-w1-r", "reason": "motivo de prueba" }));
    assert!(notices[0].export_id.starts_with(&format!("notice-{message}-")));
    assert!(!notices[0].encrypted);
}

#[test]
fn el_aviso_de_rechazo_saca_el_motivo_de_la_nota_y_lo_recorta() {
    use super::transport::rejection_notice;
    let note = "Archivo: a.json\nRechazado: 2026-12-30 10:00\nMotivo: Esta jornada es de otra base de datos\n";
    let notice: Value = serde_json::from_str(&rejection_notice("exp-1", note.as_bytes())).unwrap();
    assert_eq!(notice["reason"], "Esta jornada es de otra base de datos");
    assert_eq!(notice["export_id"], "exp-1");
    let long: Value = serde_json::from_str(&rejection_notice("e", format!("Motivo: {}", "x".repeat(900)).as_bytes())).unwrap();
    assert_eq!(long["reason"].as_str().unwrap().len(), 300);
}
