//! Limpieza de la carpeta sincronizada para que no crezca sin límite. Solo
//! borra historial: nunca `jornadas/` ni los inventarios vigentes.

use std::sync::OnceLock;

use chrono::Utc;
use serde::Serialize;
use serde_json::Value;
use sqlx::PgPool;

use super::local::blocking;
use super::remote_config::DynTransport;
use super::publish::{DIR_ARCHIVO, DIR_CONFIGURACION};
use super::service::{audit, transport};
use super::transport::{RemoteEntry, SyncTransport};
use super::{DIR_INVENTARIO, DIR_PROCESADAS, DIR_RECHAZADAS};
use crate::errors::app_error::AppError;
use crate::modules::audit::models::AuditOutcome;

/// Días que se conservan los inventarios y configuraciones archivados.
pub const ARCHIVE_DAYS: i64 = 30;
/// Días que se conservan las jornadas procesadas y rechazadas.
pub const HISTORY_DAYS: i64 = 90;
const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupReport {
    pub deleted: usize,
    pub freed_bytes: u64,
    /// Jornadas viejas que se conservan porque no se hallaron en la base.
    pub kept_unverified: usize,
    pub errors: Vec<String>,
}

impl CleanupReport {
    pub fn summary(&self) -> String {
        let mut text = format!(
            "{} archivo(s) borrado(s), {} KB liberados",
            self.deleted,
            self.freed_bytes.div_ceil(1024)
        );
        if self.kept_unverified > 0 {
            text.push_str(&format!(", {} conservado(s) sin verificar", self.kept_unverified));
        }
        if !self.errors.is_empty() {
            text.push_str(&format!(", {} con error", self.errors.len()));
        }
        text
    }
}

/// ¿Este archivo ya cumplió su plazo? Fuera de las carpetas de historial, nunca.
fn expired(entry: &RemoteEntry, now_ms: i64) -> bool {
    let parts: Vec<&str> = entry.relative_path.split('/').collect();
    let name = parts.last().copied().unwrap_or_default();
    let json = name.ends_with(".json");
    let days = match parts.as_slice() {
        [DIR_INVENTARIO, DIR_ARCHIVO, .., _] if json => ARCHIVE_DAYS,
        [DIR_CONFIGURACION, _, DIR_ARCHIVO, _] if json => ARCHIVE_DAYS,
        [DIR_PROCESADAS, .., _] if json => HISTORY_DAYS,
        [DIR_RECHAZADAS, .., _] if json || name.ends_with(".motivo.txt") => HISTORY_DAYS,
        _ => return false,
    };
    // Sin fecha conocida no se borra.
    entry.modified_ms > 0 && now_ms - entry.modified_ms > days * DAY_MS
}

/// `export_id` de una jornada, venga firmada o no.
fn export_id(bytes: &[u8]) -> Option<String> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let inner: Option<Value> = value
        .get("payload")
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str(text).ok());
    inner.as_ref().unwrap_or(&value).get("export_id")?.as_str().map(str::to_string)
}

fn candidates(transport: &dyn SyncTransport, now_ms: i64) -> Result<Vec<RemoteEntry>, AppError> {
    let mut found = Vec::new();
    for dir in [DIR_INVENTARIO, DIR_CONFIGURACION, DIR_PROCESADAS, DIR_RECHAZADAS] {
        found.extend(transport.list(dir)?.into_iter().filter(|e| expired(e, now_ms)));
    }
    Ok(found)
}

/// La jornada solo se borra si su contenido ya está guardado en la base.
async fn stored(pool: &PgPool, transport: &DynTransport, path: &str) -> Result<bool, AppError> {
    let bytes = blocking({
        let transport = transport.clone();
        let path = path.to_string();
        move || transport.read(&path)
    })
    .await?;
    let Some(id) = export_id(&bytes) else {
        return Ok(false);
    };
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM workday_sales_imports
                        WHERE export_id = $1 AND payload IS NOT NULL)",
    )
    .bind(id)
    .fetch_one(pool)
    .await?)
}

