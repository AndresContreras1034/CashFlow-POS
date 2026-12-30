//! Escaneo, entrega y confirmación de archivos de la carpeta sincronizada.

use crate::modules::drive_sync::{
    phones::{read_phones, remove_worker_files, PhoneLink},
    scanner::vendor_folder,
};
use std::path::PathBuf;
use std::sync::OnceLock;

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;

use super::remote_config::{self, DynTransport};
use super::scanner::{classify, parse_candidate, Verdict};
use super::transport::{blocking, sha256_hex, SyncTransport};
use super::{
    DIR_JORNADAS, DIR_PROCESADAS, DIR_RECHAZADAS, MAX_FILE_BYTES,
};
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};

/// Evento Tauri que avisa de archivos nuevos (payload: cantidad pendiente).
pub const EVENT_NEW: &str = "drive-sync:new";

fn scan_lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveStatus {
    /// Dirección del script de Drive (conexión directa); no es secreta.
    pub remote_url: Option<String>,
    /// ¿Hay clave guardada en Windows? Nunca se devuelve la clave.
    pub remote_key_saved: bool,
    pub last_check_at: Option<DateTime<Utc>>,
    pub last_error: Option<String>,
    pub ready: i64,
    pub errors: i64,
    pub processed: i64,
    pub rejected: i64,
    /// H-03: mensajes del relé que este PC no pudo abrir; no se confirmaron y se reintentan.
    pub unreadable: i64,
    pub publish_daily: bool,
    pub publish_time: String,
    pub last_publish_at: Option<DateTime<Utc>>,
    pub last_publish_summary: Option<String>,
    pub last_publish_error: Option<String>,
    pub last_cleanup_at: Option<DateTime<Utc>>,
    pub last_cleanup_summary: Option<String>,
    /// `drive` (predeterminado), `relay` o `both`.
    pub transport_mode: String,
    /// El relé está en uso (modo con relé y PC registrado).
    pub relay_active: bool,
    /// Contrato 1.3 (aditivo, opcional): fracción 0..1 usada del almacenamiento del relé. `None` con un
    /// relé 1.2 o si el relé no conoce `storage_bytes`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_storage_used_ratio: Option<f64>,
    /// Contrato 1.3 (aditivo, opcional): `counts.open_by_kind` del relé.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_open_by_kind: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFile {
    pub file_name: String,
    pub relative_path: String,
    pub sha256: String,
    /// Texto del archivo; el frontend lo interpreta como JSON.
    pub raw: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveAck {
    pub relative_path: String,
    pub sha256: String,
    /// `processed`, `rejected` o `error`.
    pub outcome: String,
    pub reason: Option<String>,
    pub export_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AckResult {
    pub relative_path: String,
    pub ok: bool,
    pub error: Option<String>,
}

fn inbox_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("CashFlow").join("drive-inbox")
}

pub async fn status(pool: &PgPool) -> Result<DriveStatus, AppError> {
    type Row = (
        Option<DateTime<Utc>>, Option<String>,
        bool, String, Option<DateTime<Utc>>, Option<String>, Option<String>,
    );
    let (last_check_at, last_error, publish_daily, publish_time, last_publish_at, last_publish_summary, last_publish_error): Row =
        sqlx::query_as(
            "SELECT last_check_at, last_error, publish_daily, publish_time,
                    last_publish_at, last_publish_summary, last_publish_error
             FROM drive_sync_settings WHERE id = 1",
        )
        .fetch_one(pool)
        .await?;
    let counts: Vec<(String, i64)> =
        sqlx::query_as("SELECT state, COUNT(*) FROM drive_sync_files GROUP BY state")
            .fetch_all(pool)
            .await?;
    let count = |s: &str| counts.iter().find(|(k, _)| k == s).map_or(0, |(_, n)| *n);
    let (last_cleanup_at, last_cleanup_summary): (Option<DateTime<Utc>>, Option<String>) =
        sqlx::query_as("SELECT last_cleanup_at, last_cleanup_summary FROM drive_sync_settings WHERE id = 1")
            .fetch_one(pool)
            .await?;
    let remote_url = remote_config::stored_url(pool).await?;
    let relay = super::relay::config::settings(pool).await?;
    Ok(DriveStatus {
        transport_mode: relay.transport_mode.clone(),
        relay_active: relay.mode().uses_relay() && relay.enrolled(),
        relay_storage_used_ratio: if relay.mode().uses_relay() && relay.enrolled() { super::relay::config::storage_ratio_now() } else { None },
        relay_open_by_kind: if relay.mode().uses_relay() && relay.enrolled() { super::relay::config::open_by_kind_now() } else { None },
        remote_key_saved: remote_url.is_some() && remote_config::has_stored_key(),
        remote_url,
        last_cleanup_at,
        last_cleanup_summary,
        last_check_at,
        last_error,
        ready: count("ready"),
        errors: count("error"),
        processed: count("processed"),
        rejected: count("rejected"),
        unreadable: count("unreadable"),
        publish_daily,
        publish_time,
        last_publish_at,
        last_publish_summary,
        last_publish_error,
    })
}

pub(super) async fn audit(
    pool: &PgPool,
    action: &str,
    outcome: AuditOutcome,
    entity_id: Option<String>,
    summary: String,
    error_message: Option<String>,
) {
    let event = NewAuditEvent {
        correlation_id: None,
        category: AuditCategory::Business,
        module: AuditModule::Import,
        action: action.to_string(),
        outcome,
        actor: crate::modules::auth::session::current_actor(),
        entity_type: Some("drive_sync_file".to_string()),
        entity_id,
        summary,
        changes: None,
        metadata: None,
        error_message,
    };
    let result = match pool.acquire().await {
        Ok(mut conn) => audit_repository::insert_event(&mut conn, event).await.map(|_| ()),
        Err(e) => Err(e),
    };
    if let Err(e) = result {
        tracing::error!(error = %e, "No se pudo auditar la sincronización con Drive");
    }
}

/// Transporte del script remoto si está configurado; si no, nada.
pub(super) async fn transport(pool: &PgPool) -> Result<Option<DynTransport>, AppError> {
    // Con el transporte solo-relé, Drive no se toca aunque su dirección siga guardada.
    if !super::relay::config::mode(pool).await?.uses_drive() {
        return Ok(None);
    }
    remote_config::current_transport(pool).await
}

/// Por dónde llegan las jornadas según el modo (Drive, relé o ambos).
pub(super) async fn inbound_transport(pool: &PgPool) -> Result<Option<DynTransport>, AppError> {
    super::relay::sync::inbound(pool).await
}

/// (tamaño, modificado, SHA-256) por ruta: un archivo que no cambió no se vuelve a bajar
/// en cada escaneo solo para calcular su huella.
type ShaCache = std::sync::Mutex<std::collections::HashMap<String, (u64, i64, String)>>;

fn sha_cache() -> &'static ShaCache {
    static C: OnceLock<ShaCache> = OnceLock::new();
    C.get_or_init(ShaCache::default)
}

