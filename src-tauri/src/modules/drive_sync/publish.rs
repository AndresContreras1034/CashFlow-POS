//! Publicación del PC hacia los celulares: inventario (general y por
//! vendedor) y configuración por vendedor, escritos de forma atómica en la
//! carpeta sincronizada. Solo se escribe cuando cambió el contenido.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use chrono::{Local, NaiveDateTime, Timelike};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;

use super::scanner::{sanitize_vendor_id, vendor_folder};
use super::service::{audit, transport};
use super::transport::{blocking, sha256_hex, RemoteEntry, SyncTransport};
use super::DIR_INVENTARIO;
use crate::errors::app_error::AppError;
use crate::modules::audit::models::AuditOutcome;

pub const DIR_CONFIGURACION: &str = "configuracion";
pub const DIR_ARCHIVO: &str = "archivo";
/// Cuántos archivos se conservan por carpeta; el resto va a `archivo/`.
pub const KEEP_LAST: usize = 7;

#[derive(Debug, Clone)]
pub struct Worker {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default)]
pub struct Business {
    pub name: String,
    pub email: Option<String>,
    pub phone: Option<String>,
}

/// Un archivo listo para escribir.
#[derive(Debug, Clone)]
pub struct Output {
    /// Clave estable del destino: `general`, `vendor:<id>` o `setup:<id>`.
    pub target: String,
    /// Carpeta destino y prefijo del nombre (para la retención).
    pub dir: String,
    pub prefix: &'static str,
    pub relative_path: String,
    pub bytes: Vec<u8>,
    /// Hash del contenido sin la fecha de generación.
    pub hash: String,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublishReport {
    pub published: Vec<String>,
    pub unchanged: usize,
    pub archived: usize,
    pub errors: Vec<String>,
    /// Avisos que no impiden publicar (H-09/R-03: un archivo llegó al 70 % del tope del relé).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// Relé: envíos que esperan la ventana de coalescencia (o el presupuesto diario); salen solos después.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub deferred: usize,
    /// Segundos hasta que el primero de los envíos en espera puede salir.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_in_secs: Option<u64>,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

impl PublishReport {
    pub fn summary(&self) -> String {
        format!(
            "{} publicado(s), {} sin cambios, {} archivado(s){}{}{}",
            self.published.len(),
            self.unchanged,
            self.archived,
            if self.errors.is_empty() { String::new() } else { format!(", {} con error", self.errors.len()) },
            if self.warnings.is_empty() { String::new() } else { format!(", {} aviso(s)", self.warnings.len()) },
            if self.deferred == 0 { String::new() } else { format!(", {} en espera de su ventana", self.deferred) }
        )
    }
}

fn ascii_fold(c: char) -> Option<char> {
    Some(match c {
        'á' | 'à' | 'ä' | 'â' => 'a',
        'Á' | 'À' | 'Ä' | 'Â' => 'A',
        'é' | 'è' | 'ë' | 'ê' => 'e',
        'É' | 'È' | 'Ë' | 'Ê' => 'E',
        'í' | 'ì' | 'ï' | 'î' => 'i',
        'Í' | 'Ì' | 'Ï' | 'Î' => 'I',
        'ó' | 'ò' | 'ö' | 'ô' => 'o',
        'Ó' | 'Ò' | 'Ö' | 'Ô' => 'O',
        'ú' | 'ù' | 'ü' | 'û' => 'u',
        'Ú' | 'Ù' | 'Ü' | 'Û' => 'U',
        'ñ' => 'n',
        'Ñ' => 'N',
        'ç' => 'c',
        'Ç' => 'C',
        c if c.is_ascii_alphanumeric() => c,
        _ => return None,
    })
}

/// Igual que `fileSlug` del front: «Ñoño Pérez» -> «Nono-Perez».
pub fn file_slug(value: &str) -> String {
    let mut out = String::new();
    for c in value.chars() {
        match ascii_fold(c) {
            Some(c) => out.push(c),
            None if !out.is_empty() && !out.ends_with('-') => out.push('-'),
            None => {}
        }
    }
    out.truncate(40);
    out.trim_end_matches('-').to_string()
}

fn content_hash(value: &Value) -> String {
    let mut copy = value.clone();
    if let Some(map) = copy.as_object_mut() {
        map.remove("generated_on");
        // H-08: la marca propia del contenido cambia en cada publicación; no cuenta como cambio.
        map.remove("generated_at");
        map.remove("snapshot_seq");
    }
    sha256_hex(copy.to_string().as_bytes())
}

/// Marca monotónica del contenido del inventario (H-08). Nunca baja, ni siquiera si el reloj del PC
/// retrocede: es el mayor entre «la anterior + 1» y «ahora en milisegundos».
pub async fn next_snapshot_seq(pool: &PgPool) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar(
        "UPDATE drive_sync_settings
            SET snapshot_seq = GREATEST(snapshot_seq + 1, (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT)
          WHERE id = 1
          RETURNING snapshot_seq",
    )
    .fetch_one(pool)
    .await?)
}

/// Añade al inventario su identidad propia: `snapshot_seq` (orden) y `generated_at` (UTC, ms). El celular
/// debe comparar estas marcas —no el nombre del archivo de Drive ni el `export_id` del relé— para no
/// aplicar un inventario más viejo sobre uno más nuevo cuando llegan por los dos medios.
pub fn stamp_snapshot(value: &mut Value, seq: i64, at: chrono::DateTime<chrono::Utc>) {
    if let Some(map) = value.as_object_mut() {
        map.insert("snapshot_seq".into(), Value::from(seq));
        map.insert("generated_at".into(), Value::from(at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)));
    }
}

