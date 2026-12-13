use super::{
    diagnostics, embedded,
    models::{
        ActivationResult, ConnectionForm, ConnectionStatus, ConnectionTest, CreateDatabaseForm,
        StoredConnection,
    },
    service,
    state::{ConfigSource, ConnectionState},
    store,
};
use crate::db::DbPool;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

fn config_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|e| format!("No se pudo resolver la carpeta de configuración: {e}"))
}

#[tauri::command]
pub async fn db_connection_status(app: AppHandle) -> Result<ConnectionStatus, String> {
    let (ready, source, problem) = ConnectionState::global().snapshot();
    let current = store::load(&config_dir(&app)?).unwrap_or(None);
    let has_saved_password = current.is_some() && matches!(store::password(), Ok(Some(_)));
    Ok(ConnectionStatus {
        ready,
        source,
        problem,
        current,
        has_saved_password,
        embedded_available: embedded::is_available(),
    })
}

#[tauri::command]
pub async fn db_test_connection(form: ConnectionForm) -> Result<ConnectionTest, String> {
    service::test(&form).await
}

#[tauri::command]
pub async fn db_save_connection(
    app: AppHandle,
    form: ConnectionForm,
) -> Result<ActivationResult, String> {
    service::test(&form).await?;
    activate(&app, form).await
}

#[tauri::command]
pub async fn db_create_database(
    app: AppHandle,
    form: CreateDatabaseForm,
) -> Result<ActivationResult, String> {
    let connection = service::create_database(&form).await?;
    service::test(&connection).await?;
    activate(&app, connection).await
}

/// Base incluida: crea el servidor local (o reutiliza el que ya existe), la
/// base y el usuario de la app, y conecta. Sin datos que escribir.
#[tauri::command]
pub async fn db_setup_embedded(app: AppHandle) -> Result<ActivationResult, String> {
    let (port, admin_password) = embedded::prepare().await?;
    let mut connection = service::create_database(&CreateDatabaseForm {
        host: embedded::HOST.to_string(),
        port,
        admin_username: embedded::ADMIN_USER.to_string(),
        admin_password: Some(admin_password),
        database: "pos_db".to_string(),
        username: "cashflow_pos".to_string(),
    })
    .await?;
    connection.embedded = true;
    service::test(&connection).await?;
    activate(&app, connection).await
}

#[tauri::command]
pub async fn export_diagnostics(app: AppHandle, destination: String) -> Result<String, String> {
    diagnostics::export(&app, std::path::Path::new(&destination)).await
}

/// Guarda la conexión y la pone en marcha. Si ya había una base funcionando,
/// la app se reinicia: el pool, el programador de backups y la sesión
/// pertenecen a la base anterior.
async fn activate(app: &AppHandle, form: ConnectionForm) -> Result<ActivationResult, String> {
    let dir = config_dir(app)?;
    store::save(&dir, &StoredConnection::from(&form))?;
    store::set_password(form.password.as_deref().filter(|p| !p.is_empty()))?;
    tracing::info!(
        servidor = %form.host.trim(),
        puerto = form.port,
        base = %form.database.trim(),
        "Conexión a la base guardada"
    );

    let state = ConnectionState::global();
    if state.is_ready() || app.try_state::<DbPool>().is_some() {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(700)).await;
            handle.restart();
        });
        return Ok(ActivationResult {
            restarting: true,
            warnings: Vec::new(),
        });
    }

    std::env::set_var("DATABASE_URL", service::database_url(&form));
    state.set_source(ConfigSource::Wizard);
    match crate::start_database(app, Instant::now()).await {
        Ok(warnings) => Ok(ActivationResult {
            restarting: false,
            warnings,
        }),
        Err(error) => {
            state.mark_unavailable(error.clone());
            Err(error)
        }
    }
}
