//! Copia de seguridad automática ANTES de aplicar migraciones pendientes.
//!
//! Las migraciones solo avanzan y corren al arrancar. Si una falla (o hace algo
//! destructivo) en la tienda, no hay vuelta atrás. Aquí se vuelca la base antes
//! de tocarla. El archivo queda en la carpeta de backups con el nombre
//! `cashflow_premigracion_v<última>_<fecha>.dump[.enc]`.
//!
//! No usa `backup_history`: esa tabla aún puede no admitir este tipo de backup
//! porque las migraciones pendientes todavía no se aplicaron.
//!
//! Si el backup falla, las migraciones NO se aplican (igual que el backup previo
//! a una importación). Para saltarlo en una emergencia:
//! `CASHFLOW_SKIP_PREMIGRATION_BACKUP=1`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::Local;
use sqlx::{migrate::Migrator, PgPool};

use crate::modules::backup::{
    crypto, pg_tools,
    secrets::{self, Secret},
    temp,
};

const DUMP_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const DUMP_CAP: Duration = Duration::from_secs(4 * 60 * 60);
const VERIFY_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const FILE_PREFIX: &str = "cashflow_premigracion_";
const KEEP: usize = 5;
const SKIP_ENV: &str = "CASHFLOW_SKIP_PREMIGRATION_BACKUP";

/// Versiones del migrador que aún no figuran como aplicadas, en orden.
pub(crate) fn pending_versions(applied: &HashSet<i64>, all: &[i64]) -> Vec<i64> {
    let mut pending: Vec<i64> = all
        .iter()
        .copied()
        .filter(|v| !applied.contains(v))
        .collect();
    pending.sort_unstable();
    pending
}

/// De una lista de nombres de archivo, los que sobran (los más antiguos) para
/// conservar solo `keep` backups. Los nombres llevan la fecha, así que el orden
/// alfabético es el cronológico.
pub(crate) fn files_to_remove(names: &[String], keep: usize) -> Vec<String> {
    let mut finals: Vec<&String> = names
        .iter()
        .filter(|n| n.starts_with(FILE_PREFIX) && !n.ends_with(".tmp"))
        .collect();
    finals.sort();
    let excess = finals.len().saturating_sub(keep);
    finals.into_iter().take(excess).cloned().collect()
}

/// Hace el backup si hay migraciones pendientes sobre una base ya existente.
/// Devuelve la ruta del archivo, o `None` si no hacía falta.
pub async fn backup_if_pending(
    pool: &PgPool,
    migrator: &Migrator,
) -> Result<Option<PathBuf>, String> {
    let has_table: bool = sqlx::query_scalar("SELECT to_regclass('_sqlx_migrations') IS NOT NULL")
        .fetch_one(pool)
        .await
        .map_err(|e| format!("No se pudo consultar el estado de las migraciones: {e}"))?;
    if !has_table {
        return Ok(None); // Base nueva: no hay nada que proteger.
    }

    let applied: Vec<i64> = sqlx::query_scalar("SELECT version FROM _sqlx_migrations")
        .fetch_all(pool)
        .await
        .map_err(|e| format!("No se pudo leer las migraciones aplicadas: {e}"))?;
    if applied.is_empty() {
        return Ok(None);
    }
    let applied: HashSet<i64> = applied.into_iter().collect();
    let all: Vec<i64> = migrator.iter().map(|m| m.version).collect();
    let pending = pending_versions(&applied, &all);
    if pending.is_empty() {
        return Ok(None);
    }

    if std::env::var(SKIP_ENV).is_ok_and(|v| v == "1") {
        tracing::warn!(
            pendientes = pending.len(),
            "Backup previo a migrar OMITIDO por {SKIP_ENV}=1"
        );
        return Ok(None);
    }

    let last_applied = applied.iter().copied().max().unwrap_or(0);
    tracing::info!(
        pendientes = pending.len(),
        desde = last_applied,
        "Hay migraciones pendientes; creando backup previo"
    );

    // Ajustes de backup: pueden no existir si la base es muy vieja.
    let settings: Option<(Option<String>, Option<String>, bool)> = sqlx::query_as(
        "SELECT local_dir, pg_bin_dir, encrypt_enabled FROM backup_settings WHERE id = 1",
    )
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let (local_dir, pg_bin_dir, encrypt) = settings.unwrap_or((None, None, false));

    let dir = match local_dir.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => dirs::document_dir()
            .ok_or("No se pudo ubicar la carpeta Documentos")?
            .join("CashFlow-Backups"),
    };

    // Con el cifrado activo, nunca se deja el dump en claro.
    let password = if encrypt {
        Some(
            secrets::get(Secret::EncryptionPassword)?.ok_or_else(|| {
                "El cifrado de backups está activado pero falta la contraseña.".to_string()
            })?,
        )
    } else {
        None
    };

    let version_num: i32 = sqlx::query_scalar("SELECT current_setting('server_version_num')::int")
        .fetch_one(pool)
        .await
        .map_err(|e| format!("No se pudo consultar la versión de PostgreSQL: {e}"))?;
    let major = (version_num / 10_000).max(0) as u32;
    let db_bytes: i64 = sqlx::query_scalar("SELECT pg_database_size(current_database())")
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    let tools = pg_tools::locate(pg_bin_dir.as_deref(), major).await?;
    let conn = pg_tools::ConnParams::from_env()?;

    tokio::fs::create_dir_all(&dir).await.map_err(|e| {
        format!(
            "No se pudo crear la carpeta de backups ({}): {e}",
            dir.display()
        )
    })?;

    let stamp = Local::now().format("%Y-%m-%d_%H%M%S");
    let extension = if password.is_some() { "dump.enc" } else { "dump" };
    let final_path = dir.join(format!(
        "{FILE_PREFIX}v{last_applied:03}_{stamp}.{extension}"
    ));
    let id = uuid::Uuid::new_v4().simple().to_string();
    let out_tmp = dir.join(format!("{FILE_PREFIX}{id}.dump.tmp"));
    let plain_tmp = if password.is_some() {
        temp::ensure_directory()
            .await?
            .join(format!("{FILE_PREFIX}{id}.plain.tmp"))
    } else {
        out_tmp.clone()
    };

    let result = produce(
        &tools,
        &conn,
        &plain_tmp,
        &out_tmp,
        &final_path,
        password.as_deref(),
        u64::try_from(db_bytes).unwrap_or(0),
    )
    .await;
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&plain_tmp).await;
        let _ = tokio::fs::remove_file(&out_tmp).await;
        return Err(e);
    }

    tracing::info!(file = %final_path.display(), "Backup previo a migrar creado");
    rotate(&dir).await;
    Ok(Some(final_path))
}

