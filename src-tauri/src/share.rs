//! Compartir un archivo del celular con el menú de Android (Gmail, Drive, WhatsApp).

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Carpeta dentro de la caché; `file_paths.xml` la deja leer a la app elegida.
const SHARE_DIR: &str = "shared";

/// Escribe la copia que se va a adjuntar y la deja asegurada en disco.
fn write_shared(cache: &Path, file_name: &str, content: &[u8]) -> io::Result<PathBuf> {
    let safe = !file_name.is_empty()
        && !file_name.starts_with('.')
        && file_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !safe || content.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "archivo no válido",
        ));
    }
    let dir = cache.join(SHARE_DIR);
    fs::create_dir_all(&dir)?;
    let path = dir.join(file_name);
    let mut file = fs::File::create(&path)?;
    file.write_all(content)?;
    file.sync_all()?;
    Ok(path)
}

#[cfg(target_os = "android")]
mod android {
    use serde::Serialize;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime, Wry};

    struct Share(PluginHandle<Wry>);

    pub fn plugin() -> TauriPlugin<Wry> {
        Builder::new("share")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.toonk.pos", "SharePlugin")?;
                app.manage(Share(handle));
                Ok(())
            })
            .build()
    }

    #[derive(Serialize)]
    struct Payload {
        path: String,
        subject: String,
        email: Option<String>,
    }

    #[tauri::command]
    pub async fn share_file<R: Runtime>(
        app: AppHandle<R>,
        file_name: String,
        content: String,
        subject: String,
        email: Option<String>,
    ) -> Result<(), String> {
        let failed = |cause: String| format!("No se pudo compartir el archivo: {cause}");
        let cache = app.path().app_cache_dir().map_err(|e| failed(e.to_string()))?;
        let path = super::write_shared(&cache, &file_name, content.as_bytes())
            .map_err(|e| failed(e.to_string()))?;
        app.state::<Share>()
            .0
            .run_mobile_plugin::<serde_json::Value>(
                "share",
                Payload {
                    path: path.to_string_lossy().into_owned(),
                    subject,
                    email,
                },
            )
            .map(|_| ())
            .map_err(|e| failed(e.to_string()))
    }

    #[derive(Serialize)]
    struct PdfPayload {
        path: String,
        subject: String,
        phone: Option<String>,
    }

    /// Adjunta un PDF y abre el chat de WhatsApp de `phone` (solo dígitos).
    #[tauri::command]
    pub async fn share_pdf<R: Runtime>(
        app: AppHandle<R>,
        file_name: String,
        content: Vec<u8>,
        subject: String,
        phone: Option<String>,
    ) -> Result<(), String> {
        let failed = |cause: String| format!("No se pudo compartir el PDF: {cause}");
        let cache = app.path().app_cache_dir().map_err(|e| failed(e.to_string()))?;
        let path = super::write_shared(&cache, &file_name, &content)
            .map_err(|e| failed(e.to_string()))?;
        app.state::<Share>()
            .0
            .run_mobile_plugin::<serde_json::Value>(
                "sharePdf",
                PdfPayload {
                    path: path.to_string_lossy().into_owned(),
                    subject,
                    phone,
                },
            )
            .map(|_| ())
            .map_err(|e| failed(e.to_string()))
    }
}

#[cfg(target_os = "android")]
pub use android::*;

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cashflow-share-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn writes_the_whole_file_before_sharing() {
        let dir = scratch("write");
        let path = write_shared(&dir, "jornada-w1-2026-12-14.json", b"{\"a\":1}").expect("escribir");

        assert_eq!(fs::read_to_string(path).expect("leer"), "{\"a\":1}");
        fs::remove_dir_all(&dir).expect("limpiar");
    }

    #[test]
    fn refuses_empty_files_and_paths() {
        let dir = scratch("refuse");

        assert!(write_shared(&dir, "jornada.json", b"").is_err());
        assert!(write_shared(&dir, "../jornada.json", b"{}").is_err());
        assert!(write_shared(&dir, "a/b.json", b"{}").is_err());
    }
}
