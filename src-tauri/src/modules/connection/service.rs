use super::models::{ConnectionForm, ConnectionTest, CreateDatabaseForm};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
// Un pool de una conexión en vez de PgConnection: los comandos de Tauri
// necesitan futuros Send y `&mut PgConnection` no lo permite.
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions};
use sqlx::ConnectOptions;
use std::time::Duration;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);

// ---------------------------------------------------------------
// Validación
// ---------------------------------------------------------------

pub fn validate_host(host: &str) -> Result<(), String> {
    let host = host.trim();
    if host.is_empty() {
        return Err("Escribe el servidor (por ejemplo, localhost).".into());
    }
    if host.len() > 253
        || host
            .chars()
            .any(|c| c.is_whitespace() || "/@?#\\".contains(c))
    {
        return Err("El servidor no es válido: usa un nombre como localhost o una IP.".into());
    }
    Ok(())
}

fn validate_port(port: u16) -> Result<(), String> {
    if port == 0 {
        return Err("El puerto no es válido (normalmente es 5432).".into());
    }
    Ok(())
}

/// Nombre de base o usuario: minúsculas, números y guion bajo, como los
/// crea PostgreSQL sin comillas. Evita sorpresas de mayúsculas y comillas.
pub fn validate_identifier(value: &str, what: &str) -> Result<(), String> {
    let mut chars = value.chars();
    let valid_start = chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c == '_');
    let valid_rest = chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
    if !valid_start || !valid_rest || value.len() > 63 {
        return Err(format!(
            "El {what} solo puede tener minúsculas, números y guion bajo, y empezar por una letra (máximo 63)."
        ));
    }
    Ok(())
}

pub fn validate(form: &ConnectionForm) -> Result<(), String> {
    validate_host(&form.host)?;
    validate_port(form.port)?;
    validate_identifier(form.database.trim(), "nombre de la base")?;
    validate_identifier(form.username.trim(), "nombre de usuario")
}

fn non_empty(value: &Option<String>) -> Option<&str> {
    value.as_deref().filter(|v| !v.is_empty())
}

// ---------------------------------------------------------------
// URL y opciones
// ---------------------------------------------------------------

/// DATABASE_URL para el resto del backend; usuario, contraseña y base van
/// codificados para URL (una contraseña con @ o / no rompe nada).
pub fn database_url(form: &ConnectionForm) -> String {
    let encode = |value: &str| utf8_percent_encode(value, NON_ALPHANUMERIC).to_string();
    let host = form.host.trim();
    let host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let credentials = match non_empty(&form.password) {
        Some(password) => format!("{}:{}", encode(form.username.trim()), encode(password)),
        None => encode(form.username.trim()),
    };
    format!(
        "postgres://{credentials}@{host}:{}/{}",
        form.port,
        encode(form.database.trim())
    )
}

fn options(
    host: &str,
    port: u16,
    user: &str,
    password: Option<&str>,
    database: &str,
) -> PgConnectOptions {
    let mut options = PgConnectOptions::new_without_pgpass()
        .host(host.trim())
        .port(port)
        .username(user.trim())
        .database(database.trim())
        .application_name("CashFlow POS (configuración)")
        .disable_statement_logging();
    if let Some(password) = password {
        options = options.password(password);
    }
    options
}

async fn connect(options: &PgConnectOptions, host: &str, port: u16) -> Result<PgPool, String> {
    let connecting = PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(CONNECT_TIMEOUT)
        .connect_with(options.clone());
    match tokio::time::timeout(CONNECT_TIMEOUT, connecting).await {
        Ok(Ok(connection)) => Ok(connection),
        Ok(Err(error)) => Err(humanize(&error, host, port)),
        Err(_) => Err(format!(
            "El servidor {host}:{port} no respondió en {} segundos. Revisa la dirección y el firewall.",
            CONNECT_TIMEOUT.as_secs()
        )),
    }
}

