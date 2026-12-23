//! Pegamento entre el relé y el ciclo de sincronización existente: qué transporte se usa de
//! entrada según el modo, qué hacer tras cada escaneo (cursor, contadores, época) y cómo se dan
//! de alta los celulares nuevos como trabajadores.

use std::sync::Arc;

use sqlx::PgPool;

use super::config;
use super::runtime;
#[cfg(test)]
use super::secrets::MemStore;
#[cfg(not(test))]
use super::secrets::KeyringStore;
use super::secrets::SecretStore;
use super::transport::{MultiTransport, RelayTransport};
use crate::errors::app_error::AppError;
use crate::modules::audit::models::AuditOutcome;
use crate::modules::drive_sync::remote_config::{self, DynTransport};
use crate::modules::drive_sync::service::audit;

/// Dónde viven las claves del PC: el Administrador de credenciales de Windows. En pruebas, una
/// memoria compartida (las pruebas nunca tocan el almacén real).
pub fn secret_store() -> Arc<dyn SecretStore> {
    #[cfg(test)]
    {
        static TEST_STORE: std::sync::OnceLock<Arc<MemStore>> = std::sync::OnceLock::new();
        TEST_STORE.get_or_init(|| Arc::new(MemStore::default())).clone()
    }
    #[cfg(not(test))]
    {
        Arc::new(KeyringStore)
    }
}

/// El transporte por el que llegan las jornadas según el modo: Drive, relé, o los dos juntos.
/// `None` si no hay ninguno configurado.
pub async fn inbound(pool: &PgPool) -> Result<Option<DynTransport>, AppError> {
    inbound_with(pool, &*secret_store()).await
}

pub async fn inbound_with(pool: &PgPool, store: &dyn SecretStore) -> Result<Option<DynTransport>, AppError> {
    let mode = config::mode(pool).await?;
    let drive: Option<DynTransport> = if mode.uses_drive() { remote_config::current_transport(pool).await? } else { None };
    let relay: Option<DynTransport> = if mode.uses_relay() {
        config::load_runtime(pool).await?;
        match config::session(pool, store, false).await {
            Ok(Some(session)) => Some(Arc::new(RelayTransport::new(Arc::new(session)))),
            Ok(None) => None,
            // Una clave que falta no debe apagar Drive: se avisa y el relé queda fuera.
            Err(error) if drive.is_some() => {
                tracing::warn!(error = %error, "Relé no disponible; se sigue con Drive");
                None
            }
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    Ok(match (drive, relay) {
        (Some(drive), Some(relay)) => Some(Arc::new(MultiTransport { drive, relay })),
        (drive, relay) => drive.or(relay),
    })
}

/// Tras cada escaneo: confirma el cursor si todo se registró bien, guarda contadores y estado,
/// reacciona a un cambio de época y da de alta a los celulares nuevos.
pub async fn after_scan(pool: &PgPool, clean: bool) {
    let Ok(row) = config::settings(pool).await else { return };
    if !row.mode().uses_relay() || !row.enrolled() {
        return;
    }
    let epoch_changed = {
        let shared = runtime::global();
        let mut rt = shared.lock().unwrap_or_else(|p| p.into_inner());
        match rt.candidate_since.take() {
            // El cursor solo avanza si TODO lo listado quedó registrado: un archivo que no se pudo
            // leer no debe quedar escondido tras el cursor.
            Some(candidate) if clean => rt.since = rt.since.max(candidate),
            _ => {}
        }
        std::mem::take(&mut rt.epoch_changed)
    };
    config::persist(pool).await;
    if epoch_changed {
        on_epoch_changed(pool).await;
    }
    let watching: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM relay_invitations WHERE revoked_at IS NULL AND expires_at > EXTRACT(EPOCH FROM NOW())::BIGINT)",
    )
    .fetch_one(pool)
    .await
    .unwrap_or(false);
    watch_invitations(watching);
    storage_notice(pool).await;
    if let Err(error) = register_devices(pool).await {
        tracing::warn!(error = %error, "Relé: no se pudieron dar de alta los celulares");
    }
}

