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

/// Archivos que el escáner lee juntos en una sola llamada.
const SCAN_READ_GROUP: usize = 25;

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
    pub publish_daily: bool,
    pub publish_time: String,
    pub last_publish_at: Option<DateTime<Utc>>,
    pub last_publish_summary: Option<String>,
    pub last_publish_error: Option<String>,
    pub last_cleanup_at: Option<DateTime<Utc>>,
    pub last_cleanup_summary: Option<String>,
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
    Ok(DriveStatus {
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
    remote_config::current_transport(pool).await
}

/// Un ciclo del escáner: detecta, deja en staging y avisa. No importa nada.
pub async fn scan_once(app: Option<&tauri::AppHandle>, pool: &PgPool) -> Result<DriveStatus, AppError> {
    let Ok(_guard) = scan_lock().try_lock() else {
        return status(pool).await;
    };
    let Some(transport) = transport(pool).await? else {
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

    let inbox = inbox_dir();
    let _ = tokio::fs::create_dir_all(&inbox).await;
    // Lo ya archivado que el celular reenvió: se quita al final, todo en una llamada.
    let mut resent: Vec<String> = Vec::new();
    // De a 25 archivos por llamada: son los que acepta el script y no se tiene todo en memoria.
    for group in candidates.chunks(SCAN_READ_GROUP) {
        let paths: Vec<String> = group.iter().map(|entry| entry.relative_path.clone()).collect();
        let reads = blocking({
            let t = transport.clone();
            move || Ok(t.read_many(&paths))
        })
        .await?;
        for (entry, read) in group.iter().zip(reads) {
            let bytes = match read {
                Ok(b) => b,
                Err(e) => {
                    warnings.push(format!("{}: {e}", entry.relative_path));
                    continue;
                }
            };
            if bytes.len() as u64 > MAX_FILE_BYTES {
                continue;
            }
            let sha = sha256_hex(&bytes);
            // Un rechazado que reaparece en `jornadas/` se ofrece de nuevo: ya se
            // había apartado, así que alguien lo devolvió o el celular lo reenvió.
            let known: Option<(String,)> = sqlx::query_as(
                "SELECT state FROM drive_sync_files
                 WHERE sha256 = $1 AND (state = 'processed'
                     OR (relative_path = $2 AND state IN ('ready', 'error'))) LIMIT 1",
            )
            .bind(&sha)
            .bind(&entry.relative_path)
            .fetch_optional(pool)
            .await?;
            if let Some((state,)) = known {
                // Ya se importó y está archivado: el celular lo reenvió (lo hace en cada arranque con
                // lo que no ve confirmado). Se quita para no leerlo en cada escaneo para siempre.
                if state == "processed" {
                    resent.push(entry.relative_path.clone());
                }
                continue;
            }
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
    }
    if !resent.is_empty() {
        let t = transport.clone();
        let _ = blocking(move || Ok(t.remove_many(&resent))).await;
    }

    record_check(pool, (!warnings.is_empty()).then(|| warnings.join(" · "))).await;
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
    let Some(transport) = transport(pool).await? else {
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

fn unique_name(transport: &dyn SyncTransport, dir: &str, file: &str, sha: &str) -> String {
    let first = format!("{dir}/{file}");
    if transport.read(&first).is_err() {
        return first;
    }
    let stem = file.strip_suffix(".json").unwrap_or(file);
    format!("{dir}/{stem}_{}.json", &sha[..8.min(sha.len())])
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
        move || -> Result<Option<String>, AppError> {
            let current_matches = transport
                .read(&relative_path)
                .map(|b| sha256_hex(&b) == expected_sha)
                .unwrap_or(false);
            if !current_matches {
                return Ok(None);
            }
            let to = if state == "processed" {
                let dir = format!("{DIR_PROCESADAS}/{vendor}/{}", Local::now().format("%Y-%m"));
                unique_name(&*transport, &dir, &file, &expected_sha)
            } else {
                let dir = format!("{DIR_RECHAZADAS}/{vendor}");
                let to = unique_name(&*transport, &dir, &file, &expected_sha);
                let note = format!(
                    "Archivo: {file}\nRechazado: {}\nMotivo: {}\n",
                    Local::now().format("%Y-%m-%d %H:%M"),
                    if reason.is_empty() { "sin detalle" } else { &reason }
                );
                transport.write(&format!("{to}.motivo.txt"), note.as_bytes())?;
                to
            };
            transport.move_verified(&relative_path, &to)?;
            Ok(Some(to))
        }
    })
    .await?;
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
    let Some(transport) = transport(pool).await? else {
        return Err(AppError::validation("La sincronización con Drive no está configurada"));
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
    if may_have_imported {
        // Las existencias cambiaron: se publica solo si el contenido es otro.
        let pool = pool.clone();
        tauri::async_runtime::spawn(async move { super::publish::publish_after_import(&pool).await });
    }
    Ok(results)
}

const STARTUP_DELAY: std::time::Duration = std::time::Duration::from_secs(30);
const INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);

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
