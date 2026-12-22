//! Configuración de la conexión directa con Drive (script de Apps Script).
//!
//! La dirección del script va en `drive_sync_settings.remote_url` (no es
//! secreta). La CLAVE vive solo en el Administrador de credenciales de Windows:
//! nunca en la base, ni en archivos, ni en registros, ni se devuelve al
//! frontend (este solo sabe «hay clave guardada: sí/no»).

use std::sync::Arc;

use keyring::{Entry, Error as KeyringError};
use serde::Serialize;
use sqlx::PgPool;

use super::remote::RemoteScriptTransport;
use super::service::audit;
use super::transport::{blocking, SyncTransport};
use crate::errors::app_error::AppError;
use crate::modules::audit::models::AuditOutcome;

/// Transporte de sincronización (hoy siempre el script remoto).
pub type DynTransport = Arc<dyn SyncTransport>;

const SERVICE: &str = "CashFlow-POS";
const ACCOUNT: &str = "drive_script_key";

fn entry() -> Result<Entry, AppError> {
    Entry::new(SERVICE, ACCOUNT)
        .map_err(|_| AppError::internal("No se pudo acceder al almacén de credenciales de Windows"))
}

/// Mensajes fijos: el texto del error del almacén nunca incluye la clave, pero
/// tampoco hace falta mostrarlo.
#[cfg(test)]
pub fn stored_key() -> Result<Option<String>, AppError> {
    // Las pruebas nunca tocan el Administrador de credenciales real: usan la clave del servidor falso.
    Ok(Some(super::testing::KEY.to_string()))
}

#[cfg(not(test))]
pub fn stored_key() -> Result<Option<String>, AppError> {
    stored_key_from_windows()
}

