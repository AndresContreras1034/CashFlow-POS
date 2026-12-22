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
use crate::modules::drive_sync::testing::fake_script;
use crate::modules::sales::workday_import::import_workday_sales;

static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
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
    assert!(status.enrolled && status.mode == "drive", "Drive sigue siendo el predeterminado");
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
async fn una_jornada_cifrada_llega_en_claro_y_una_ilegible_se_rechaza_sin_bucle(pool: PgPool) {
    let _gate = fresh().await;
    seed_catalog(&pool).await;
    let relay = setup(&pool, Mode::Relay).await;
    let phone = relay.add_phone("Andrés", Some("w1"), None);
    let plain = serde_json::to_string(&workday("exp-w1-1", 1)).unwrap();
    let sealed = envelope::seal(plain.as_bytes(), &office_public(&relay), "workday", "exp-w1-1").unwrap();
    let ok = relay.phone_sends(&phone, "workday", "exp-w1-1", &sealed, true);
    // Sobre cifrado para OTRA clave (p. ej. el celular cifró con una office-key vieja) y texto corrupto.
    let wrong_key = envelope::seal(plain.as_bytes(), &envelope::public_of(&[3u8; 32]), "workday", "exp-w1-2").unwrap();
    let unreadable = relay.phone_sends(&phone, "workday", "exp-w1-2", &wrong_key, true);
    let garbage = relay.phone_sends(&phone, "workday", "exp-w1-3", "esto ni es un sobre", true);
    // Un sobre alterado en un carácter del texto cifrado.
    let tampered = sealed.replacen("\"ct\":\"", "\"ct\":\"AA", 1);
    let altered = relay.phone_sends(&phone, "workday", "exp-w1-4", &tampered, true);

    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(status.ready, 4);
    let files = service::fetch_new(&pool).await.unwrap();
    let by_id = |id: &str| files.iter().find(|f| f.relative_path.contains(id)).unwrap();
    assert_eq!(by_id(&ok).raw, plain, "el PC descifra con su clave");
    for bad in [&unreadable, &garbage, &altered] {
        let raw: Value = serde_json::from_str(&by_id(bad).raw).unwrap();
        assert!(raw.get("relay_error").is_some(), "{raw}");
        // El front la marca inválida y se rechaza: se confirma en el relé con su motivo.
        ack(&pool, by_id(bad), "rejected").await;
        assert_eq!(relay.status_of(bad).as_deref(), Some("acked"));
    }
    // Sin bucle: lo rechazado no vuelve a ofrecerse ni se vuelve a sondear indefinidamente.
    service::scan_once(None, &pool).await.unwrap();
    assert_eq!(service::fetch_new(&pool).await.unwrap().len(), 1);
    let rejected: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM drive_sync_files WHERE state = 'rejected'").fetch_one(&pool).await.unwrap();
    assert_eq!(rejected, 3);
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
    // Cambia el nombre del negocio: solo se reenvía la configuración.
    sqlx::query("UPDATE app_settings SET business_name = 'Dulces del Sur' WHERE id = 1").execute(&pool).await.unwrap();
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