/// El inventario con sus marcas (`base_id`, `snapshot_seq`, `generated_at`): el mismo para lo que se
/// publica y para el archivo que se descarga a mano.
pub async fn stamped_inventory(pool: &PgPool) -> Result<Value, AppError> {
    let snapshot = crate::modules::sales::workday_import::inventory_snapshot(pool).await?;
    let mut value = serde_json::to_value(&snapshot).map_err(|e| AppError::Internal(e.to_string()))?;
    stamp_snapshot(&mut value, next_snapshot_seq(pool).await?, chrono::Utc::now());
    Ok(value)
}

fn pretty(value: &Value) -> Vec<u8> {
    serde_json::to_vec_pretty(value).unwrap_or_default()
}

/// Archivo de configuración de un vendedor (mismo contenido que `buildWorkerSetup`).
pub fn setup_output(worker: &Worker, business: &Business, now: NaiveDateTime) -> Option<Output> {
    let folder = sanitize_vendor_id(&vendor_folder(&worker.id))?;
    let mut value = json!({
        "format": "cashflow-worker-setup",
        "format_version": 1,
        "worker": { "id": worker.id, "name": worker.name },
        "admin_email": business.email.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "business_name": business.name,
    });
    if let Some(phone) = business.phone.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        value["business_phone"] = json!(phone);
    }
    let slug = match file_slug(&worker.name) {
        s if s.is_empty() => folder.clone(),
        s => s,
    };
    let dir = format!("{DIR_CONFIGURACION}/{folder}");
    Some(Output {
        target: format!("setup:{folder}"),
        relative_path: format!("{dir}/Configuracion_{}_{slug}.json", now.format("%Y-%m-%d")),
        dir,
        prefix: "Configuracion_",
        hash: content_hash(&value),
        bytes: pretty(&value),
    })
}