/// Estado ya conocido de un archivo con esa huella (importado, o pendiente en esa misma ruta).
async fn known_state(pool: &PgPool, sha: &str, relative_path: &str) -> Result<Option<String>, AppError> {
    let known: Option<(String,)> = sqlx::query_as(
        "SELECT state FROM drive_sync_files
         WHERE sha256 = $1 AND (state = 'processed'
             OR (relative_path = $2 AND state IN ('ready', 'error')))
         -- La fila de ESTA ruta manda sobre la de otra copia con la misma huella (Drive + relé): una copia
         -- aún pendiente no se borra porque la otra ya figure procesada.
         ORDER BY (relative_path = $2) DESC, relative_path LIMIT 1",
    )
    .bind(sha)
    .bind(relative_path)
    .fetch_optional(pool)
    .await?;
    Ok(known.map(|(state,)| state))
}

async fn scan_candidates(
    pool: &PgPool,
    transport: &DynTransport,
    candidates: Vec<super::transport::RemoteEntry>,
    warnings: &mut Vec<String>,
    cache: &ShaCache,
) -> Result<(), AppError> {
    let inbox = inbox_dir();
    let _ = tokio::fs::create_dir_all(&inbox).await;
    // Solo se recuerdan los archivos que siguen en la carpeta.
    cache.lock().unwrap().retain(|path, _| candidates.iter().any(|entry| &entry.relative_path == path));
    let mut unreadable = 0usize;
    for entry in candidates {
        let cached = cache
            .lock()
            .unwrap()
            .get(&entry.relative_path)
            .filter(|(size, modified, _)| *size == entry.size && *modified == entry.modified_ms)
            .map(|(_, _, sha)| sha.clone());
        // Sin cambios desde la última vez y ya conocido: no se baja de nuevo.
        let mut bytes = None;
        let mut sha = None;
        if let Some(cached_sha) = cached {
            match known_state(pool, &cached_sha, &entry.relative_path).await? {
                Some(state) => {
                    if state == "processed" {
                        let t = transport.clone();
                        let path = entry.relative_path.clone();
                        let _ = blocking(move || t.remove(&path)).await;
                    }
                    continue;
                }
                None => sha = Some(cached_sha),
            }
        }
        if sha.is_none() {
            let read = blocking({
                let t = transport.clone();
                let path = entry.relative_path.clone();
                move || t.read(&path)
            })
            .await;
            match read {
                Ok(b) => {
                    if b.len() as u64 > MAX_FILE_BYTES {
                        continue;
                    }
                    sha = Some(sha256_hex(&b));
                    bytes = Some(b);
                }
                Err(e) => {
                    warnings.push(format!("{}: {e}", entry.relative_path));
                    continue;
                }
            }
        }
        let mut sha = sha.unwrap_or_default();
        cache
            .lock()
            .unwrap()
            .insert(entry.relative_path.clone(), (entry.size, entry.modified_ms, sha.clone()));
        // Un rechazado que reaparece en `jornadas/` se ofrece de nuevo: ya se
        // había apartado, así que alguien lo devolvió o el celular lo reenvió.
        if let Some(state) = known_state(pool, &sha, &entry.relative_path).await? {
            // Ya se importó y está archivado: el celular lo reenvió (lo hace en cada arranque con
            // lo que no ve confirmado). Se quita para no leerlo en cada escaneo para siempre.
            if state == "processed" {
                let t = transport.clone();
                let path = entry.relative_path.clone();
                let _ = blocking(move || t.remove(&path)).await;
            }
            continue;
        }
        let bytes = match bytes {
            Some(b) => b,
            None => {
                // Huella recordada pero la fila ya no existe: se baja para dejarla en el buzón.
                let t = transport.clone();
                let path = entry.relative_path.clone();
                match blocking(move || t.read(&path)).await {
                    Ok(b) => {
                        // Lo que se lee ahora puede ser otro contenido que lo recordado (un mensaje del
                        // relé que antes no se podía abrir y ya sí): la huella se recalcula.
                        let fresh = sha256_hex(&b);
                        if fresh != sha {
                            sha = fresh;
                            cache
                                .lock()
                                .unwrap()
                                .insert(entry.relative_path.clone(), (entry.size, entry.modified_ms, sha.clone()));
                            if known_state(pool, &sha, &entry.relative_path).await?.is_some() {
                                continue;
                            }
                        }
                        b
                    }
                    Err(e) => {
                        warnings.push(format!("{}: {e}", entry.relative_path));
                        continue;
                    }
                }
            }
        };
        // H-03: un mensaje del relé que no se pudo abrir NO pasa a la importación (que lo
        // rechazaría y lo confirmaría en el relé): queda `unreadable`, con aviso, y se reintenta.
        if let Some(reason) = super::relay::transport::unreadable_reason(&entry.relative_path, &bytes) {
            note_unreadable(pool, &entry.relative_path, &sha, &reason).await?;
            unreadable += 1;
            continue;
        }
        // Si antes estuvo ilegible y ahora se abre (otra clave, reenvío), deja de ser un aviso.
        sqlx::query("DELETE FROM drive_sync_files WHERE relative_path = $1 AND state = 'unreadable'")
            .bind(&entry.relative_path)
            .execute(pool)
            .await?;
        super::relay::sync::before_import(pool, &entry.relative_path, &bytes).await;
        let _ = tokio::fs::write(inbox.join(format!("{sha}.json")), &bytes).await;
        sqlx::query(
            "INSERT INTO drive_sync_files (relative_path, sha256, state) VALUES ($1, $2, 'ready')
             ON CONFLICT (relative_path, sha256) DO UPDATE
             SET state = 'ready', error = NULL, processed_at = NULL",
        )
        .bind(&entry.relative_path)
        .bind(&sha)
        .execute(pool)
        .await?;
    }
    if unreadable > 0 {
        // También frena el cursor del relé: el mensaje sigue pendiente allí y se vuelve a listar.
        warnings.push(format!(
            "{unreadable} mensaje(s) del relé no se pudieron abrir (clave que este PC no tiene o archivo dañado): NO se confirmaron, siguen en el relé y se reintentan"
        ));
    }
    Ok(())
}