/// Traduce los errores habituales de conexión a instrucciones concretas.
pub fn humanize(error: &sqlx::Error, host: &str, port: u16) -> String {
    if let Some(db) = error.as_database_error() {
        return match db.code().as_deref() {
            Some("28P01") | Some("28000") => {
                "Usuario o contraseña incorrectos para PostgreSQL.".to_string()
            }
            Some("3D000") => {
                "La base de datos no existe. Puedes crearla en la pestaña «Crear base».".to_string()
            }
            Some("53300") => "PostgreSQL no acepta más conexiones en este momento.".to_string(),
            Some("57P03") => {
                "PostgreSQL se está iniciando; espera unos segundos y vuelve a probar.".to_string()
            }
            _ => format!("PostgreSQL rechazó la conexión: {}", db.message()),
        };
    }
    match error {
        sqlx::Error::Io(io) if io.kind() == std::io::ErrorKind::ConnectionRefused => format!(
            "No hay un servidor PostgreSQL en {host}:{port}. Verifica que esté instalado y que el servicio esté iniciado."
        ),
        sqlx::Error::Io(io) => format!("No se pudo llegar a {host}:{port}: {io}"),
        sqlx::Error::Tls(tls) => format!("Error de cifrado (TLS) con el servidor: {tls}"),
        other => format!("No se pudo conectar: {other}"),
    }
}

/// Última migración incluida en esta versión de la app.
pub fn app_schema_version() -> i64 {
    sqlx::migrate!("./migrations")
        .iter()
        .map(|migration| migration.version)
        .max()
        .unwrap_or(0)
}

// ---------------------------------------------------------------
// Probar
// ---------------------------------------------------------------

pub async fn test(form: &ConnectionForm) -> Result<ConnectionTest, String> {
    validate(form)?;
    let options = options(
        &form.host,
        form.port,
        &form.username,
        non_empty(&form.password),
        &form.database,
    );
    let connection = connect(&options, form.host.trim(), form.port).await?;
    let result = inspect(&connection).await;
    connection.close().await;
    let test = result.map_err(|e| humanize(&e, form.host.trim(), form.port))?;

    if let Some(version) = test.schema_version {
        if version > test.app_schema_version {
            return Err(format!(
                "Esa base fue actualizada por una versión más nueva de CashFlow POS (esquema {version}). Actualiza la aplicación antes de conectarla."
            ));
        }
    }
    if test.schema_version.is_none() && !test.can_create {
        return Err(format!(
            "El usuario {} no puede crear tablas en {}. Hazlo propietario de la base o usa «Crear base».",
            form.username.trim(),
            form.database.trim()
        ));
    }
    Ok(test)
}

async fn inspect(connection: &PgPool) -> Result<ConnectionTest, sqlx::Error> {
    let server_version: String = sqlx::query_scalar("SHOW server_version")
        .fetch_one(connection)
        .await?;
    let has_migrations: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL")
            .fetch_one(connection)
            .await?;
    let schema_version = if has_migrations {
        sqlx::query_scalar::<_, Option<i64>>(
            "SELECT MAX(version) FROM _sqlx_migrations WHERE success",
        )
        .fetch_one(connection)
        .await?
    } else {
        None
    };
    let can_create: bool =
        sqlx::query_scalar("SELECT has_schema_privilege(current_user, 'public', 'CREATE')")
            .fetch_one(connection)
            .await?;
    Ok(ConnectionTest {
        server_version,
        schema_version,
        app_schema_version: app_schema_version(),
        can_create,
    })
}

// ---------------------------------------------------------------
// Crear usuario y base con la cuenta de administrador
// ---------------------------------------------------------------