/// El inventario con solo las tiendas del vendedor (`folder` ya saneado).
pub fn vendor_snapshot(snapshot: &Value, folder: &str) -> Value {
    let mut copy = snapshot.clone();
    if let Some(stores) = copy.get_mut("route_stores").and_then(Value::as_array_mut) {
        stores.retain(|s| {
            s.get("worker_id")
                .and_then(Value::as_str)
                .is_some_and(|id| vendor_folder(id) == folder)
        });
    }
    for key in ["credit_adjustments", "carried_credits"] {
        if let Some(credits) = copy.get_mut(key).and_then(Value::as_array_mut) {
            credits.retain(|c| {
                c.get("worker_id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| vendor_folder(id) == folder)
            });
        }
    }
    copy
}

/// Todos los archivos a publicar: inventario general, por vendedor y configuración.
pub fn build_outputs(snapshot: &Value, workers: &[Worker], business: &Business, now: NaiveDateTime) -> Vec<Output> {
    let stamp = now.format("%Y-%m-%d_%H-%M");
    let name = format!("Inventario_{stamp}.json");
    let mut outputs = vec![Output {
        target: "general".into(),
        dir: DIR_INVENTARIO.into(),
        prefix: "Inventario_",
        relative_path: format!("{DIR_INVENTARIO}/{name}"),
        bytes: pretty(snapshot),
        hash: content_hash(snapshot),
    }];
    let mut seen = std::collections::HashSet::new();
    for worker in workers {
        let Some(folder) = sanitize_vendor_id(&vendor_folder(&worker.id)) else { continue };
        if !seen.insert(folder.clone()) {
            continue;
        }
        let own = vendor_snapshot(snapshot, &folder);
        let dir = format!("{DIR_INVENTARIO}/por_vendedor/{folder}");
        outputs.push(Output {
            target: format!("vendor:{folder}"),
            relative_path: format!("{dir}/{name}"),
            dir,
            prefix: "Inventario_",
            bytes: pretty(&own),
            hash: content_hash(&own),
        });
        outputs.extend(setup_output(worker, business, now));
    }
    outputs
}

/// Dos IDs que dan la misma carpeta compartirían inventario y tiendas: se avisa.
fn folder_collisions(workers: &[Worker]) -> Vec<String> {
    let mut owners: HashMap<String, &str> = HashMap::new();
    workers
        .iter()
        .filter_map(|worker| {
            let folder = vendor_folder(&worker.id);
            let first = *owners.entry(folder.clone()).or_insert(&worker.id);
            (first != worker.id).then(|| {
                format!("Los IDs «{first}» y «{}» usan la misma carpeta «{folder}»; cambia uno", worker.id)
            })
        })
        .collect()
}

/// Carpeta de archivo para una carpeta publicada.
fn archive_dir(dir: &str) -> String {
    match dir.strip_prefix(&format!("{DIR_INVENTARIO}/por_vendedor/")) {
        Some(vendor) => format!("{DIR_INVENTARIO}/{DIR_ARCHIVO}/{vendor}"),
        None if dir == DIR_INVENTARIO => format!("{DIR_INVENTARIO}/{DIR_ARCHIVO}"),
        None => format!("{dir}/{DIR_ARCHIVO}"),
    }
}

/// Qué archivos de `dir` (solo hijos directos) sobran: del más nuevo al más
/// viejo por fecha de modificación y nombre, se conservan `keep`.
pub fn excess_files(entries: &[RemoteEntry], dir: &str, prefix: &str, keep: usize) -> Vec<String> {
    let mut own: Vec<&RemoteEntry> = entries
        .iter()
        .filter(|e| {
            e.relative_path
                .strip_prefix(&format!("{dir}/"))
                .is_some_and(|rest| !rest.contains('/') && rest.starts_with(prefix) && rest.ends_with(".json"))
        })
        .collect();
    own.sort_by(|a, b| (b.modified_ms, &b.relative_path).cmp(&(a.modified_ms, &a.relative_path)));
    own.into_iter().skip(keep).map(|e| e.relative_path.clone()).collect()
}

/// Escribe lo que cambió y aplica la retención. `known` es destino -> (hash, ruta).
pub fn publish_outputs(
    transport: &dyn SyncTransport,
    outputs: &[Output],
    known: &HashMap<String, (String, String)>,
) -> PublishReport {
    let mut report = PublishReport::default();
    // Un solo listado por carpeta raíz dice qué archivos siguen en Drive; leer cada uno entero
    // solo para comprobarlo bajaba megas por cada vendedor en cada publicación.
    let mut present: HashSet<String> = HashSet::new();
    let mut listed_all = true;
    let tops: BTreeSet<&str> = outputs
        .iter()
        .filter_map(|o| o.relative_path.split('/').next())
        .collect();
    for top in tops {
        match transport.list(top) {
            Ok(entries) => present.extend(entries.into_iter().map(|e| e.relative_path)),
            Err(_) => listed_all = false,
        }
    }
    for output in outputs {
        let up_to_date = known.get(&output.target).is_some_and(|(hash, path)| {
            *hash == output.hash
                && if listed_all { present.contains(path) } else { transport.read(path).is_ok() }
        });
        if up_to_date {
            report.unchanged += 1;
            continue;
        }
        if let Err(e) = transport.write(&output.relative_path, &output.bytes) {
            report.errors.push(format!("{}: {e}", output.relative_path));
            continue;
        }
        report.published.push(output.relative_path.clone());
        let entries = match transport.list(&output.dir) {
            Ok(e) => e,
            Err(e) => {
                report.errors.push(format!("{}: {e}", output.dir));
                continue;
            }
        };
        for old in excess_files(&entries, &output.dir, output.prefix, KEEP_LAST) {
            let file = old.rsplit('/').next().unwrap_or(&old);
            let to = format!("{}/{file}", archive_dir(&output.dir));
            match transport.move_verified(&old, &to) {
                Ok(()) => report.archived += 1,
                Err(e) => report.errors.push(format!("{old}: {e}")),
            }
        }
    }
    report
}

fn lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

async fn load_business(pool: &PgPool) -> Result<Business, AppError> {
    let row: Option<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT business_name, email, phone FROM app_settings WHERE id = 1")
            .fetch_optional(pool)
            .await?;
    Ok(row.map(|(name, email, phone)| Business { name, email, phone }).unwrap_or_default())
}

async fn load_workers(pool: &PgPool) -> Result<Vec<Worker>, AppError> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, name FROM field_workers WHERE is_active ORDER BY id")
            .fetch_all(pool)
            .await?;
    Ok(rows.into_iter().map(|(id, name)| Worker { id, name }).collect())
}

/// ¿Hay algún medio configurado (Drive con su dirección guardada, o el relé con el PC registrado,
/// según el transporte elegido)? No toca la red ni las claves.
async fn drive_configured(pool: &PgPool) -> Result<(), AppError> {
    let drive = super::relay::config::drive_active(pool).await?;
    let relay = super::relay::config::relay_active(pool).await?;
    if !drive && !relay {
        return Err(AppError::validation("La sincronización no está configurada"));
    }
    Ok(())
}

async fn apply(pool: &PgPool, outputs: Vec<Output>) -> Result<PublishReport, AppError> {
    let sync = transport(pool)
        .await?
        .ok_or_else(|| AppError::validation("La sincronización con Drive no está configurada"))?;
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT target, sha256, relative_path FROM drive_publish_targets")
            .fetch_all(pool)
            .await?;
    let known: HashMap<_, _> = rows.into_iter().map(|(t, h, p)| (t, (h, p))).collect();
    let planned = outputs.clone();
    // Con el script remoto cada archivo es una llamada de red: va en un hilo aparte.
    let report = blocking(move || Ok(publish_outputs(&*sync, &outputs, &known))).await?;
    for output in planned.iter().filter(|o| report.published.contains(&o.relative_path)) {
        sqlx::query(
            "INSERT INTO drive_publish_targets (target, sha256, relative_path) VALUES ($1, $2, $3)
             ON CONFLICT (target) DO UPDATE
             SET sha256 = EXCLUDED.sha256, relative_path = EXCLUDED.relative_path, published_at = NOW()",
        )
        .bind(&output.target)
        .bind(&output.hash)
        .bind(&output.relative_path)
        .execute(pool)
        .await?;
    }
    Ok(report)
}

