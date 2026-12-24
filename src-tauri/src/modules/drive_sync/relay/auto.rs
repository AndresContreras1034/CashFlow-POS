//! Relé automático: el dueño no acepta nada a mano.
//!
//! 1. **Alta sola del PC.** Si al arrancar existe `RELAY_BOOTSTRAP_CODE` en
//!    `%APPDATA%\com.toonk.pos\.env` (y opcionalmente `RELAY_URL`) y el PC aún no está dado de alta,
//!    se registra en el relé. Tras el alta el código se ignora (y se avisa que puede borrarse del
//!    archivo y del relé). **Sin código pero con `RELAY_URL`** se intenta el alta «sin clave»: solo
//!    la acepta un relé configurado así (`FIRST_OFFICE_OPEN`) y todavía sin PC; si no, se avisa y
//!    se sigue por Drive. Sin ninguno de los dos, todo sigue por Drive como hoy.
//! 2. **Invitación por trabajador.** Con el relé activo, cada trabajador activo sin celular
//!    vinculado recibe una invitación sin caducidad (1 celular; si el relé no tiene esa política,
//!    7 días) que se publica en su `agenda.json` (`relay: { url, link_code }`). No se repite
//!    mientras siga vigente ni cuando el celular ya se vinculó; se revoca desde el PC.
//!
//! El código de arranque y los códigos de vinculación NUNCA se escriben en registros ni auditoría.

use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;

use sqlx::PgPool;

use super::config::{self, DEFAULT_RELAY_URL};
use super::invitations;
use super::secrets::SecretStore;
use crate::errors::app_error::AppError;

pub const ENV_CODE: &str = "RELAY_BOOTSTRAP_CODE";
pub const ENV_URL: &str = "RELAY_URL";
/// Un trabajador, un celular.
pub const LINK_USES: u32 = 1;

/// Datos de alta leídos del `.env`. `Debug` no muestra el código.
#[derive(Clone, PartialEq, Eq)]
pub struct Bootstrap {
    pub url: String,
    /// `None` = alta sin clave (solo hay `RELAY_URL`).
    code: Option<String>,
}

impl Bootstrap {
    /// Código de arranque; vacío si el alta es sin clave.
    pub fn code(&self) -> &str {
        self.code.as_deref().unwrap_or("")
    }

    pub fn is_open(&self) -> bool {
        self.code.is_none()
    }
}

impl fmt::Debug for Bootstrap {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Bootstrap").field("url", &self.url).field("code", &self.code.as_ref().map(|_| "«oculto»")).finish()
    }
}

/// Lee `RELAY_BOOTSTRAP_CODE` (y `RELAY_URL`) de un texto estilo `.env`. Solo con `RELAY_URL` (sin
/// código) pide el alta sin clave. `None` si no hay ninguno de los dos.
pub fn parse_env(text: &str) -> Option<Bootstrap> {
    let (mut code, mut url) = (None, None);
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let value = value.trim().trim_matches(|c| c == '"' || c == '\'').trim().to_string();
        match key.trim() {
            ENV_CODE if !value.is_empty() => code = Some(value),
            ENV_URL if !value.is_empty() => url = Some(value),
            _ => {}
        }
    }
    if code.is_none() && url.is_none() {
        return None;
    }
    Some(Bootstrap { url: url.unwrap_or_else(|| DEFAULT_RELAY_URL.to_string()), code })
}