/// Deja constancia local de un mensaje del relé ilegible (se refresca en cada reintento).
async fn note_unreadable(pool: &PgPool, relative_path: &str, sha: &str, reason: &str) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO drive_sync_files (relative_path, sha256, state, error, processed_at)
         VALUES ($1, $2, 'unreadable', $3, NOW())
         ON CONFLICT (relative_path, sha256) DO UPDATE
         SET state = 'unreadable', error = $3, processed_at = NOW()
         WHERE drive_sync_files.state IN ('unreadable', 'ready', 'error')",
    )
    .bind(relative_path)
    .bind(sha)
    .bind(reason)
    .execute(pool)
    .await?;
    Ok(())
}

/// Un ciclo del escáner: detecta, deja en staging y avisa. No importa nada.
pub async fn scan_once(app: Option<&tauri::AppHandle>, pool: &PgPool) -> Result<DriveStatus, AppError> {
    let Ok(_guard) = scan_lock().try_lock() else {
        return status(pool).await;
    };
    let Some(transport) = inbound_transport(pool).await? else {
        return status(pool).await;
    };
    let mut warnings: Vec<String> = Vec::new();

    let listed = blocking({
        let t = transport.clone();
        move || t.list(DIR_JORNADAS)
    })
    .await;

    let entries = match listed {
        Ok(e) => e,
        Err(e) => {
            record_check(pool, Some(e.to_string())).await;
            super::relay::sync::after_scan(pool, false).await;
            return status(pool).await;
        }
    };

    register_phones(pool).await?;

    let mut candidates = Vec::new();
    for entry in entries {
        match classify(&entry) {
            Verdict::Candidate => candidates.push(entry),
            Verdict::TooLarge => warnings.push(format!(
                "{} supera {} KB y se ignoró",
                entry.relative_path,
                MAX_FILE_BYTES / 1024
            )),
            Verdict::Ignore => {}
        }
    }

    scan_candidates(pool, &transport, candidates, &mut warnings, sha_cache()).await?;
    // Un aviso que ya no se refresca = el mensaje desapareció del relé (retención, otro medio): se quita.
    let _ = sqlx::query("DELETE FROM drive_sync_files WHERE state = 'unreadable' AND processed_at < NOW() - INTERVAL '2 hours'")
        .execute(pool)
        .await;

    record_check(pool, (!warnings.is_empty()).then(|| warnings.join(" · "))).await;
    // Cursor del relé: solo avanza si todo lo listado quedó registrado.
    super::relay::sync::after_scan(pool, warnings.is_empty()).await;
    let current = status(pool).await?;
    if let Some(app) = app {
        use tauri::Emitter;
        let pending = current.ready + current.errors;
        if pending > 0 {
            let _ = app.emit(EVENT_NEW, pending);
        }
    }
    Ok(current)
}