async fn record(pool: &PgPool, reason: &str, result: &Result<PublishReport, AppError>) {
    let (summary, error, outcome, text) = match result {
        Ok(r) => (
            Some(r.summary()),
            (!r.errors.is_empty()).then(|| r.errors.join(" · ")),
            if r.errors.is_empty() { AuditOutcome::Success } else { AuditOutcome::Failure },
            format!("Publicación en Drive ({reason}): {}", r.summary()),
        ),
        Err(e) => (None, Some(e.to_string()), AuditOutcome::Failure, format!("Publicación en Drive ({reason}) falló")),
    };
    let _ = sqlx::query(
        "UPDATE drive_sync_settings
         SET last_publish_at = NOW(), last_publish_summary = $1, last_publish_error = $2 WHERE id = 1",
    )
    .bind(&summary)
    .bind(&error)
    .execute(pool)
    .await;
    audit(pool, "drive_sync_publish", outcome, None, text, error).await;
}

async fn set_pending(pool: &PgPool, pending: bool) {
    let _ = sqlx::query("UPDATE drive_sync_settings SET publish_pending = $1 WHERE id = 1")
        .bind(pending)
        .execute(pool)
        .await;
}

/// Publica inventario (general y por vendedor) y configuración de TODOS los
/// trabajadores activos, incluidos los creados antes de activar Drive. Los
/// archivos que no cambiaron no se reescriben.
///
/// Si algo no se pudo escribir, queda marcado como pendiente y se reintenta solo.
pub async fn publish_all(pool: &PgPool, reason: &str) -> Result<PublishReport, AppError> {
    let _guard = lock().lock().await;
    let configured = drive_configured(pool).await.is_ok();
    // Se limpia al empezar: un cambio que llegue mientras se publica lo vuelve a marcar.
    if configured {
        set_pending(pool, false).await;
    }
    let result = async {
        drive_configured(pool).await?;
        let value = stamped_inventory(pool).await?;
        let workers = load_workers(pool).await?;
        let now = Local::now().naive_local();
        let mut outputs = build_outputs(&value, &workers, &load_business(pool).await?, now);
        // Relé automático (apagado hasta encender la capacidad): prepara la invitación de cada trabajador.
        if crate::modules::agenda::capabilities::relay_auto_link_enabled() && !crate::modules::drive_sync::relay::auto::publishing_links_suspended() {
            if let Err(e) = super::relay::auto::ensure_links(pool, super::relay::sync::secret_store(), chrono::Utc::now().timestamp()).await {
                tracing::warn!(error = %e, "relé automático: invitaciones sin preparar");
            }
        }
        // Un fallo de la agenda no frena el inventario ni la configuración.
        outputs.extend(crate::modules::agenda::publish::outputs(pool, now).await.inspect_err(|e| tracing::warn!(error = %e, "agenda sin publicar")).unwrap_or_default());
        let drive_on = super::relay::config::drive_active(pool).await?;
        let relay_on = super::relay::config::relay_active(pool).await?;
        let mut report = PublishReport::default();
        if drive_on {
            match apply(pool, outputs.clone()).await {
                Ok(done) => report = done,
                // Con el relé también activo, un fallo de Drive no impide publicar por el relé.
                Err(e) if relay_on => report.errors.push(format!("Drive: {e}")),
                Err(e) => return Err(e),
            }
        }
        if relay_on {
            let store = super::relay::sync::secret_store();
            let gap = if reason == "manual" { 0 } else { super::relay::publish::MIN_GAP_SECS };
            match super::relay::publish::publish_with_gap(pool, &*store, &outputs, chrono::Utc::now().timestamp(), gap).await {
                Ok(done) => {
                    report.published.extend(done.published);
                    report.unchanged += done.unchanged;
                    report.warnings.extend(done.warnings);
                    report.deferred += done.deferred;
                    report.retry_in_secs = [report.retry_in_secs, done.retry_in_secs].into_iter().flatten().min();
                    report.errors.extend(done.errors.into_iter().map(|e| format!("Relé: {e}")));
                }
                Err(e) => report.errors.push(format!("Relé: {e}")),
            }
        }
        // Lo que espera su ventana de coalescencia queda pendiente: el ciclo de fondo lo publica solo.
        if !report.errors.is_empty() || report.deferred > 0 {
            set_pending(pool, true).await;
        }
        // Los IDs que chocan son un problema de datos, no transitorio: se avisa, sin reintentar.
        report.errors.extend(folder_collisions(&workers));
        Ok(report)
    }
    .await;
    if configured && result.is_err() {
        set_pending(pool, true).await;
    }
    record(pool, reason, &result).await;
    result
}