/// `%APPDATA%\com.toonk.pos\.env`.
pub fn env_path() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|dir| PathBuf::from(dir).join("com.toonk.pos").join(".env"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoEnroll {
    /// No hay código en el archivo: nada cambia.
    NoCode,
    /// El PC ya estaba dado de alta: el código se ignora.
    AlreadyEnrolled,
    Enrolled,
    /// El relé pide el código de arranque (ya tiene un PC, la ventana sin clave terminó o no está en
    /// ese modo): hay que escribirlo a mano en Ajustes.
    NeedsCode,
    /// El relé no respondió o rechazó el alta (se reintenta en el próximo arranque).
    Failed,
}

/// Da de alta el PC si hay código y aún no está registrado. Idempotente: un segundo arranque no
/// registra otra vez.
pub async fn auto_enroll(pool: &PgPool, store: Arc<dyn SecretStore>, env_text: Option<&str>) -> AutoEnroll {
    let Some(boot) = env_text.and_then(parse_env) else { return AutoEnroll::NoCode };
    match config::settings(pool).await {
        Ok(row) if row.enrolled() => return AutoEnroll::AlreadyEnrolled,
        Ok(_) => {}
        Err(error) => {
            tracing::warn!(error = %error, "relé automático: no se pudo leer la configuración");
            return AutoEnroll::Failed;
        }
    }
    match config::enroll(pool, store, boot.url.clone(), boot.code().to_string()).await {
        Ok(_) => {
            if boot.is_open() {
                tracing::info!("Relé automático: este PC quedó registrado sin clave. Revisa la huella del relé en Ajustes.");
            } else {
                tracing::info!(
                    "Relé automático: este PC ya está dado de alta. Puedes borrar {ENV_CODE} del archivo .env y revocar ese código en el relé."
                );
            }
            AutoEnroll::Enrolled
        }
        Err(error) if boot.is_open() && needs_code(&error) => {
            tracing::warn!("Relé automático: el relé pide el código de arranque; escríbelo en Ajustes → Sincronización.");
            AutoEnroll::NeedsCode
        }
        Err(error) => {
            // El mensaje del relé no lleva el código; aun así solo se registra el error, nunca `boot`.
            tracing::warn!(error = %error, "relé automático: el alta no se pudo completar; se reintenta al abrir la aplicación");
            AutoEnroll::Failed
        }
    }
}

/// ¿El rechazo del alta sin clave significa «hace falta el código»?
fn needs_code(error: &AppError) -> bool {
    let text = error.to_string();
    text.contains("código de arranque")
}

/// Al abrir la aplicación: lee el `.env` y da de alta el PC si corresponde.
pub async fn startup(pool: &PgPool) {
    let text = env_path().and_then(|path| std::fs::read_to_string(path).ok());
    auto_enroll(pool, super::sync::secret_store(), text.as_deref()).await;
}

static SUSPENDED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Solo para pruebas: con `true`, la publicación no prepara invitaciones por su cuenta (así una prueba
/// que no trata de invitaciones no encuentra las que se crean solas). En producción nunca se llama.
pub fn suspend_publishing_links(suspended: bool) {
    SUSPENDED.store(suspended, std::sync::atomic::Ordering::SeqCst);
}

pub fn publishing_links_suspended() -> bool {
    SUSPENDED.load(std::sync::atomic::Ordering::SeqCst)
}

/// Lo que se publica en la agenda de un trabajador.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RelayLink {
    pub url: String,
    pub link_code: String,
}

/// Prepara la invitación de cada trabajador activo sin celular vinculado (ver el módulo). Devuelve
/// cuántas creó. Un relé caído no es un error: se reintenta en la próxima publicación.
pub async fn ensure_links(pool: &PgPool, store: Arc<dyn SecretStore>, now_ts: i64) -> Result<usize, AppError> {
    if !config::relay_active(pool).await? {
        return Ok(0);
    }
    // Se descartan sin ruido: caducadas, de trabajadores dados de baja y de celulares ya vinculados.
    sqlx::query(
        "DELETE FROM relay_auto_links l
          WHERE l.expires_at <= $1
             OR NOT EXISTS (SELECT 1 FROM field_workers w WHERE w.id = l.worker_id AND w.is_active)
             OR EXISTS (SELECT 1 FROM relay_invited_devices d WHERE d.worker_id = l.worker_id)",
    )
    .bind(now_ts)
    .execute(pool)
    .await?;
    let pending: Vec<String> = sqlx::query_scalar(
        "SELECT w.id FROM field_workers w
          WHERE w.is_active
            AND NOT EXISTS (SELECT 1 FROM relay_auto_links l WHERE l.worker_id = w.id)
            AND NOT EXISTS (SELECT 1 FROM relay_invited_devices d WHERE d.worker_id = w.id)
          ORDER BY w.id",
    )
    .fetch_all(pool)
    .await?;
    let mut created = 0;
    for worker_id in pending {
        match invitations::create_with(pool, store.clone(), worker_id.clone(), invitations::Validity::Forever, Some(LINK_USES)).await {
            Ok(invitation) => {
                sqlx::query(
                    "INSERT INTO relay_auto_links (worker_id, invitation_id, link_code, expires_at) VALUES ($1, $2, $3, $4)
                     ON CONFLICT (worker_id) DO NOTHING",
                )
                .bind(&worker_id)
                .bind(&invitation.id)
                .bind(&invitation.link_code)
                .bind(invitation.expires_at)
                .execute(pool)
                .await?;
                created += 1;
            }
            Err(error) => {
                // Sin código en el mensaje; el relé caído o viejo no frena la publicación.
                tracing::warn!(worker = %worker_id, error = %error, "relé automático: invitación pendiente");
                break;
            }
        }
    }
    Ok(created)
}

/// La invitación vigente de un trabajador, lista para su agenda. `None` si no hay, caducó o el
/// relé no está activo.
pub async fn link_for(pool: &PgPool, worker_id: &str, now_ts: i64) -> Result<Option<RelayLink>, AppError> {
    let row = config::settings(pool).await?;
    if !(row.mode().uses_relay() && row.enrolled()) {
        return Ok(None);
    }
    let Some(url) = row.relay_url else { return Ok(None) };
    let code: Option<String> = sqlx::query_scalar(
        "SELECT l.link_code FROM relay_auto_links l
          WHERE l.worker_id = $1 AND l.expires_at > $2
            AND NOT EXISTS (SELECT 1 FROM relay_invited_devices d WHERE d.worker_id = l.worker_id)",
    )
    .bind(worker_id)
    .bind(now_ts)
    .fetch_optional(pool)
    .await?;
    Ok(code.map(|link_code| RelayLink { url, link_code }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_env_se_lee_con_comillas_comentarios_y_url_opcional() {
        let text = "# nota\nOTRA=1\n  RELAY_BOOTSTRAP_CODE = \"abc-DEF-1234567890\" \nRELAY_URL=https://mi.rele.dev\n";
        let boot = parse_env(text).unwrap();
        assert_eq!((boot.code(), boot.url.as_str()), ("abc-DEF-1234567890", "https://mi.rele.dev"));
        let only_code = parse_env("RELAY_BOOTSTRAP_CODE=zzzzzzzzzzzzzzzzzzzz").unwrap();
        assert_eq!(only_code.url, DEFAULT_RELAY_URL);
    }

    #[test]
    fn sin_codigo_o_con_codigo_vacio_no_hay_alta() {
        assert!(parse_env("").is_none());
        assert!(parse_env("RELAY_BOOTSTRAP_CODE=\n").is_none());
        // Solo la dirección: alta sin clave.
        let open = parse_env("RELAY_BOOTSTRAP_CODE=\nRELAY_URL=https://x.y").unwrap();
        assert!(open.is_open());
        assert_eq!(open.code(), "");
        assert!(parse_env("NADA=1").is_none());
    }

    #[test]
    fn el_debug_nunca_muestra_el_codigo() {
        let boot = parse_env("RELAY_BOOTSTRAP_CODE=secreto-secreto-secreto").unwrap();
        assert!(!format!("{boot:?}").contains("secreto"));
    }
}