/// Los celulares de la carpeta; vacío sin Drive configurado.
pub async fn phones(pool: &PgPool) -> Result<Vec<PhoneLink>, AppError> {
    let Some(transport) = transport(pool).await? else {
        return Ok(Vec::new());
    };
    blocking(move || read_phones(&*transport)).await
}

/// Un celular recién conectado aparece en Trabajadores sin esperar su primera
/// jornada, y recibe su configuración e inventario.
async fn register_phones(pool: &PgPool) -> Result<(), AppError> {
    let mut added = false;
    for phone in phones(pool).await? {
        let Some(name) = &phone.name else { continue };
        added |= crate::modules::field_team::service::register_phone(pool, &phone.worker_id, name).await?;
    }
    if added {
        crate::modules::drive_sync::publish::request_publish(pool, "celular nuevo").await;
    }
    Ok(())
}

/// Borra de la carpeta lo que identifica a un vendedor eliminado.
pub async fn forget_worker(pool: &PgPool, worker_id: &str) -> Result<usize, AppError> {
    let folder = vendor_folder(worker_id);
    sqlx::query("DELETE FROM drive_publish_targets WHERE target IN ($1, $2)")
        .bind(format!("vendor:{folder}"))
        .bind(format!("setup:{folder}"))
        .execute(pool)
        .await?;
    let Some(transport) = transport(pool).await? else {
        return Ok(0);
    };
    let id = worker_id.to_string();
    blocking(move || Ok(remove_worker_files(&*transport, &id))).await
}