/// Contrato 1.3: deja constancia (auditoría) de que el relé llegó al 70 % o al 90 % de su
/// almacenamiento, UNA vez por umbral y día. La alerta visible (`config::compute_alerts`) se calcula
/// aparte y dura mientras siga alto; esto solo evita repetir el aviso en el registro cada sondeo.
pub async fn storage_notice(pool: &PgPool) {
    storage_notice_on(pool, chrono::Local::now().date_naive()).await;
}

/// Igual, para el día local `day` (las pruebas simulan «mañana» sin tocar la auditoría, que es de solo agregar).
pub async fn storage_notice_on(pool: &PgPool, day: chrono::NaiveDate) {
    let Some((code, _level, percent)) = config::storage_ratio_now().and_then(config::storage_threshold) else { return };
    let midnight = day.and_hms_opt(0, 0, 0).and_then(|d| d.and_local_timezone(chrono::Local).earliest());
    let Some(midnight) = midnight else { return };
    let already: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM audit_events WHERE action = $1 AND created_at >= $2)")
        .bind(code)
        .bind(midnight.with_timezone(&chrono::Utc))
        .fetch_one(pool)
        .await
        .unwrap_or(true);
    if already {
        return;
    }
    audit(
        pool,
        code,
        AuditOutcome::Failure,
        None,
        format!("El relé está al {percent} % de su almacenamiento"),
        None,
    )
    .await;
}

/// El relé perdió su base o se reinició: alerta visible, cursor a 0 y se vuelve a publicar la
/// agenda y la configuración a cada celular.
pub async fn on_epoch_changed(pool: &PgPool) {
    let _ = sqlx::query("UPDATE drive_sync_settings SET relay_epoch_alert = TRUE, relay_since = 0 WHERE id = 1")
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM drive_publish_targets WHERE target LIKE 'relay:%'").execute(pool).await;
    audit(
        pool,
        "relay_epoch_changed",
        AuditOutcome::Failure,
        None,
        "El relé perdió datos o se reinició (época distinta); se vuelve a publicar a los celulares".into(),
        None,
    )
    .await;
    let pool = pool.clone();
    tauri::async_runtime::spawn(async move {
        crate::modules::drive_sync::publish::request_publish(&pool, "el relé se reinició").await;
    });
}

/// Mientras haya invitaciones vigentes, el PC pregunta más seguido por celulares nuevos.
pub fn watch_invitations(on: bool) {
    runtime::global().lock().unwrap_or_else(|p| p.into_inner()).watch_invitations = on;
}

/// Un celular del relé con vendedor aparece en Trabajadores sin esperar su primera jornada.
/// Los que entraron por invitación se reconocen solos (sin «Aceptar»).
pub async fn register_devices(pool: &PgPool) -> Result<(), AppError> {
    let devices = {
        let shared = runtime::global();
        let rt = shared.lock().unwrap_or_else(|p| p.into_inner());
        rt.devices.clone()
    };
    let mut added = false;
    for device in devices.iter().filter(|d| d.role == "mobile" && d.status == "active") {
        let Some(worker) = device.worker_ref.as_deref() else { continue };
        if device.name.trim().is_empty() {
            continue;
        }
        added |= crate::modules::field_team::service::register_phone(pool, worker, device.name.trim()).await?;
    }
    if added {
        crate::modules::drive_sync::publish::request_publish(pool, "celular nuevo").await;
    }
    super::invitations::welcome(pool, &devices).await?;
    Ok(())
}

/// Tras leer un mensaje del relé, antes de ofrecerlo a la importación: si lo mandó un celular que
/// entró por invitación, su clave de firma se vincula sola.
pub async fn before_import(pool: &PgPool, relative_path: &str, bytes: &[u8]) {
    if super::transport::is_relay_path(relative_path) {
        super::invitations::accept_workday(pool, relative_path, bytes).await;
    }
}
