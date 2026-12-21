//! Configuración de la conexión directa con Drive (script de Apps Script).
//!
//! La dirección del script va en `drive_sync_settings.remote_url` (no es
//! secreta). La CLAVE vive solo en el Administrador de credenciales de Windows:
//! nunca en la base, ni en archivos, ni en registros, ni se devuelve al
//! frontend (este solo sabe «hay clave guardada: sí/no»).

use std::path::Path;
use std::sync::Arc;

use keyring::{Entry, Error as KeyringError};
use serde::Serialize;
use sqlx::PgPool;

use super::local::{blocking, LocalFolderTransport};
use super::remote::RemoteScriptTransport;
use super::service::{audit, sync_dir_of};
use super::transport::SyncTransport;
use crate::errors::app_error::AppError;
use crate::modules::audit::models::AuditOutcome;

/// Transporte elegido según la configuración (carpeta local o script remoto).
pub type DynTransport = Arc<dyn SyncTransport>;

const SERVICE: &str = "CashFlow-POS";
const ACCOUNT: &str = "drive_script_key";

fn entry() -> Result<Entry, AppError> {
    Entry::new(SERVICE, ACCOUNT)
        .map_err(|_| AppError::internal("No se pudo acceder al almacén de credenciales de Windows"))
}

/// Mensajes fijos: el texto del error del almacén nunca incluye la clave, pero
/// tampoco hace falta mostrarlo.
pub fn stored_key() -> Result<Option<String>, AppError> {
    match entry()?.get_password() {
        Ok(value) => Ok(Some(value).filter(|v| !v.trim().is_empty())),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(_) => Err(AppError::internal("No se pudo leer la clave guardada de Drive")),
    }
}

pub fn has_stored_key() -> bool {
    matches!(stored_key(), Ok(Some(_)))
}

fn save_key(value: &str) -> Result<(), AppError> {
    entry()?
        .set_password(value)
        .map_err(|_| AppError::internal("No se pudo guardar la clave de Drive en Windows"))
}

fn delete_key() -> Result<(), AppError> {
    match entry()?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(_) => Err(AppError::internal("No se pudo borrar la clave guardada de Drive")),
    }
}

/// Elige el transporte: si hay script remoto → remoto; si no, la carpeta local;
/// sin ninguno, `None`. La clave se pide solo cuando hace falta.
pub fn select_transport(
    root_dir: Option<&str>,
    remote_url: Option<&str>,
    key: impl FnOnce() -> Result<Option<String>, AppError>,
) -> Result<Option<DynTransport>, AppError> {
    if let Some(url) = remote_url.map(str::trim).filter(|u| !u.is_empty()) {
        let key = key()?.ok_or_else(|| {
            AppError::validation("Falta la clave de la conexión directa con Drive. Vuelve a guardarla en los ajustes de Drive.")
        })?;
        return Ok(Some(Arc::new(RemoteScriptTransport::new(url, key)?)));
    }
    Ok(root_dir
        .filter(|r| !r.trim().is_empty())
        .map(|r| Arc::new(LocalFolderTransport::new(sync_dir_of(Path::new(r)))) as DynTransport))
}

/// (carpeta local, dirección del script) guardadas.
pub async fn stored_targets(pool: &PgPool) -> Result<(Option<String>, Option<String>), AppError> {
    Ok(sqlx::query_as("SELECT root_dir, remote_url FROM drive_sync_settings WHERE id = 1")
        .fetch_one(pool)
        .await?)
}