async fn record_check(pool: &PgPool, error: Option<String>) {
    let _ = sqlx::query("UPDATE drive_sync_settings SET last_check_at = NOW(), last_error = $1 WHERE id = 1")
        .bind(error)
        .execute(pool)
        .await;
}

/// Archivos pendientes de revisar (nuevos o con error reintentable).
pub async fn fetch_new(pool: &PgPool) -> Result<Vec<DriveFile>, AppError> {
    let Some(transport) = inbound_transport(pool).await? else {
        return Ok(Vec::new());
    };
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT relative_path, sha256 FROM drive_sync_files
         WHERE state IN ('ready', 'error') ORDER BY first_seen_at, relative_path",
    )
    .fetch_all(pool)
    .await?;
    let inbox = inbox_dir();
    let mut files = Vec::new();
    for (relative_path, sha) in rows {
        let bytes = match tokio::fs::read(inbox.join(format!("{sha}.json"))).await {
            Ok(b) if sha256_hex(&b) == sha => b,
            _ => match blocking({
                let t = transport.clone();
                let path = relative_path.clone();
                move || t.read(&path)
            })
            .await
            {
                Ok(b) if sha256_hex(&b) == sha => b,
                _ => {
                    // El archivo ya no está (o cambió): deja de ser pendiente.
                    sqlx::query("DELETE FROM drive_sync_files WHERE relative_path = $1 AND sha256 = $2")
                        .bind(&relative_path)
                        .bind(&sha)
                        .execute(pool)
                        .await?;
                    continue;
                }
            },
        };
        let Some((_, file_name)) = parse_candidate(&relative_path) else { continue };
        files.push(DriveFile {
            file_name,
            relative_path,
            sha256: sha,
            raw: String::from_utf8_lossy(&bytes).into_owned(),
        });
    }
    Ok(files)
}

fn unique_name(transport: &dyn SyncTransport, dir: &str, file: &str, sha: &str) -> Result<String, AppError> {
    let first = format!("{dir}/{file}");
    match transport.read(&first) {
        Err(error) if super::transport::is_missing(&error) => return Ok(first),
        // Un fallo de red no dice que el nombre esté libre: sobrescribir un archivo ajeno sería peor.
        Err(error) => return Err(error),
        Ok(_) => {}
    }
    let stem = file.strip_suffix(".json").unwrap_or(file);
    Ok(format!("{dir}/{stem}_{}.json", &sha[..8.min(sha.len())]))
}

enum Moved {
    To(String),
    Unchanged,
    Unreadable(String),
}