/// Algo cambió (trabajador creado o editado, tiendas asignadas, Drive activado):
/// se marca como pendiente y se publica ya. Si no se puede en este momento
/// (Drive sin abrir, carpeta no disponible), queda pendiente y sale solo: cada
/// 15 minutos y al abrir la app. Sin Drive configurado no hace nada.
pub async fn request_publish(pool: &PgPool, reason: &str) {
    if drive_configured(pool).await.is_err() {
        return;
    }
    set_pending(pool, true).await;
    let _ = publish_all(pool, reason).await;
}

/// Espera antes de publicar un cambio del catálogo: varios cambios seguidos (un producto con
/// sus variantes y su stock) salen en una sola publicación.
const PUBLISH_DELAY: std::time::Duration = std::time::Duration::from_secs(4);
static PUBLISH_SCHEDULED: AtomicBool = AtomicBool::new(false);

/// `true` si esta llamada debe programar la publicación; `false` si ya hay una esperando.
fn claim_publish_slot(flag: &AtomicBool) -> bool {
    !flag.swap(true, Ordering::SeqCst)
}

/// El catálogo cambió (categoría, producto, variante o existencias): publica en segundo plano a los
/// pocos segundos, para que el celular lo reciba en su siguiente vuelta. No espera a Drive, así la
/// pantalla no se queda esperando una subida lenta o sin internet; si falla, queda pendiente y sale
/// solo (cada minuto). Sin Drive configurado no hace nada.
pub fn publish_soon(pool: &PgPool, reason: &'static str) {
    // Solo con la app corriendo (`spawn`), igual que `stock_changed`: en las pruebas una publicación
    // diferida aterrizaba en mitad de otra prueba y dejaba archivos de más (carrera intermitente).
    if !BACKGROUND_PUBLISH.load(Ordering::SeqCst) || !claim_publish_slot(&PUBLISH_SCHEDULED) {
        return;
    }
    let pool = pool.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PUBLISH_DELAY).await;
        // Un cambio que llegue durante la publicación programa otra.
        PUBLISH_SCHEDULED.store(false, Ordering::SeqCst);
        request_publish(&pool, reason).await;
    });
}

/// H-07: espera antes de publicar un cambio de EXISTENCIAS. Más larga que la del catálogo: una caja
/// que vende cada pocos segundos no debe provocar una publicación por venta; todo lo que ocurra en
/// esta ventana sale en una sola (y la huella del contenido evita reescribir lo que no cambió).
const STOCK_PUBLISH_DELAY: std::time::Duration = std::time::Duration::from_secs(15);
static STOCK_SCHEDULED: AtomicBool = AtomicBool::new(false);
/// La publicación en segundo plano solo se activa con la app corriendo (`spawn`): en las pruebas
/// no queda ninguna tarea durmiendo con el pool y solo se anota el pedido.
static BACKGROUND_PUBLISH: AtomicBool = AtomicBool::new(false);

type StockRequests = std::collections::HashMap<String, Vec<&'static str>>;

fn stock_requests_log() -> &'static std::sync::Mutex<StockRequests> {
    static LOG: OnceLock<std::sync::Mutex<StockRequests>> = OnceLock::new();
    LOG.get_or_init(Default::default)
}

fn database_of(pool: &PgPool) -> String {
    pool.connect_options().get_database().unwrap_or_default().to_string()
}

/// Motivos con los que se pidió publicar por un cambio de existencias en esta base (los últimos 64).
/// Sirve a las pruebas y al diagnóstico: cada camino que mueve stock debe dejar su pedido.
pub fn stock_requests(pool: &PgPool) -> Vec<&'static str> {
    stock_requests_log().lock().unwrap_or_else(|p| p.into_inner()).get(&database_of(pool)).cloned().unwrap_or_default()
}

/// Las existencias del PC cambiaron (venta, devolución, conteo, importación de jornadas, anulación…):
/// los celulares deben enterarse sin esperar la hora diaria. Se junta con lo que llegue en los
/// próximos segundos y sale en UNA publicación; no espera a Drive ni al relé. Sin sincronización
/// configurada no hace nada. Llamar solo cuando el cambio ya se confirmó.
pub fn stock_changed(pool: &PgPool, reason: &'static str) {
    {
        let mut log = stock_requests_log().lock().unwrap_or_else(|p| p.into_inner());
        let list = log.entry(database_of(pool)).or_default();
        list.push(reason);
        if list.len() > 64 {
            list.remove(0);
        }
    }
    if !BACKGROUND_PUBLISH.load(Ordering::SeqCst) || !claim_publish_slot(&STOCK_SCHEDULED) {
        return;
    }
    let pool = pool.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STOCK_PUBLISH_DELAY).await;
        // Un cambio que llegue durante la publicación programa otra.
        STOCK_SCHEDULED.store(false, Ordering::SeqCst);
        request_publish(&pool, reason).await;
    });
}

/// Deja pasar el resultado y, si salió bien, avisa que cambiaron las existencias (H-07).
pub fn after_stock_change<T, E>(pool: &PgPool, reason: &'static str, result: Result<T, E>) -> Result<T, E> {
    if result.is_ok() {
        stock_changed(pool, reason);
    }
    result
}

