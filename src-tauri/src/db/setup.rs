//! Asistente de conexión a PostgreSQL.
//!
//! Si al arrancar falta `DATABASE_URL` o PostgreSQL no acepta la conexión, la
//! app no se cierra: entra en *modo de configuración* y la pantalla de
//! conexión pide los datos, los prueba, crea la base si hace falta, guarda
//! el `.env` en la carpeta de configuración y reinicia. Así una instalación
//! nueva no exige editar archivos a mano.
//!
//! Solo se puede cambiar la conexión en ese modo: con la app funcionando,
//! nadie puede apuntarla a otra base sin pasar por la configuración del equipo.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::RwLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sqlx::{Connection, PgConnection};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const MAINTENANCE_DATABASE: &str = "postgres";

static SETUP_MODE: AtomicBool = AtomicBool::new(false);
static PROBLEM: RwLock<Option<ConnectionProblem>> = RwLock::new(None);

/// Qué impide conectarse, en palabras del usuario.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ConnectionProblem {
    /// not_configured | unreachable | auth | missing_database | invalid | other
    pub kind: &'static str,
    pub message: String,
}

impl ConnectionProblem {
    pub fn not_configured() -> Self {
        Self {
            kind: "not_configured",
            message: "Este equipo todavía no tiene configurada la conexión a la base de datos."
                .to_string(),
        }
    }
}

pub fn enter_setup_mode(problem: ConnectionProblem) {
    tracing::warn!(kind = problem.kind, detail = %problem.message, "Modo de configuración de la conexión");
    if let Ok(mut slot) = PROBLEM.write() {
        *slot = Some(problem);
    }
    SETUP_MODE.store(true, Ordering::SeqCst);
}

pub fn in_setup_mode() -> bool {
    SETUP_MODE.load(Ordering::SeqCst)
}

fn current_problem() -> Option<ConnectionProblem> {
    PROBLEM.read().ok().and_then(|slot| slot.clone())
}

/// Datos que escribe el usuario.
#[derive(Debug, Clone, Deserialize)]
pub struct ConnectionDto {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: String,
}

/// Valores para rellenar el formulario. Nunca incluye la contraseña.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ConnectionDefaults {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub database: String,
}