async fn ack_one(pool: &PgPool, transport: &DynTransport, ack: &DriveAck) -> Result<(), AppError> {
    let (vendor, file) = parse_candidate(&ack.relative_path)
        .ok_or_else(|| AppError::validation("Ruta de archivo no válida"))?;
    let reason = ack.reason.clone().unwrap_or_default();
    let exports: Vec<String> = ack.export_ids.clone().unwrap_or_default();

    if ack.outcome == "error" {
        sqlx::query(
            "UPDATE drive_sync_files SET state = 'error', error = $3, export_ids = $4
             WHERE relative_path = $1 AND sha256 = $2",
        )
        .bind(&ack.relative_path)
        .bind(&ack.sha256)
        .bind(&reason)
        .bind(&exports)
        .execute(pool)
        .await?;
        return Ok(());
    }
    let (state, action) = match ack.outcome.as_str() {
        "processed" => ("processed", "drive_sync_processed"),
        "rejected" => ("rejected", "drive_sync_rejected"),
        _ => return Err(AppError::validation("Resultado de confirmación no válido")),
    };

    // Solo se mueve el archivo que el usuario revisó: si cambió, se queda.
    // Todo el trabajo con archivos va junto en un hilo aparte.
    let destination = blocking({
        let transport = transport.clone();
        let relative_path = ack.relative_path.clone();
        let expected_sha = ack.sha256.clone();
        let reason = reason.clone();
        move || -> Result<Moved, AppError> {
            // Una lectura que falla por la red no es «el archivo cambió»: es un error pasajero y la
            // fila queda para reintentar. Solo «No existe» o un contenido distinto lo dejan sin mover.
            let current_matches = match transport.read(&relative_path) {
                Ok(bytes) => sha256_hex(&bytes) == expected_sha,
                Err(error) if super::transport::is_missing(&error) => false,
                Err(error) => return Err(error),
            };
            if !current_matches {
                return Ok(Moved::Unchanged);
            }
            // H-03: lo que no se pudo abrir no se confirma en el relé aunque el front lo marque rechazado.
            if super::relay::transport::is_relay_path(&relative_path) {
              if let Ok(bytes) = transport.read(&relative_path) {
                if let Some(why) = super::relay::transport::unreadable_reason(&relative_path, &bytes) {
                    return Ok(Moved::Unreadable(why));
                }
              }
            }
            let to = if state == "processed" {
                let dir = format!("{DIR_PROCESADAS}/{vendor}/{}", Local::now().format("%Y-%m"));
                unique_name(&*transport, &dir, &file, &expected_sha)?
            } else {
                let dir = format!("{DIR_RECHAZADAS}/{vendor}");
                let to = unique_name(&*transport, &dir, &file, &expected_sha)?;
                let note = format!(
                    "Archivo: {file}\nRechazado: {}\nMotivo: {}\n",
                    Local::now().format("%Y-%m-%d %H:%M"),
                    if reason.is_empty() { "sin detalle" } else { &reason }
                );
                transport.write(&format!("{to}.motivo.txt"), note.as_bytes())?;
                to
            };
            transport.move_verified(&relative_path, &to)?;
            Ok(Moved::To(to))
        }
    })
    .await?;
    let destination = match destination {
        Moved::To(to) => Some(to),
        Moved::Unchanged => None,
        Moved::Unreadable(why) => {
            note_unreadable(pool, &ack.relative_path, &ack.sha256, &why).await?;
            tracing::warn!(path = %ack.relative_path, reason = %why, "Mensaje del relé ilegible: no se confirma");
            return Ok(());
        }
    };
    sqlx::query(
        "UPDATE drive_sync_files
         SET state = $3, processed_at = NOW(), error = $4, export_ids = $5
         WHERE relative_path = $1 AND sha256 = $2",
    )
    .bind(&ack.relative_path)
    .bind(&ack.sha256)
    .bind(state)
    .bind((state == "rejected").then_some(&reason))
    .bind(&exports)
    .execute(pool)
    .await?;
    let _ = tokio::fs::remove_file(inbox_dir().join(format!("{}.json", ack.sha256))).await;
    audit(
        pool,
        action,
        AuditOutcome::Success,
        Some(ack.relative_path.clone()),
        match (&destination, state) {
            (Some(to), "processed") => format!("Archivo de Drive procesado: {} → {to}", ack.relative_path),
            (Some(to), _) => format!("Archivo de Drive rechazado: {} → {to} ({reason})", ack.relative_path),
            (None, _) => format!("Archivo de Drive marcado como {state} sin moverlo (cambió): {}", ack.relative_path),
        },
        None,
    )
    .await;
    Ok(())
}

