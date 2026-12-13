//! "Exportar diagnóstico": un .zip con lo necesario para dar soporte a
//! distancia. Incluye los logs (ya redactados al escribirse) y un resumen
//! técnico. No incluye contraseñas, datos de clientes ni de ventas.

use super::{service, state::ConnectionState};
use crate::{db::DbPool, logging, modules::backup::pg_tools::ConnParams};
use std::{
    fmt::Write as _,
    io::Write as _,
    path::{Path, PathBuf},
    time::Instant,
};
use tauri::{AppHandle, Manager};

/// Por archivo de log: si es más grande, se incluye solo el final.
const MAX_LOG_BYTES: usize = 8 * 1024 * 1024;

pub async fn export(app: &AppHandle, destination: &Path) -> Result<String, String> {
    if !destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err("El diagnóstico se guarda como archivo .zip.".into());
    }
    let summary = summary(app).await;
    let destination = destination.to_path_buf();
    let path = destination.clone();
    tauri::async_runtime::spawn_blocking(move || write_zip(&path, &summary))
        .await
        .map_err(|e| format!("No se pudo generar el diagnóstico: {e}"))??;
    tracing::info!(archivo = %destination.display(), "Diagnóstico exportado");
    Ok(destination.display().to_string())
}

async fn summary(app: &AppHandle) -> String {
    let mut out = String::new();
    let (ready, source, problem) = ConnectionState::global().snapshot();
    let _ = writeln!(out, "CashFlow POS — diagnóstico");
    let _ = writeln!(
        out,
        "Generado: {}",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S %:z")
    );
    let _ = writeln!(
        out,
        "Versión: {} ({})",
        env!("CARGO_PKG_VERSION"),
        if cfg!(debug_assertions) {
            "debug"
        } else {
            "release"
        }
    );
    let _ = writeln!(
        out,
        "Sistema: {} {}",
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "[Base de datos]");
    let _ = writeln!(
        out,
        "Estado: {}",
        if ready { "lista" } else { "no disponible" }
    );
    let _ = writeln!(out, "Origen de la configuración: {source:?}");
    let _ = writeln!(
        out,
        "Base incluida: {}",
        match (
            super::embedded::is_available(),
            super::embedded::data_dir().ok()
        ) {
            (false, _) => "no viene en esta instalación".to_string(),
            (true, Some(dir)) if dir.join("PG_VERSION").is_file() => {
                format!("creada en {}", dir.display())
            }
            (true, _) => "disponible, sin crear".to_string(),
        }
    );
    if let Some(problem) = problem {
        let _ = writeln!(out, "Problema: {problem}");
    }
    match ConnParams::from_env() {
        Ok(conn) => {
            let _ = writeln!(
                out,
                "Conexión: {}:{} base {} usuario {} (contraseña {})",
                conn.host,
                conn.port,
                conn.database,
                conn.user,
                if conn.password.is_some() {
                    "configurada, no incluida"
                } else {
                    "sin contraseña"
                }
            );
        }
        Err(error) => {
            let _ = writeln!(out, "Conexión: {error}");
        }
    }
    let _ = writeln!(
        out,
        "Esquema que trae la app: {}",
        service::app_schema_version()
    );

    if let Some(pool) = app.try_state::<DbPool>() {
        let pool: &DbPool = &pool;
        let started = Instant::now();
        match sqlx::query_scalar::<_, String>("SELECT version()")
            .fetch_one(pool)
            .await
        {
            Ok(version) => {
                let _ = writeln!(out, "Servidor: {version}");
                let _ = writeln!(out, "Latencia: {} ms", started.elapsed().as_millis());
            }
            Err(error) => {
                let _ = writeln!(out, "Servidor: error al consultar: {error}");
            }
        }
        let applied: Result<(Option<i64>, i64), _> = sqlx::query_as(
            "SELECT MAX(version) FILTER (WHERE success), COUNT(*) FILTER (WHERE NOT success) FROM _sqlx_migrations",
        )
        .fetch_one(pool)
        .await;
        match applied {
            Ok((latest, failed)) => {
                let _ = writeln!(
                    out,
                    "Esquema aplicado: {latest:?}; migraciones fallidas: {failed}"
                );
            }
            Err(error) => {
                let _ = writeln!(out, "Esquema aplicado: error al consultar: {error}");
            }
        }
        let _ = writeln!(
            out,
            "Pool: {} conexiones ({} libres, máximo {})",
            pool.size(),
            pool.num_idle(),
            pool.options().get_max_connections()
        );
    }

    let _ = writeln!(out);
    let _ = writeln!(out, "[Logs]");
    match logging::log_directory() {
        Some(dir) => {
            let _ = writeln!(out, "Carpeta: {}", dir.display());
        }
        None => {
            let _ = writeln!(out, "Carpeta: no disponible");
        }
    }
    out
}

fn log_files() -> Vec<PathBuf> {
    let Some(dir) = logging::log_directory() else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file()
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("cashflow") && name.ends_with(".log"))
        })
        .collect();
    files.sort();
    files
}

fn write_zip(destination: &Path, summary: &str) -> Result<(), String> {
    let fail = |e: &dyn std::fmt::Display| format!("No se pudo escribir el diagnóstico: {e}");
    let file = std::fs::File::create(destination).map_err(|e| fail(&e))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    zip.start_file("resumen.txt", options)
        .map_err(|e| fail(&e))?;
    zip.write_all(summary.as_bytes()).map_err(|e| fail(&e))?;

    for path in log_files() {
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let tail = &bytes[bytes.len().saturating_sub(MAX_LOG_BYTES)..];
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("log");
        zip.start_file(format!("logs/{name}"), options)
            .map_err(|e| fail(&e))?;
        zip.write_all(tail).map_err(|e| fail(&e))?;
    }
    zip.finish().map_err(|e| fail(&e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn zip_contains_the_summary() {
        let path = std::env::temp_dir().join(format!("diag-{}.zip", uuid::Uuid::new_v4()));
        write_zip(&path, "resumen de prueba").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        let mut text = String::new();
        archive
            .by_name("resumen.txt")
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        assert_eq!(text, "resumen de prueba");
        std::fs::remove_file(path).ok();
    }
}