#[cfg_attr(test, allow(dead_code))]
fn stored_key_from_windows() -> Result<Option<String>, AppError> {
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

/// Elige el transporte: con dirección de script guardada → remoto; sin ella,
/// `None` («no configurado»). La clave se pide solo cuando hace falta.
pub fn select_transport(
    remote_url: Option<&str>,
    key: impl FnOnce() -> Result<Option<String>, AppError>,
) -> Result<Option<DynTransport>, AppError> {
    let Some(url) = remote_url.map(str::trim).filter(|u| !u.is_empty()) else {
        return Ok(None);
    };
    let key = key()?.ok_or_else(|| {
        AppError::validation("Falta la clave de la conexión directa con Drive. Vuelve a guardarla en los ajustes de Drive.")
    })?;
    Ok(Some(Arc::new(RemoteScriptTransport::new(url, key)?)))
}

/// Dirección del script guardada, si hay.
pub async fn stored_url(pool: &PgPool) -> Result<Option<String>, AppError> {
    let row: (Option<String>,) = sqlx::query_as("SELECT remote_url FROM drive_sync_settings WHERE id = 1")
        .fetch_one(pool)
        .await?;
    Ok(row.0.filter(|u| !u.trim().is_empty()))
}

/// El transporte configurado hoy, o `None` si no hay Drive configurado.
pub async fn current_transport(pool: &PgPool) -> Result<Option<DynTransport>, AppError> {
    select_transport(stored_url(pool).await?.as_deref(), stored_key)
}

/// Al pasar de «sin Drive» a «con Drive» se exige firma en las jornadas:
/// con Drive, cualquiera con acceso a la carpeta podría dejar un archivo.
fn requires_signature_on_enable(previous_url: Option<&str>) -> bool {
    previous_url.is_none_or(|u| u.trim().is_empty())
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

/// La clave guardada solo se reutiliza si la dirección no cambió: así una dirección
/// distinta nunca recibe la clave guardada sin que se escriba de nuevo.
fn reusable_key(
    previous_url: Option<&str>,
    url: &str,
    stored: impl FnOnce() -> Result<Option<String>, AppError>,
) -> Result<String, AppError> {
    if previous_url.map(str::trim) != Some(url) {
        return Err(AppError::validation("Cambiaste la dirección del script: escribe también la clave"));
    }
    stored()?.ok_or_else(|| AppError::validation("Escribe la clave del script"))
}

/// Prueba la conexión con lo escrito en pantalla; una clave vacía usa la
/// guardada solo si la dirección es la ya guardada (`previous_url`). Devuelve
/// cuántos archivos hay; jamás la clave.
pub async fn test(previous_url: Option<String>, url: Option<String>, key: Option<String>) -> Result<RemoteTest, AppError> {
    let url = url.map(|u| clean_url(&u)).unwrap_or_default();
    let typed = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let key = match typed {
        Some(k) => k,
        None => reusable_key(previous_url.as_deref(), &url, stored_key)?,
    };
    let transport = RemoteScriptTransport::new(url, key)?;
    let files = blocking(move || transport.list("")).await?;
    Ok(RemoteTest { files: files.len() })
}

/// Guarda la dirección y la clave (clave vacía = conserva la ya guardada).
pub async fn save(pool: &PgPool, url: String, key: Option<String>) -> Result<(), AppError> {
    let url = clean_url(&url);
    let typed = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let previous_url = stored_url(pool).await?;
    let final_key = match &typed {
        Some(k) => k.clone(),
        None => reusable_key(previous_url.as_deref(), &url, stored_key)?,
    };
    // Valida dirección y clave antes de tocar nada.
    RemoteScriptTransport::new(url.clone(), final_key)?;
    if let Some(k) = &typed {
        save_key(k)?;
    }
    sqlx::query(
        "UPDATE drive_sync_settings SET remote_url = $1, last_error = NULL, updated_at = NOW() WHERE id = 1",
    )
    .bind(&url)
    .execute(pool)
    .await?;
    if requires_signature_on_enable(previous_url.as_deref()) {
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

/// Quita la conexión directa (dirección y clave): Drive queda sin configurar.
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
        assert!(select_transport(None, no_key).unwrap().is_none());
        assert!(select_transport(Some(" "), no_key).unwrap().is_none());
    }

    #[test]
    fn con_script_remoto_el_transporte_es_el_remoto() {
        let (url, files) = fake_script();
        let t = select_transport(Some(&url), || Ok(Some(KEY.to_string()))).unwrap().unwrap();
        t.write("jornadas/a.json", b"{}").unwrap();
        assert!(files.lock().unwrap().contains_key("jornadas/a.json"));
    }

    #[test]
    fn al_activar_drive_por_primera_vez_se_exige_firma() {
        assert!(requires_signature_on_enable(None));
        assert!(requires_signature_on_enable(Some("  ")));
        assert!(!requires_signature_on_enable(Some("https://script.google.com/macros/s/x/exec")));
    }

    #[test]
    fn sin_clave_guardada_da_un_error_que_no_menciona_secretos() {
        let error = select_transport(Some("https://script.example/exec"), || Ok(None)).err().unwrap();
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

    #[test]
    fn la_clave_guardada_solo_se_reutiliza_con_la_misma_direccion() {
        let url = "https://script.google.com/macros/s/abc/exec";
        let stored = || Ok(Some("guardada".to_string()));
        assert_eq!(reusable_key(Some(url), url, stored).unwrap(), "guardada");
        assert_eq!(reusable_key(Some(&format!(" {url} ")), url, stored).unwrap(), "guardada");
        let other = "https://script.google.com/macros/s/otro/exec";
        let error = reusable_key(Some(url), other, || panic!("no debía leer la clave")).unwrap_err();
        assert!(error.to_string().contains("escribe también la clave"));
        assert!(reusable_key(None, url, || panic!("no debía leer la clave")).is_err());
        assert!(reusable_key(Some(url), url, || Ok(None)).is_err());
    }

    #[tokio::test]
    async fn probar_la_conexion_cuenta_los_archivos() {
        let (url, files) = fake_script();
        files.lock().unwrap().insert("jornadas/ana/j.json".into(), "{}".into());
        let ok = test(None, Some(url.clone()), Some(KEY.into())).await.unwrap();
        assert_eq!(ok.files, 1);
        let bad = test(None, Some(url), Some("mala-clave-xyz".into())).await.err().unwrap().to_string();
        assert!(!bad.contains("mala-clave-xyz"), "{bad}");
    }
}