pub async fn ack(pool: &PgPool, acks: Vec<DriveAck>) -> Result<Vec<AckResult>, AppError> {
    let Some(transport) = inbound_transport(pool).await? else {
        return Err(AppError::validation("La sincronización no está configurada"));
    };
    let mut results = Vec::new();
    // Un archivo con error también pudo importar parte de sus ventas.
    let mut may_have_imported = false;
    for item in acks {
        may_have_imported |= item.outcome != "rejected";
        let outcome = ack_one(pool, &transport, &item).await;
        if let Err(e) = &outcome {
            let _ = sqlx::query(
                "UPDATE drive_sync_files SET state = 'error', error = $3
                 WHERE relative_path = $1 AND sha256 = $2 AND state IN ('ready', 'error')",
            )
            .bind(&item.relative_path)
            .bind(&item.sha256)
            .bind(e.to_string())
            .execute(pool)
            .await;
        }
        results.push(AckResult {
            relative_path: item.relative_path,
            ok: outcome.is_ok(),
            error: outcome.err().map(|e| e.to_string()),
        });
    }
    if may_have_imported && super::publish::background_publish_enabled() {
        // Las existencias cambiaron: se publica solo si el contenido es otro.
        let pool = pool.clone();
        tauri::async_runtime::spawn(async move { super::publish::publish_after_import(&pool).await });
    }
    Ok(results)
}

const STARTUP_DELAY: std::time::Duration = std::time::Duration::from_secs(30);
const INTERVAL: std::time::Duration = std::time::Duration::from_secs(60);