/// Qué publicación toca ahora, si alguna: la diaria o la de cambios pendientes.
pub fn publish_reason(daily_enabled: bool, daily_is_due: bool, pending: bool) -> Option<&'static str> {
    if daily_enabled && daily_is_due {
        Some("hora diaria")
    } else if pending {
        Some("cambios pendientes")
    } else {
        None
    }
}

/// ¿Está la app corriendo (`spawn`)? Las publicaciones en segundo plano solo se programan entonces; en las
/// pruebas aterrizaban en mitad de otra y dejaban archivos de más (carrera intermitente).
pub fn background_publish_enabled() -> bool {
    BACKGROUND_PUBLISH.load(Ordering::SeqCst)
}

/// Tras confirmar un import: publica solo si el catálogo cambió.
pub async fn publish_after_import(pool: &PgPool) {
    if drive_configured(pool).await.is_ok() {
        let _ = publish_all(pool, "tras importar").await;
    }
}

pub async fn set_schedule(pool: &PgPool, daily: bool, time: &str) -> Result<(), AppError> {
    let valid = time.len() == 5
        && time.split_once(':').is_some_and(|(h, m)| {
            h.parse::<u32>().is_ok_and(|h| h < 24) && m.parse::<u32>().is_ok_and(|m| m < 60)
        });
    if !valid {
        return Err(AppError::validation("La hora debe tener el formato HH:MM"));
    }
    sqlx::query("UPDATE drive_sync_settings SET publish_daily = $1, publish_time = $2 WHERE id = 1")
        .bind(daily)
        .bind(time)
        .execute(pool)
        .await?;
    Ok(())
}

/// ¿Toca la publicación diaria? `last` es el último día en que corrió.
pub fn daily_due(now: NaiveDateTime, time: &str, last: Option<chrono::NaiveDate>) -> bool {
    let Some((h, m)) = time.split_once(':').and_then(|(h, m)| Some((h.parse::<u32>().ok()?, m.parse::<u32>().ok()?))) else {
        return false;
    };
    last != Some(now.date()) && (now.hour(), now.minute()) >= (h, m)
}

const RETRY_DAILY: std::time::Duration = std::time::Duration::from_secs(15 * 60);

fn published_ok(result: &Result<PublishReport, AppError>) -> bool {
    result.as_ref().is_ok_and(|report| report.errors.is_empty())
}