async fn produce(
    tools: &pg_tools::PgTools,
    conn: &pg_tools::ConnParams,
    plain_tmp: &Path,
    out_tmp: &Path,
    final_path: &Path,
    password: Option<&str>,
    db_bytes: u64,
) -> Result<(), String> {
    let dump_limit = pg_tools::scaled_timeout(DUMP_TIMEOUT, db_bytes, 5, DUMP_CAP);
    pg_tools::dump(tools, conn, plain_tmp, dump_limit).await?;
    pg_tools::verify(tools, plain_tmp, VERIFY_TIMEOUT).await?;

    if let Some(password) = password {
        crypto::encrypt_file(
            plain_tmp.to_path_buf(),
            out_tmp.to_path_buf(),
            password.to_string(),
        )
        .await?;
        crypto::verify_file(out_tmp.to_path_buf(), password.to_string()).await?;
        let _ = tokio::fs::remove_file(plain_tmp).await;
    }

    let size = tokio::fs::metadata(out_tmp)
        .await
        .map_err(|e| format!("No se pudo leer el backup generado: {e}"))?
        .len();
    if size == 0 {
        return Err("El backup generado está vacío".to_string());
    }
    tokio::fs::rename(out_tmp, final_path)
        .await
        .map_err(|e| format!("No se pudo finalizar el archivo de backup: {e}"))?;
    Ok(())
}

/// Conserva los últimos `KEEP` backups previos a migrar y borra restos `.tmp`.
async fn rotate(dir: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return;
    };
    let mut names = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        if let Some(name) = entry.file_name().to_str() {
            if name.starts_with(FILE_PREFIX) {
                names.push(name.to_string());
            }
        }
    }
    for name in names.iter().filter(|n| n.ends_with(".tmp")) {
        let _ = tokio::fs::remove_file(dir.join(name)).await;
    }
    for name in files_to_remove(&names, KEEP) {
        if let Err(e) = tokio::fs::remove_file(dir.join(&name)).await {
            tracing::warn!(file = %name, error = %e, "No se pudo borrar un backup previo a migrar antiguo");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pendientes_son_las_no_aplicadas_en_orden() {
        let applied: HashSet<i64> = [1, 2, 3].into_iter().collect();
        assert_eq!(pending_versions(&applied, &[3, 1, 5, 4, 2]), vec![4, 5]);
    }

    #[test]
    fn sin_pendientes_devuelve_vacio() {
        let applied: HashSet<i64> = [1, 2].into_iter().collect();
        assert!(pending_versions(&applied, &[1, 2]).is_empty());
    }

    #[test]
    fn rotacion_borra_los_mas_antiguos_y_respeta_tmp() {
        let names: Vec<String> = (1..=7)
            .map(|d| format!("cashflow_premigracion_v050_2026-12-0{d}_100000.dump"))
            .chain(["cashflow_premigracion_abc.dump.tmp".to_string()])
            .chain(["cashflow_2026-12-01_100000.dump".to_string()])
            .collect();
        let removed = files_to_remove(&names, 5);
        assert_eq!(removed.len(), 2);
        assert!(removed[0].contains("2026-12-01"));
        assert!(removed[1].contains("2026-12-02"));
        assert!(!removed.iter().any(|n| n.ends_with(".tmp")));
    }
}