/// El transporte configurado hoy, o `None` si no hay Drive configurado.
pub async fn current_transport(pool: &PgPool) -> Result<Option<DynTransport>, AppError> {
    let (root, url) = stored_targets(pool).await?;
    select_transport(root.as_deref(), url.as_deref(), stored_key)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTest {
    /// Archivos que se ven hoy en la carpeta de Drive.
    pub files: usize,
}

fn clean_url(url: &str) -> String {
    url.trim().to_string()
}

/// Prueba la conexión con lo escrito en pantalla; una clave vacía usa la
/// guardada. Devuelve cuántos archivos hay; jamás la clave.
pub async fn test(url: Option<String>, key: Option<String>) -> Result<RemoteTest, AppError> {
    let url = url.map(|u| clean_url(&u)).unwrap_or_default();
    let typed = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let key = match typed {
        Some(k) => k,
        None => stored_key()?.ok_or_else(|| AppError::validation("Escribe la clave del script"))?,
    };
    let transport = RemoteScriptTransport::new(url, key)?;
    let files = blocking(move || transport.list("")).await?;
    Ok(RemoteTest { files: files.len() })
}

/// Guarda la dirección y la clave (clave vacía = conserva la ya guardada).
pub async fn save(pool: &PgPool, url: String, key: Option<String>) -> Result<(), AppError> {
    let url = clean_url(&url);
    let typed = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let final_key = match &typed {
        Some(k) => k.clone(),
        None => stored_key()?.ok_or_else(|| AppError::validation("Escribe la clave del script"))?,
    };
    // Valida dirección y clave antes de tocar nada.
    RemoteScriptTransport::new(url.clone(), final_key)?;
    let (root, previous_url) = stored_targets(pool).await?;
    if let Some(k) = &typed {
        save_key(k)?;
    }
    sqlx::query(
        "UPDATE drive_sync_settings SET remote_url = $1, last_error = NULL, updated_at = NOW() WHERE id = 1",
    )
    .bind(&url)
    .execute(pool)
    .await?;
    // Igual que al elegir carpeta: al pasar de «sin Drive» a «con Drive» se exige firma.
    if root.is_none() && previous_url.is_none() {
        crate::modules::sales::workday_devices::set_require_signature(pool, true).await?;
    }
    audit(
        pool,
        "drive_sync_configure",
        AuditOutcome::Success,
        None,
        "Conexión directa con Drive configurada".to_string(),
        None,
    )
    .await;
    Ok(())
}

/// Quita la conexión directa (dirección y clave): vuelve a la carpeta local.
pub async fn clear(pool: &PgPool) -> Result<(), AppError> {
    delete_key()?;
    sqlx::query("UPDATE drive_sync_settings SET remote_url = NULL, last_error = NULL, updated_at = NOW() WHERE id = 1")
        .execute(pool)
        .await?;
    audit(
        pool,
        "drive_sync_configure",
        AuditOutcome::Success,
        None,
        "Conexión directa con Drive quitada".to_string(),
        None,
    )
    .await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::testing::{fake_script, KEY};
    use super::*;

    fn no_key() -> Result<Option<String>, AppError> {
        panic!("no debía pedir la clave")
    }

    #[test]
    fn sin_configuracion_no_hay_transporte() {
        assert!(select_transport(None, None, no_key).unwrap().is_none());
        assert!(select_transport(Some(" "), Some(" "), no_key).unwrap().is_none());
    }

    #[test]
    fn por_defecto_sigue_la_carpeta_local_sin_pedir_la_clave() {
        let root = std::env::temp_dir().join(format!("cashflow-sel-{}", uuid::Uuid::new_v4()));
        let t = select_transport(root.to_str(), None, no_key).unwrap().unwrap();
        t.write("jornadas/a.json", b"{}").unwrap();
        assert!(root.join("CashFlow-Sync").join("jornadas").join("a.json").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn con_script_remoto_gana_sobre_la_carpeta_local() {
        let (url, files) = fake_script();
        let root = std::env::temp_dir().join(format!("cashflow-sel-{}", uuid::Uuid::new_v4()));
        let t = select_transport(root.to_str(), Some(&url), || Ok(Some(KEY.to_string()))).unwrap().unwrap();
        t.write("jornadas/a.json", b"{}").unwrap();
        assert!(files.lock().unwrap().contains_key("jornadas/a.json"));
        assert!(!root.exists());
    }

    #[test]
    fn sin_clave_guardada_da_un_error_que_no_menciona_secretos() {
        let error = select_transport(None, Some("https://script.example/exec"), || Ok(None)).err().unwrap();
        assert!(error.to_string().contains("Falta la clave"));
    }

    #[test]
    fn la_clave_no_sale_en_errores_ni_en_debug() {
        let (url, _) = fake_script();
        let secret = "otra-clave-que-no-debe-salir";
        let t = RemoteScriptTransport::new(url, secret).unwrap();
        assert!(!format!("{t:?}").contains(secret));
        let error = t.list("").err().unwrap().to_string();
        assert!(!error.contains(secret), "{error}");
        let bad_url = RemoteScriptTransport::new("ftp://x", secret).err().unwrap().to_string();
        assert!(!bad_url.contains(secret));
        // El resultado de «probar» solo trae la cantidad de archivos.
        let json = serde_json::to_string(&RemoteTest { files: 3 }).unwrap();
        assert_eq!(json, r#"{"files":3}"#);
    }

    #[tokio::test]
    async fn probar_la_conexion_cuenta_los_archivos() {
        let (url, files) = fake_script();
        files.lock().unwrap().insert("jornadas/ana/j.json".into(), "{}".into());
        let ok = test(Some(url.clone()), Some(KEY.into())).await.unwrap();
        assert_eq!(ok.files, 1);
        let bad = test(Some(url), Some("mala-clave-xyz".into())).await.err().unwrap().to_string();
        assert!(!bad.contains("mala-clave-xyz"), "{bad}");
    }
}