async fn clean(pool: &PgPool, transport: &DynTransport, now_ms: i64) -> Result<CleanupReport, AppError> {
    let mut report = CleanupReport::default();
    let found = blocking({
        let transport = transport.clone();
        move || candidates(&*transport, now_ms)
    })
    .await?;
    for entry in found {
        let path = &entry.relative_path;
        if path.starts_with(&format!("{DIR_PROCESADAS}/")) {
            match stored(pool, transport, path).await {
                Ok(true) => {}
                Ok(false) => {
                    report.kept_unverified += 1;
                    continue;
                }
                Err(e) => {
                    report.errors.push(format!("{path}: {e}"));
                    continue;
                }
            }
        }
        let removal = blocking({
            let transport = transport.clone();
            let path = path.clone();
            move || transport.remove(&path)
        })
        .await;
        match removal {
            Ok(()) => {
                report.deleted += 1;
                report.freed_bytes += entry.size;
            }
            Err(e) => report.errors.push(format!("{path}: {e}")),
        }
    }
    Ok(report)
}

fn lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

pub async fn run(pool: &PgPool) -> Result<CleanupReport, AppError> {
    let _guard = lock().lock().await;
    let transport = transport(pool)
        .await?
        .ok_or_else(|| AppError::validation("La sincronización con Drive no está configurada"))?;
    let report = clean(pool, &transport, Utc::now().timestamp_millis()).await?;
    sqlx::query(
        "UPDATE drive_sync_settings SET last_cleanup_at = NOW(), last_cleanup_summary = $1 WHERE id = 1",
    )
    .bind(report.summary())
    .execute(pool)
    .await?;
    if report.deleted > 0 || !report.errors.is_empty() {
        audit(
            pool,
            "drive_sync_cleanup",
            if report.errors.is_empty() { AuditOutcome::Success } else { AuditOutcome::Failure },
            None,
            format!("Limpieza de la carpeta de Drive: {}", report.summary()),
            (!report.errors.is_empty()).then(|| report.errors.join(" · ")),
        )
        .await;
    }
    Ok(report)
}