/// Tarea de fondo: arranque +30 s y luego cada 30 s.
pub fn spawn(app: tauri::AppHandle, pool: PgPool) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STARTUP_DELAY).await;
        loop {
            if let Err(e) = scan_once(Some(&app), &pool).await {
                tracing::warn!(error = %e, "Sincronización con Drive: error en el escaneo");
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::remote::RemoteScriptTransport;
    use super::super::testing::{fake_script, KEY};
    use super::super::transport::RemoteEntry;
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    /// Cuenta las lecturas que se hacen al script.
    struct Counting {
        inner: RemoteScriptTransport,
        reads: AtomicUsize,
    }
    impl SyncTransport for Counting {
        fn list(&self, p: &str) -> Result<Vec<RemoteEntry>, AppError> {
            self.inner.list(p)
        }
        fn read(&self, p: &str) -> Result<Vec<u8>, AppError> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            self.inner.read(p)
        }
        fn write(&self, p: &str, b: &[u8]) -> Result<(), AppError> {
            self.inner.write(p, b)
        }
        fn move_verified(&self, f: &str, t: &str) -> Result<(), AppError> {
            self.inner.move_verified(f, t)
        }
        fn remove(&self, p: &str) -> Result<(), AppError> {
            self.inner.remove(p)
        }
    }

    fn counting() -> (Arc<Counting>, Arc<Mutex<BTreeMap<String, String>>>) {
        let (url, files) = fake_script();
        let inner = RemoteScriptTransport::new(url, KEY).unwrap();
        (Arc::new(Counting { inner, reads: AtomicUsize::new(0) }), files)
    }

    async fn candidates(t: &Arc<Counting>) -> Vec<RemoteEntry> {
        let t = t.clone();
        blocking(move || t.list(DIR_JORNADAS)).await.unwrap()
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn un_archivo_sin_cambios_no_se_baja_en_cada_escaneo(pool: PgPool) {
        let (t, files) = counting();
        files.lock().unwrap().insert("jornadas/seg-a/J1.json".into(), "{\"a\":1}".into());
        let dynamic: DynTransport = t.clone();
        let cache = ShaCache::default();
        let mut warnings = Vec::new();

        scan_candidates(&pool, &dynamic, candidates(&t).await, &mut warnings, &cache).await.unwrap();
        assert_eq!(t.reads.load(Ordering::SeqCst), 1);
        let ready: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM drive_sync_files WHERE state = 'ready'")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(ready, 1);

        // Mismo tamaño y fecha: no se vuelve a leer.
        scan_candidates(&pool, &dynamic, candidates(&t).await, &mut warnings, &cache).await.unwrap();
        scan_candidates(&pool, &dynamic, candidates(&t).await, &mut warnings, &cache).await.unwrap();
        assert_eq!(t.reads.load(Ordering::SeqCst), 1, "no debía releer lo que no cambió");

        // Si cambia (otro tamaño) sí se lee, y queda una fila nueva con otra huella.
        files.lock().unwrap().insert("jornadas/seg-a/J1.json".into(), "{\"a\":12345}".into());
        scan_candidates(&pool, &dynamic, candidates(&t).await, &mut warnings, &cache).await.unwrap();
        assert_eq!(t.reads.load(Ordering::SeqCst), 2);
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(DISTINCT sha256) FROM drive_sync_files")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(rows, 2);
        assert!(warnings.is_empty(), "{warnings:?}");
    }

    #[test]
    fn el_nombre_unico_distingue_no_existe_de_un_fallo_de_red() {
        let (url, files) = fake_script();
        let t = RemoteScriptTransport::new(url.clone(), KEY).unwrap();
        // Libre: se usa el nombre tal cual.
        assert_eq!(unique_name(&t, "procesadas/v/2026-12", "J.json", "abcdef0123").unwrap(), "procesadas/v/2026-12/J.json");
        // Ocupado: se le agrega la huella.
        files.lock().unwrap().insert("procesadas/v/2026-12/J.json".into(), "{}".into());
        assert_eq!(
            unique_name(&t, "procesadas/v/2026-12", "J.json", "abcdef0123").unwrap(),
            "procesadas/v/2026-12/J_abcdef01.json"
        );
        // Sin conexión (o con clave mala): falla en vez de suponer que el nombre está libre.
        let bad = RemoteScriptTransport::new(url, "clave-mala").unwrap();
        assert!(unique_name(&bad, "procesadas/v/2026-12", "J.json", "abcdef0123").is_err());
        let dead = RemoteScriptTransport::new("http://127.0.0.1:1/exec", KEY).unwrap();
        assert!(unique_name(&dead, "procesadas/v/2026-12", "J.json", "abcdef0123").is_err());
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn la_fila_pendiente_de_una_ruta_manda_sobre_la_copia_ya_procesada(pool: PgPool) {
        for (path, state) in [("jornadas/a/relay.json", "processed"), ("jornadas/a/drive.json", "error")] {
            sqlx::query("INSERT INTO drive_sync_files (relative_path, sha256, state) VALUES ($1, 'h', $2)")
                .bind(path)
                .bind(state)
                .execute(&pool)
                .await
                .unwrap();
        }
        assert_eq!(known_state(&pool, "h", "jornadas/a/drive.json").await.unwrap().as_deref(), Some("error"));
        assert_eq!(known_state(&pool, "h", "jornadas/a/otra.json").await.unwrap().as_deref(), Some("processed"));
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn una_lectura_fallida_al_confirmar_no_marca_la_fila(pool: PgPool) {
        let (url, files) = fake_script();
        files.lock().unwrap().insert("jornadas/seg-b/J.json".into(), "{}".into());
        sqlx::query("INSERT INTO drive_sync_files (relative_path, sha256, state) VALUES ('jornadas/seg-b/J.json', $1, 'ready')")
            .bind(sha256_hex(b"{}"))
            .execute(&pool)
            .await
            .unwrap();
        let ack = DriveAck {
            relative_path: "jornadas/seg-b/J.json".into(),
            sha256: sha256_hex(b"{}"),
            outcome: "rejected".into(),
            reason: Some("x".into()),
            export_ids: None,
        };
        // Clave mala = la lectura falla (no es «No existe»): error pasajero, la fila sigue lista.
        let bad: DynTransport = Arc::new(RemoteScriptTransport::new(url, "clave-mala").unwrap());
        assert!(ack_one(&pool, &bad, &ack).await.is_err());
        let state: String = sqlx::query_scalar("SELECT state FROM drive_sync_files")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(state, "ready");
        assert!(files.lock().unwrap().contains_key("jornadas/seg-b/J.json"));
    }
}