/// Tarea de fondo: revisa cada minuto si toca la publicación diaria.
pub fn spawn(pool: PgPool) {
    BACKGROUND_PUBLISH.store(true, Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(45)).await;
        let mut retry_after: Option<std::time::Instant> = None;
        loop {
            let row: Option<(bool, String, Option<chrono::NaiveDate>, bool)> = sqlx::query_as(
                "SELECT publish_daily, publish_time, last_daily_on, publish_pending
                 FROM drive_sync_settings WHERE id = 1
                 AND ((remote_url IS NOT NULL AND transport_mode IN ('drive', 'both'))
                      OR (relay_device_id IS NOT NULL AND transport_mode IN ('relay', 'both')))",
            )
            .fetch_optional(&pool)
            .await
            .ok()
            .flatten();
            if let Some((daily, time, last, pending)) = row {
                let now = Local::now().naive_local();
                let waiting = retry_after.is_some_and(|at| std::time::Instant::now() < at);
                let reason = publish_reason(daily, daily_due(now, &time, last), pending);
                if let (false, Some(reason)) = (waiting, reason) {
                    // Solo cuenta como hecha si salió bien; si no, se reintenta.
                    let result = publish_all(&pool, reason).await;
                    let wait_window = result.as_ref().ok().and_then(|r| r.retry_in_secs.filter(|_| r.deferred > 0));
                    if published_ok(&result) {
                        // Nada falló: si algo espera su ventana de coalescencia, se vuelve a mirar cuando termine.
                        retry_after = wait_window.map(|secs| std::time::Instant::now() + std::time::Duration::from_secs(secs + 2));
                        if reason == "hora diaria" {
                            let _ = sqlx::query("UPDATE drive_sync_settings SET last_daily_on = $1 WHERE id = 1")
                                .bind(now.date())
                                .execute(&pool)
                                .await;
                        }
                    } else {
                        retry_after = Some(std::time::Instant::now() + RETRY_DAILY);
                    }
                }
            }
            super::cleanup::run_if_due(&pool).await;
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn varios_cambios_seguidos_programan_una_sola_publicacion() {
        let flag = super::AtomicBool::new(false);
        assert!(super::claim_publish_slot(&flag));
        assert!(!super::claim_publish_slot(&flag));
        assert!(!super::claim_publish_slot(&flag));
        flag.store(false, super::Ordering::SeqCst);
        assert!(super::claim_publish_slot(&flag));
    }

    #[test]
    fn la_marca_del_inventario_no_cuenta_como_cambio_de_contenido() {
        let base = serde_json::json!({"type": "inventory_snapshot", "products": [{"barcode": "1", "stock": 3}]});
        let mut a = base.clone();
        let mut b = base.clone();
        super::stamp_snapshot(&mut a, 10, chrono::DateTime::from_timestamp_millis(1_766_400_000_000).unwrap());
        super::stamp_snapshot(&mut b, 11, chrono::DateTime::from_timestamp_millis(1_766_400_900_000).unwrap());
        assert_eq!(a["snapshot_seq"], 10);
        assert_eq!(a["generated_at"], "2025-12-22T10:40:00.000Z");
        assert_eq!(super::content_hash(&a), super::content_hash(&b), "solo cambió la marca: no se republica");
        assert_eq!(super::content_hash(&a), super::content_hash(&base));
        // Otro stock sí es otro contenido.
        let mut c = base.clone();
        c["products"][0]["stock"] = serde_json::json!(2);
        super::stamp_snapshot(&mut c, 12, chrono::Utc::now());
        assert_ne!(super::content_hash(&a), super::content_hash(&c));
    }

    #[test]
    fn una_rafaga_de_cambios_de_existencias_programa_una_sola_publicacion() {
        let flag = super::AtomicBool::new(false);
        let programadas = (0..500).filter(|_| super::claim_publish_slot(&flag)).count();
        assert_eq!(programadas, 1, "500 ventas seguidas = una publicación");
        assert!(super::STOCK_PUBLISH_DELAY >= std::time::Duration::from_secs(10));
    }

    use super::*;
    use crate::modules::drive_sync::remote::RemoteScriptTransport;
    use crate::modules::drive_sync::testing::{fake_script, KEY};
    use chrono::NaiveDate;

    fn now() -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, 15).unwrap().and_hms_opt(6, 5, 0).unwrap()
    }

    fn snapshot() -> Value {
        json!({
            "type": "inventory_snapshot", "schema_version": 1, "snapshot_id": "s1",
            "generated_on": "2026-12-15", "applied_shift_ids": [],
            "products": [{"barcode": "1", "name": "A", "stock": 3, "price": 100}],
            "skipped_without_barcode": 0,
            "route_stores": [
                {"customer_id": 1, "worker_id": "ana", "name": "T1"},
                {"customer_id": 2, "worker_id": "luis", "name": "T2"},
                {"customer_id": 3, "worker_id": "ana", "name": "T3"}
            ]
        })
    }

    fn workers() -> Vec<Worker> {
        vec![
            Worker { id: "ana".into(), name: "Ana Pérez".into() },
            Worker { id: "luis".into(), name: "Luis".into() },
        ]
    }

    #[test]
    fn slug_quita_tildes() {
        assert_eq!(file_slug("Ñoño Pérez, N.º 2"), "Nono-Perez-N-2");
        assert_eq!(file_slug("***"), "");
    }

    #[test]
    fn por_vendedor_solo_lleva_sus_tiendas() {
        let outs = build_outputs(&snapshot(), &workers(), &Business::default(), now());
        let ana = outs.iter().find(|o| o.target == "vendor:ana").unwrap();
        let text = String::from_utf8(ana.bytes.clone()).unwrap();
        assert!(text.contains("T1") && text.contains("T3") && !text.contains("T2") && !text.contains("luis"));
        assert_eq!(ana.relative_path, "inventario/por_vendedor/ana/Inventario_2026-12-15_06-05.json");
        let general = outs.iter().find(|o| o.target == "general").unwrap();
        assert!(String::from_utf8(general.bytes.clone()).unwrap().contains("T2"));
        assert_eq!(general.relative_path, "inventario/Inventario_2026-12-15_06-05.json");
    }

    #[test]
    fn el_hash_ignora_la_fecha_de_generacion() {
        let mut other = snapshot();
        other["generated_on"] = json!("2026-12-16");
        assert_eq!(content_hash(&snapshot()), content_hash(&other));
        other["products"][0]["stock"] = json!(4);
        assert_ne!(content_hash(&snapshot()), content_hash(&other));
    }

    #[test]
    fn id_de_vendedor_se_sanea_como_el_celular() {
        let w = Worker { id: "juan perez/1".into(), name: "Juan".into() };
        let out = setup_output(&w, &Business::default(), now()).unwrap();
        assert_eq!(out.dir, "configuracion/juan_perez_1");
        assert!(setup_output(&Worker { id: "".into(), name: "x".into() }, &Business::default(), now()).is_none());
        let dots = setup_output(&Worker { id: "..".into(), name: "x".into() }, &Business::default(), now()).unwrap();
        assert_eq!(dots.dir, "configuracion/_");
    }

    #[test]
    fn la_configuracion_no_lleva_claves() {
        let b = Business { name: "Tienda".into(), email: Some(" a@b.com ".into()), phone: Some("  ".into()) };
        let out = setup_output(&workers()[0], &b, now()).unwrap();
        let v: Value = serde_json::from_slice(&out.bytes).unwrap();
        assert_eq!(v["admin_email"], "a@b.com");
        assert!(v.get("business_phone").is_none());
        assert_eq!(v["format"], "cashflow-worker-setup");
        assert!(out.relative_path.ends_with("Configuracion_2026-12-15_Ana-Perez.json"));
    }

    #[test]
    fn publica_una_vez_y_no_repite_sin_cambios() {
        let (url, _files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        let outs = build_outputs(&snapshot(), &workers(), &Business::default(), now());
        let first = publish_outputs(&t, &outs, &HashMap::new());
        assert_eq!(first.published.len(), outs.len());
        assert!(first.errors.is_empty(), "{:?}", first.errors);
        let known: HashMap<_, _> = outs.iter().map(|o| (o.target.clone(), (o.hash.clone(), o.relative_path.clone()))).collect();
        let later = build_outputs(&snapshot(), &workers(), &Business::default(), now() + chrono::Duration::minutes(10));
        let second = publish_outputs(&t, &later, &known);
        assert!(second.published.is_empty());
        assert_eq!(second.unchanged, later.len());
        // Si alguien borra el archivo publicado, se vuelve a escribir.
        t.move_verified(&outs[0].relative_path, "x/borrado.json").unwrap();
        let third = publish_outputs(&t, &later, &known);
        assert_eq!(third.published.len(), 1);
    }

    #[test]
    fn publica_y_archiva_igual_por_el_script_remoto() {
        let (url, files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        for day in 1..=9 {
            t.write(&format!("inventario/Inventario_2026-12-0{day}_06-00.json"), b"{}").unwrap();
        }
        let outs = build_outputs(&snapshot(), &workers(), &Business::default(), now());
        let first = publish_outputs(&t, &outs, &HashMap::new());
        assert!(first.errors.is_empty(), "{:?}", first.errors);
        assert_eq!(first.published.len(), outs.len());
        assert!(first.archived >= 3, "{first:?}");
        assert!(files.lock().unwrap().contains_key(&outs[0].relative_path));
        let known: HashMap<_, _> = outs.iter().map(|o| (o.target.clone(), (o.hash.clone(), o.relative_path.clone()))).collect();
        let second = publish_outputs(&t, &outs, &known);
        assert!(second.published.is_empty() && second.errors.is_empty());
    }

    #[test]
    fn sin_internet_la_publicacion_deja_el_error_y_no_se_cae() {
        // Puerto cerrado: simula no tener conexión.
        let t = RemoteScriptTransport::new("http://127.0.0.1:1/exec", "una-clave-privada").unwrap();
        let outs = build_outputs(&snapshot(), &workers(), &Business::default(), now());
        let report = publish_outputs(&t, &outs, &HashMap::new());
        assert!(report.published.is_empty());
        assert_eq!(report.errors.len(), outs.len());
        assert!(report.errors.iter().all(|e| !e.contains("una-clave-privada")));
    }

    #[test]
    fn conserva_siete_y_archiva_el_resto() {
        let (url, _files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        for day in 1..=9 {
            t.write(&format!("inventario/Inventario_2026-12-0{day}_06-00.json"), b"{}").unwrap();
        }
        t.write("inventario/por_vendedor/ana/Inventario_2026-12-01_06-00.json", b"{}").unwrap();
        let mut snap = snapshot();
        snap["products"][0]["stock"] = json!(99);
        let outs: Vec<_> = build_outputs(&snap, &workers(), &Business::default(), now())
            .into_iter().filter(|o| o.target == "general").collect();
        let report = publish_outputs(&t, &outs, &HashMap::new());
        assert_eq!(report.archived, 3, "{:?}", report.errors);
        let kept = t.list("inventario").unwrap().into_iter()
            .filter(|e| e.relative_path.matches('/').count() == 1).count();
        assert_eq!(kept, KEEP_LAST);
        assert_eq!(t.list("inventario/archivo").unwrap().len(), 3);
        // No toca la carpeta de otro vendedor.
        assert!(t.read("inventario/por_vendedor/ana/Inventario_2026-12-01_06-00.json").is_ok());
    }

    #[test]
    fn una_publicacion_con_errores_no_cuenta_como_hecha() {
        assert!(published_ok(&Ok(PublishReport::default())));
        let partial = PublishReport { errors: vec!["x".into()], ..Default::default() };
        assert!(!published_ok(&Ok(partial)));
        assert!(!published_ok(&Err(AppError::internal("x"))));
    }

    #[test]
    fn avisa_si_dos_ids_dan_la_misma_carpeta() {
        let w = |id: &str| Worker { id: id.into(), name: "x".into() };
        assert_eq!(folder_collisions(&[w("a b"), w("a_b"), w("c")]).len(), 1);
        assert!(folder_collisions(&workers()).is_empty());
    }

    #[test]
    fn la_hora_diaria_corre_una_vez_al_dia() {
        let today = now().date();
        assert!(!daily_due(now(), "06:30", None));
        assert!(daily_due(now(), "06:05", None));
        assert!(daily_due(now(), "06:00", Some(today.pred_opt().unwrap())));
        assert!(!daily_due(now(), "06:00", Some(today)));
        assert!(!daily_due(now(), "basura", None));
    }

    #[test]
    fn decide_que_publicacion_toca() {
        assert_eq!(publish_reason(true, true, false), Some("hora diaria"));
        assert_eq!(publish_reason(true, true, true), Some("hora diaria"));
        assert_eq!(publish_reason(true, false, true), Some("cambios pendientes"));
        // La publicación diaria apagada no impide publicar lo pendiente.
        assert_eq!(publish_reason(false, true, true), Some("cambios pendientes"));
        assert_eq!(publish_reason(true, false, false), None);
        assert_eq!(publish_reason(false, true, false), None);
    }
}