impl Default for ConnectionDefaults {
    fn default() -> Self {
        Self {
            host: "localhost".to_string(),
            port: 5432,
            user: "postgres".to_string(),
            database: "pos_db".to_string(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct DbSetupStatus {
    pub needs_setup: bool,
    pub problem: Option<ConnectionProblem>,
    pub defaults: Option<ConnectionDefaults>,
}

#[derive(Debug, Serialize)]
pub struct ConnectionTest {
    pub ok: bool,
    pub database_exists: bool,
    pub server_version: Option<String>,
    pub problem: Option<ConnectionProblem>,
}

/// Lee los datos (sin contraseña) de una `DATABASE_URL` para rellenar el formulario.
pub fn defaults_from_url(raw: Option<&str>) -> ConnectionDefaults {
    let fallback = ConnectionDefaults::default();
    let Some(url) = raw.and_then(|raw| url::Url::parse(raw.trim()).ok()) else {
        return fallback;
    };
    let decode = |s: &str| {
        percent_encoding::percent_decode_str(s)
            .decode_utf8_lossy()
            .into_owned()
    };
    ConnectionDefaults {
        host: url
            .host_str()
            .filter(|host| !host.is_empty())
            .map(str::to_string)
            .unwrap_or(fallback.host),
        port: url.port().unwrap_or(fallback.port),
        user: Some(decode(url.username()))
            .filter(|user| !user.is_empty())
            .unwrap_or(fallback.user),
        database: Some(decode(url.path().trim_start_matches('/')))
            .filter(|database| !database.is_empty())
            .unwrap_or(fallback.database),
    }
}

fn validate(dto: &ConnectionDto) -> Result<(), String> {
    let host = dto.host.trim();
    if host.is_empty() || host.contains(char::is_whitespace) || host.contains('/') {
        return Err("Escribe el servidor sin espacios (por ejemplo, localhost).".to_string());
    }
    if dto.port == 0 {
        return Err("El puerto no es válido.".to_string());
    }
    if dto.user.trim().is_empty() {
        return Err("Escribe el usuario de PostgreSQL.".to_string());
    }
    let database = dto.database.trim();
    if database.is_empty()
        || database.len() > 63
        || !database
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(
            "El nombre de la base solo puede tener letras, números y guion bajo (máximo 63)."
                .to_string(),
        );
    }
    Ok(())
}

/// URL de conexión con usuario y contraseña codificados.
pub fn build_url(dto: &ConnectionDto, database: &str) -> Result<String, String> {
    let mut url = url::Url::parse("postgres://localhost/").map_err(|error| error.to_string())?;
    url.set_host(Some(dto.host.trim()))
        .map_err(|_| "El servidor no es válido.".to_string())?;
    url.set_port(Some(dto.port))
        .map_err(|_| "El puerto no es válido.".to_string())?;
    url.set_username(dto.user.trim())
        .map_err(|_| "El usuario no es válido.".to_string())?;
    if !dto.password.is_empty() {
        url.set_password(Some(&dto.password))
            .map_err(|_| "La contraseña no es válida.".to_string())?;
    }
    url.set_path(&format!("/{database}"));
    Ok(url.to_string())
}

/// Traduce el error de conexión a un mensaje útil, sin jerga.
pub fn classify(error: &sqlx::Error, host: &str, port: u16, database: &str) -> ConnectionProblem {
    let problem = |kind, message: String| ConnectionProblem { kind, message };
    match error {
        sqlx::Error::Database(db) => match db.code().as_deref() {
            Some("28P01") | Some("28000") => problem(
                "auth",
                "PostgreSQL rechazó el usuario o la contraseña.".to_string(),
            ),
            Some("3D000") => problem(
                "missing_database",
                format!(
                    "La base de datos «{database}» no existe todavía. Puedes crearla desde aquí."
                ),
            ),
            _ => problem(
                "other",
                "PostgreSQL rechazó la conexión. Revisa los datos e inténtalo de nuevo."
                    .to_string(),
            ),
        },
        sqlx::Error::Io(_) | sqlx::Error::PoolTimedOut => problem(
            "unreachable",
            format!(
                "No hay respuesta de PostgreSQL en {host}:{port}. Verifica que el servicio \
                 esté iniciado (Servicios de Windows → postgresql) y que el puerto sea correcto."
            ),
        ),
        // Con PostgreSQL en español, el rechazo de autenticación llega con
        // una codificación que sqlx no puede leer.
        sqlx::Error::Protocol(message) if message.contains("non-UTF-8") => problem(
            "auth",
            "PostgreSQL rechazó el acceso: revisa el usuario y la contraseña, o que este \
             equipo tenga permiso para conectarse (pg_hba.conf)."
                .to_string(),
        ),
        sqlx::Error::Configuration(_) => problem(
            "invalid",
            "La configuración guardada no es válida. Escribe de nuevo los datos de conexión."
                .to_string(),
        ),
        _ => problem(
            "other",
            "No se pudo conectar a PostgreSQL. Revisa los datos e inténtalo de nuevo.".to_string(),
        ),
    }
}

async fn connect(url: &str) -> Result<PgConnection, sqlx::Error> {
    match tokio::time::timeout(CONNECT_TIMEOUT, PgConnection::connect(url)).await {
        Ok(result) => result,
        Err(_) => Err(sqlx::Error::PoolTimedOut),
    }
}

/// Prueba la `DATABASE_URL` ya cargada. La usa el arranque para decidir si
/// entra en modo de configuración.
pub async fn probe_configured() -> Result<(), ConnectionProblem> {
    let Ok(raw) = std::env::var("DATABASE_URL") else {
        return Err(ConnectionProblem::not_configured());
    };
    let defaults = defaults_from_url(Some(&raw));
    match connect(&raw).await {
        Ok(connection) => {
            let _ = connection.close().await;
            Ok(())
        }
        Err(error) => {
            tracing::warn!(error = %error, "La conexión configurada no responde");
            Err(classify(
                &error,
                &defaults.host,
                defaults.port,
                &defaults.database,
            ))
        }
    }
}

pub fn status() -> DbSetupStatus {
    if !in_setup_mode() {
        return DbSetupStatus {
            needs_setup: false,
            problem: None,
            defaults: None,
        };
    }
    DbSetupStatus {
        needs_setup: true,
        problem: current_problem(),
        defaults: Some(defaults_from_url(
            std::env::var("DATABASE_URL").ok().as_deref(),
        )),
    }
}

pub async fn test(dto: &ConnectionDto) -> Result<ConnectionTest, String> {
    validate(dto)?;
    let database = dto.database.trim();
    let failed = |error: &sqlx::Error| ConnectionTest {
        ok: false,
        database_exists: false,
        server_version: None,
        problem: Some(classify(error, dto.host.trim(), dto.port, database)),
    };
    match connect(&build_url(dto, database)?).await {
        Ok(mut connection) => {
            let version: Option<String> = sqlx::query_scalar("SHOW server_version")
                .fetch_one(&mut connection)
                .await
                .ok();
            let _ = connection.close().await;
            Ok(ConnectionTest {
                ok: true,
                database_exists: true,
                server_version: version,
                problem: None,
            })
        }
        Err(error) => {
            let problem = classify(&error, dto.host.trim(), dto.port, database);
            if problem.kind != "missing_database" {
                return Ok(failed(&error));
            }
            // La base no existe: se comprueba que las credenciales sirvan
            // contra la base de mantenimiento para poder crearla.
            match connect(&build_url(dto, MAINTENANCE_DATABASE)?).await {
                Ok(mut connection) => {
                    let version: Option<String> = sqlx::query_scalar("SHOW server_version")
                        .fetch_one(&mut connection)
                        .await
                        .ok();
                    let _ = connection.close().await;
                    Ok(ConnectionTest {
                        ok: true,
                        database_exists: false,
                        server_version: version,
                        problem: Some(problem),
                    })
                }
                Err(error) => Ok(failed(&error)),
            }
        }
    }
}

/// Sustituye o agrega `DATABASE_URL` conservando las demás líneas del `.env`.
pub fn merge_env_file(existing: &str, database_url: &str) -> String {
    let mut lines: Vec<String> = existing
        .lines()
        .filter(|line| {
            let key = line.trim_start().trim_start_matches("export ").trim_start();
            !key.starts_with("DATABASE_URL=")
        })
        .map(str::to_string)
        .collect();
    while lines.last().is_some_and(|line| line.trim().is_empty()) {
        lines.pop();
    }
    lines.insert(0, format!("DATABASE_URL={database_url}"));
    let mut text = lines.join("\n");
    text.push('\n');
    text
}

pub(super) fn write_env_file(path: &Path, database_url: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("No se pudo crear la carpeta de configuración: {error}"))?;
    }
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let temporary = path.with_extension("env.tmp");
    std::fs::write(&temporary, merge_env_file(&existing, database_url))
        .map_err(|error| format!("No se pudo guardar la configuración: {error}"))?;
    std::fs::rename(&temporary, path)
        .map_err(|error| format!("No se pudo guardar la configuración: {error}"))
}

/// Prueba, crea la base si hace falta y lo pide el usuario, y guarda el `.env`.
pub async fn save(
    dto: &ConnectionDto,
    create_database: bool,
    config_file: PathBuf,
) -> Result<(), String> {
    let result = test(dto).await?;
    if !result.ok {
        return Err(result
            .problem
            .map(|problem| problem.message)
            .unwrap_or_else(|| "No se pudo conectar a PostgreSQL.".to_string()));
    }
    let database = dto.database.trim();
    if !result.database_exists {
        if !create_database {
            return Err(format!("La base de datos «{database}» no existe."));
        }
        let mut connection = connect(&build_url(dto, MAINTENANCE_DATABASE)?)
            .await
            .map_err(|error| classify(&error, dto.host.trim(), dto.port, database).message)?;
        // `validate` ya limitó el nombre a letras, números y guion bajo.
        sqlx::query(&format!("CREATE DATABASE \"{database}\""))
            .execute(&mut connection)
            .await
            .map_err(|error| {
                tracing::error!(error = %error, "No se pudo crear la base de datos");
                "PostgreSQL no permitió crear la base de datos con este usuario. Usa un usuario \
                 con permiso para crear bases (por ejemplo, postgres)."
                    .to_string()
            })?;
        let _ = connection.close().await;
        tracing::info!(database, "Base de datos creada desde el asistente");
    }
    let url = build_url(dto, database)?;
    connect(&url)
        .await
        .map_err(|error| classify(&error, dto.host.trim(), dto.port, database).message)?
        .close()
        .await
        .ok();
    write_env_file(&config_file, &url)?;
    tracing::info!(
        host = dto.host.trim(),
        port = dto.port,
        database,
        "Conexión guardada desde el asistente"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dto(password: &str) -> ConnectionDto {
        ConnectionDto {
            host: "localhost".into(),
            port: 5433,
            user: "pos user".into(),
            password: password.into(),
            database: "pos_db".into(),
        }
    }

    #[test]
    fn url_encodes_user_and_password_and_round_trips_without_the_password() {
        let url = build_url(&dto("p@ss:w/rd#1"), "pos_db").unwrap();
        assert!(
            url.starts_with("postgres://pos%20user:p%40ss%3Aw%2Frd%231@localhost:5433/pos_db"),
            "{url}"
        );
        let defaults = defaults_from_url(Some(&url));
        assert_eq!(
            defaults,
            ConnectionDefaults {
                host: "localhost".into(),
                port: 5433,
                user: "pos user".into(),
                database: "pos_db".into(),
            }
        );
    }

    #[test]
    fn empty_password_is_left_out() {
        assert_eq!(
            build_url(&dto(""), "pos_db").unwrap(),
            "postgres://pos%20user@localhost:5433/pos_db"
        );
    }

    #[test]
    fn database_name_cannot_inject_sql() {
        let mut bad = dto("x");
        bad.database = "pos\"; DROP DATABASE x; --".into();
        assert!(validate(&bad).is_err());
        bad.database = "pos_db_2".into();
        assert!(validate(&bad).is_ok());
        bad.host = "local host".into();
        assert!(validate(&bad).is_err());
    }

    #[test]
    fn env_file_keeps_other_settings_and_replaces_the_url() {
        let merged = merge_env_file(
            "SQLX_OFFLINE=false\nDATABASE_URL=postgres://viejo@x/y\nRUST_LOG=info\n\n",
            "postgres://nuevo@localhost/pos_db",
        );
        assert_eq!(
            merged,
            "DATABASE_URL=postgres://nuevo@localhost/pos_db\nSQLX_OFFLINE=false\nRUST_LOG=info\n"
        );
        assert_eq!(
            merge_env_file("", "postgres://a@b/c"),
            "DATABASE_URL=postgres://a@b/c\n"
        );
    }

    #[test]
    fn defaults_fall_back_when_nothing_is_configured() {
        assert_eq!(defaults_from_url(None), ConnectionDefaults::default());
        assert_eq!(
            defaults_from_url(Some("no es una url")),
            ConnectionDefaults::default()
        );
    }

    #[test]
    fn errors_become_plain_messages() {
        let io = sqlx::Error::Io(std::io::Error::from(std::io::ErrorKind::ConnectionRefused));
        let problem = classify(&io, "localhost", 5432, "pos_db");
        assert_eq!(problem.kind, "unreachable");
        assert!(problem.message.contains("localhost:5432"));

        let garbled = sqlx::Error::Protocol("Postgres returned a non-UTF-8 string".into());
        assert_eq!(classify(&garbled, "h", 1, "d").kind, "auth");
    }
}

// =====================================================
// Comandos Tauri
// =====================================================

#[tauri::command]
pub fn db_setup_status() -> DbSetupStatus {
    status()
}

#[tauri::command]
pub async fn db_setup_test(dto: ConnectionDto) -> Result<ConnectionTest, String> {
    test(&dto).await
}

/// Guarda la conexión y reinicia la app para que arranque con ella.
#[tauri::command]
pub async fn db_setup_save(
    app: tauri::AppHandle,
    dto: ConnectionDto,
    create_database: bool,
) -> Result<(), String> {
    use tauri::Manager;
    let config_file = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("No se pudo ubicar la carpeta de configuración: {error}"))?
        .join(".env");
    save(&dto, create_database, config_file).await?;
    // DATABASE_URL de este proceso tiene la conexión vieja; el reinicio lee la nueva.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        app.restart();
    });
    Ok(())
}