/// Una vez al día, si Drive está configurado.
pub async fn run_if_due(pool: &PgPool) {
    let due: Result<Option<bool>, _> = sqlx::query_scalar(
        "SELECT last_cleanup_at IS NULL OR last_cleanup_at < NOW() - INTERVAL '1 day'
         FROM drive_sync_settings WHERE id = 1 AND (root_dir IS NOT NULL OR remote_url IS NOT NULL)",
    )
    .fetch_optional(pool)
    .await;
    if matches!(due, Ok(Some(true))) {
        if let Err(e) = run(pool).await {
            tracing::warn!(error = %e, "No se pudo limpiar la carpeta de Drive");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::local::LocalFolderTransport;
    use super::*;
    use std::sync::Arc;

    const NOW: i64 = 200 * DAY_MS;

    fn aged(path: &str, days: i64) -> RemoteEntry {
        RemoteEntry { relative_path: path.into(), size: 1, modified_ms: NOW - days * DAY_MS, online_only: false }
    }

    #[test]
    fn solo_vence_el_historial_y_cada_uno_con_su_plazo() {
        for (path, days) in [
            ("inventario/archivo/Inventario_a.json", 31),
            ("inventario/archivo/ana/Inventario_a.json", 31),
            ("configuracion/ana/archivo/Configuracion_a.json", 31),
            ("procesadas/ana/2026-01/j.json", 91),
            ("rechazadas/ana/j.json", 91),
            ("rechazadas/ana/j.json.motivo.txt", 91),
        ] {
            assert!(expired(&aged(path, days), NOW), "{path}");
            assert!(!expired(&aged(path, days - 2), NOW), "{path}");
        }
        for path in [
            "jornadas/ana/j.json",
            "inventario/Inventario_a.json",
            "inventario/por_vendedor/ana/Inventario_a.json",
            "inventario/por_vendedor/archivo/Inventario_a.json",
            "configuracion/ana/Configuracion_a.json",
            "procesadas/ana/foto.png",
            "otra/archivo/x.json",
        ] {
            assert!(!expired(&aged(path, 199), NOW), "{path}");
        }
        let undated = RemoteEntry { modified_ms: 0, ..aged("rechazadas/a/j.json", 0) };
        assert!(!expired(&undated, NOW));
    }

    #[test]
    fn lee_el_export_id_firmado_o_no() {
        assert_eq!(export_id(br#"{"export_id":"e1"}"#).as_deref(), Some("e1"));
        assert_eq!(export_id(br#"{"payload":"{\"export_id\":\"e2\"}"}"#).as_deref(), Some("e2"));
        assert_eq!(export_id(b"roto"), None);
    }

    #[test]
    fn halla_y_borra_lo_vencido_por_el_script_remoto_sin_base() {
        use super::super::remote::RemoteScriptTransport;
        use super::super::testing::{fake_script, KEY};
        let (url, files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        t.write("inventario/archivo/Inventario_a.json", b"{}").unwrap();
        t.write("inventario/Inventario_b.json", b"{}").unwrap();
        let later = Utc::now().timestamp_millis() + 400 * DAY_MS;
        let found = candidates(&t, later).unwrap();
        assert_eq!(found.len(), 1, "{found:?}");
        t.remove(&found[0].relative_path).unwrap();
        assert!(files.lock().unwrap().contains_key("inventario/Inventario_b.json"));
        assert_eq!(files.lock().unwrap().len(), 1);
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn limpia_tambien_por_el_script_remoto(pool: PgPool) {
        use super::super::remote::RemoteScriptTransport;
        use super::super::testing::{fake_script, KEY};
        let (url, files) = fake_script();
        let t: DynTransport = Arc::new(RemoteScriptTransport::new(url, KEY).unwrap());
        t.write("inventario/archivo/Inventario_a.json", b"{}").unwrap();
        t.write("inventario/Inventario_b.json", b"{}").unwrap();
        t.write("procesadas/ana/2026-01/j.json", br#"{"export_id":"no-existe"}"#).unwrap();
        let later = Utc::now().timestamp_millis() + 400 * DAY_MS;
        let report = clean(&pool, &t, later).await.unwrap();
        assert_eq!((report.deleted, report.kept_unverified), (1, 1), "{:?}", report.errors);
        let left = files.lock().unwrap();
        assert!(!left.contains_key("inventario/archivo/Inventario_a.json"));
        assert!(left.contains_key("inventario/Inventario_b.json"));
        assert!(left.contains_key("procesadas/ana/2026-01/j.json"));
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn borra_lo_vencido_pero_no_una_jornada_que_no_esta_en_la_base(pool: PgPool) {
        let root = std::env::temp_dir().join(format!("cashflow-clean-{}", uuid::Uuid::new_v4()));
        let t: DynTransport = Arc::new(LocalFolderTransport::new(&root));
        t.write("inventario/archivo/Inventario_a.json", b"{}").unwrap();
        t.write("inventario/Inventario_b.json", b"{}").unwrap();
        t.write("procesadas/ana/2026-01/j.json", br#"{"export_id":"no-existe"}"#).unwrap();
        let later = Utc::now().timestamp_millis() + 100 * DAY_MS;
        let report = clean(&pool, &t, later).await.unwrap();
        assert_eq!((report.deleted, report.kept_unverified), (1, 1), "{:?}", report.errors);
        assert!(t.read("inventario/archivo/Inventario_a.json").is_err());
        assert!(t.read("inventario/Inventario_b.json").is_ok());
        assert!(t.read("procesadas/ana/2026-01/j.json").is_ok());
        let _ = std::fs::remove_dir_all(root);
    }
}
