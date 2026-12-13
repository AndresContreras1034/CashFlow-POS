use super::report;
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use std::sync::Mutex;
use std::time::Duration;

/// Primer informe unos minutos después de arrancar (sin competir con el
/// inicio) y luego uno al día mientras la app esté abierta.
const FIRST_DELAY: Duration = Duration::from_secs(3 * 60);
const INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Default)]
pub struct LastAttempt {
    pub at: Option<DateTime<Utc>>,
    pub error: Option<String>,
}

static LAST: Mutex<LastAttempt> = Mutex::new(LastAttempt {
    at: None,
    error: None,
});

pub fn last_attempt() -> LastAttempt {
    LAST.lock().map(|last| last.clone()).unwrap_or_default()
}

/// Dirección del script receptor, fijada al compilar el instalador. En
/// desarrollo también se acepta como variable de entorno.
pub fn endpoint() -> Option<String> {
    option_env!("CASHFLOW_MONITOR_URL")
        .map(str::to_string)
        .or_else(|| {
            cfg!(debug_assertions)
                .then(|| std::env::var("CASHFLOW_MONITOR_URL").ok())
                .flatten()
        })
        .filter(|url| url.starts_with("https://"))
}

pub async fn is_enabled(pool: &PgPool) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT monitoring_enabled FROM app_settings WHERE id = 1")
        .fetch_one(pool)
        .await
}

/// Envía un informe ahora. `Ok(false)`: no está configurado o está apagado.
pub async fn send_now(pool: &PgPool) -> Result<bool, String> {
    let Some(url) = endpoint() else {
        return Ok(false);
    };
    if !is_enabled(pool).await.map_err(|e| e.to_string())? {
        return Ok(false);
    }
    let result = send(pool, &url).await;
    if let Ok(mut last) = LAST.lock() {
        last.at = Some(Utc::now());
        last.error = result.as_ref().err().cloned();
    }
    result.map(|()| true)
}

async fn send(pool: &PgPool, url: &str) -> Result<(), String> {
    let report = report::build(pool, crate::modules::connection::embedded::is_active())
        .await
        .map_err(|e| format!("No se pudo armar el informe: {e}"))?;
    let response = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?
        .post(url)
        .json(&report)
        .send()
        .await
        .map_err(|e| format!("No se pudo enviar el informe: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("El receptor respondió {}", response.status()));
    }
    Ok(())
}

/// Tarea de fondo: no hace nada si no hay dirección configurada.
pub fn spawn(pool: PgPool) {
    if endpoint().is_none() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_DELAY).await;
        loop {
            match send_now(&pool).await {
                Ok(true) => tracing::debug!("Informe de monitoreo enviado"),
                Ok(false) => {}
                Err(error) => tracing::debug!(%error, "Informe de monitoreo no enviado"),
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}