/// Contraseña aleatoria para el usuario de la app: 48 caracteres hex.
/// Nadie necesita escribirla: queda en el Administrador de credenciales.
pub fn generate_password() -> String {
    use argon2::password_hash::rand_core::{OsRng, RngCore};
    let mut bytes = [0u8; 24];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Crea (o reutiliza) el usuario y la base de la app. Devuelve el formulario
/// de conexión listo para guardar, con una contraseña nueva.
pub async fn create_database(form: &CreateDatabaseForm) -> Result<ConnectionForm, String> {
    validate_host(&form.host)?;
    validate_port(form.port)?;
    validate_identifier(form.database.trim(), "nombre de la base")?;
    validate_identifier(form.username.trim(), "nombre de usuario")?;
    if form.admin_username.trim().is_empty() {
        return Err(
            "Escribe el usuario administrador de PostgreSQL (normalmente postgres).".into(),
        );
    }
    let database = form.database.trim();
    let username = form.username.trim();
    if username == form.admin_username.trim() {
        return Err("La aplicación necesita su propio usuario: no uses el administrador.".into());
    }

    let admin = options(
        &form.host,
        form.port,
        &form.admin_username,
        non_empty(&form.admin_password),
        "postgres",
    );
    let connection = connect(&admin, form.host.trim(), form.port).await?;
    let result = provision(&connection, database, username).await;
    connection.close().await;
    let (login, password) = result?;

    Ok(ConnectionForm {
        host: form.host.trim().to_string(),
        port: form.port,
        database: database.to_string(),
        username: login,
        password: Some(password),
        embedded: false,
    })
}

/// Usuario propio para una caja más sobre una base que ya existe: miembro
/// del dueño y trabajando siempre como él (`SET role`), así lo que creen las
/// migraciones sigue siendo del dueño. No cambia la clave de las demás cajas.
pub fn terminal_role_name(owner: &str, suffix: &str) -> String {
    let base: String = owner.chars().take(63 - 1 - suffix.len()).collect();
    format!("{base}_{suffix}")
}

/// Devuelve el usuario con el que debe conectarse esta caja y su clave.
async fn provision(
    connection: &PgPool,
    database: &str,
    username: &str,
) -> Result<(String, String), String> {
    let db_error = |e: sqlx::Error| format!("PostgreSQL rechazó la operación: {e}");

    let (can_role, can_db): (bool, bool) = sqlx::query_as(
        "SELECT rolsuper OR rolcreaterole, rolsuper OR rolcreatedb FROM pg_roles WHERE rolname = current_user",
    )
    .fetch_one(connection)
    .await
    .map_err(db_error)?;
    if !can_role || !can_db {
        return Err("Esa cuenta no puede crear usuarios y bases. Usa el administrador de PostgreSQL (postgres).".into());
    }

    let owner: Option<String> = sqlx::query_scalar(
        "SELECT pg_get_userbyid(datdba)::TEXT FROM pg_database WHERE datname = $1",
    )
    .bind(database)
    .fetch_optional(connection)
    .await
    .map_err(db_error)?;
    if let Some(owner) = &owner {
        if owner != username {
            return Err(format!(
                "La base {database} ya existe y pertenece a {owner}. Elige otro nombre de base."
            ));
        }
    }

    // Los nombres ya pasaron validate_identifier y la contraseña es hex:
    // es seguro escribirlos en el SQL (CREATE ROLE no admite parámetros).
    let password = generate_password();

    if owner.is_some() {
        // Otra caja ya usa esta base: nunca se cambia la clave del dueño.
        // pg_signal_backend: restaurar un backup cierra las conexiones de
        // todas las cajas, y el dueño no puede cerrar las de un usuario del
        // que no es miembro (tampoco se puede, porque sería circular).
        let login = terminal_role_name(username, &generate_password()[..6]);
        sqlx::raw_sql(&format!(
            "CREATE ROLE \"{login}\" WITH LOGIN PASSWORD '{password}' IN ROLE \"{username}\"; \
             ALTER ROLE \"{login}\" SET role = '{username}'; \
             GRANT pg_signal_backend TO \"{username}\""
        ))
        .execute(connection)
        .await
        .map_err(db_error)?;
        tracing::info!(base = database, usuario = %login, "Usuario para una caja más creado");
        return Ok((login, password));
    }

    let role_exists: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1)")
            .bind(username)
            .fetch_one(connection)
            .await
            .map_err(db_error)?;
    let role_sql = if role_exists {
        format!("ALTER ROLE \"{username}\" WITH LOGIN PASSWORD '{password}'")
    } else {
        format!("CREATE ROLE \"{username}\" WITH LOGIN PASSWORD '{password}'")
    };
    sqlx::raw_sql(&role_sql)
        .execute(connection)
        .await
        .map_err(db_error)?;

    if owner.is_none() {
        sqlx::raw_sql(&format!(
            "CREATE DATABASE \"{database}\" OWNER \"{username}\" ENCODING 'UTF8' TEMPLATE template0"
        ))
        .execute(connection)
        .await
        .map_err(db_error)?;
    }
    tracing::info!(
        base = database,
        usuario = username,
        "Base de la aplicación preparada"
    );
    Ok((username.to_string(), password))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(password: Option<&str>) -> ConnectionForm {
        ConnectionForm {
            host: " localhost ".into(),
            port: 5432,
            database: "pos_db".into(),
            username: "cashflow_pos".into(),
            password: password.map(str::to_string),
            embedded: false,
        }
    }

    #[test]
    fn url_encodes_reserved_characters() {
        assert_eq!(
            database_url(&form(Some("p@ss/w:rd#1"))),
            "postgres://cashflow%5Fpos:p%40ss%2Fw%3Ard%231@localhost:5432/pos%5Fdb"
        );
        let parsed = url::Url::parse(&database_url(&form(Some("p@ss/w:rd#1")))).unwrap();
        assert_eq!(parsed.host_str(), Some("localhost"));
        assert_eq!(
            percent_encoding::percent_decode_str(parsed.password().unwrap()).decode_utf8_lossy(),
            "p@ss/w:rd#1"
        );
    }

    #[test]
    fn url_without_password_and_ipv6_host() {
        let mut f = form(Some(""));
        f.host = "::1".into();
        assert_eq!(
            database_url(&f),
            "postgres://cashflow%5Fpos@[::1]:5432/pos%5Fdb"
        );
    }

    #[test]
    fn identifiers_reject_quotes_and_uppercase() {
        assert!(validate_identifier("pos_db", "x").is_ok());
        assert!(validate_identifier("_db2", "x").is_ok());
        for bad in [
            "",
            "Pos",
            "2db",
            "pos-db",
            "pos\"db",
            "pos db",
            &"a".repeat(64),
        ] {
            assert!(validate_identifier(bad, "x").is_err(), "{bad}");
        }
    }

    #[test]
    fn host_rejects_urls_and_spaces() {
        assert!(validate_host("192.168.1.10").is_ok());
        assert!(validate_host("servidor-caja").is_ok());
        for bad in ["", "  ", "a b", "user@host", "host/db", "http://x"] {
            assert!(validate_host(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn terminal_roles_are_valid_identifiers_within_63_chars() {
        assert_eq!(
            terminal_role_name("cashflow_pos", "a1b2c3"),
            "cashflow_pos_a1b2c3"
        );
        let long = terminal_role_name(&"x".repeat(63), "a1b2c3");
        assert_eq!(long.len(), 63);
        assert!(validate_identifier(&long, "x").is_ok());
    }

    #[test]
    fn generated_passwords_are_hex_and_unique() {
        let a = generate_password();
        assert_eq!(a.len(), 48);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, generate_password());
    }

    #[test]
    fn app_schema_version_is_the_latest_migration() {
        assert!(app_schema_version() >= 43);
    }

    #[test]
    fn refused_connection_explains_what_to_check() {
        let error = sqlx::Error::Io(std::io::Error::from(std::io::ErrorKind::ConnectionRefused));
        let message = humanize(&error, "localhost", 5432);
        assert!(message.contains("localhost:5432"));
        assert!(message.contains("servicio"));
    }
}
