//! Bases temporales de la restauración: nombres, conexión administrativa,
//! creación/borrado y la recuperación al arrancar si una restauración quedó
//! a medias.

use chrono::Utc;
use sqlx::postgres::{PgConnectOptions, PgSslMode};
use sqlx::{Connection, PgConnection, PgPool};
use uuid::Uuid;

use crate::modules::backup::{pg_tools::ConnParams, temp};

pub(super) const MAX_LIVE_NAME_LEN: usize = 26;
pub(super) const STALE_DATABASE_AFTER_SECS: i64 = 60 * 60;

pub(super) fn safe_ident(name: &str) -> Result<String, String> {
    if !name.is_empty()
        && name.len() <= 63
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        Ok(name.to_string())
    } else {
        Err(format!(
            "El nombre de la base «{name}» no es compatible con la restauración \
             (solo letras, números y guion bajo; máximo 63 caracteres)"
        ))
    }
}

pub(super) fn safe_live_ident(name: &str) -> Result<String, String> {
    if name.len() > MAX_LIVE_NAME_LEN {
        return Err(format!(
            "El nombre de la base actual es demasiado largo para crear de forma segura las \
             bases temporales de restauración (máximo {MAX_LIVE_NAME_LEN} caracteres)"
        ));
    }
    safe_ident(name)
}

pub(super) fn temporary_database_name(
    live: &str,
    purpose: &str,
    created_at: i64,
) -> Result<String, String> {
    safe_ident(&format!(
        "{live}_{purpose}_{created_at}_{}",
        &Uuid::new_v4().simple().to_string()[..8]
    ))
}

pub(super) fn temporary_database_created_at(live: &str, name: &str) -> Option<i64> {
    let suffix = name
        .strip_prefix(&format!("{live}_restoring_"))
        .or_else(|| name.strip_prefix(&format!("{live}_verify_")))?;
    let (created_at, identifier) = suffix.split_once('_')?;
    if identifier.len() != 8
        || !identifier
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return None;
    }
    created_at.parse().ok()
}

pub(super) fn legacy_temporary_database(live: &str, name: &str) -> bool {
    if name == format!("{live}_restoring") {
        return true;
    }
    name.strip_prefix(&format!("{live}_verify_"))
        .is_some_and(|identifier| {
            identifier.len() == 8
                && identifier
                    .chars()
                    .all(|character| character.is_ascii_hexdigit())
        })
}

pub(super) fn temporary_database_marker_created_at(marker: Option<&str>) -> Option<i64> {
    marker?
        .strip_prefix("cashflow_temp_created_at=")?
        .parse()
        .ok()
}

pub(super) fn pre_restore_candidate(live: &str, name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(&format!("{live}_pre_restore_")) else {
        return false;
    };
    let parts: Vec<_> = suffix.split('_').collect();
    parts.len() == 3
        && parts[0].len() == 8
        && parts[0].chars().all(|character| character.is_ascii_digit())
        && parts[1].len() == 6
        && parts[1].chars().all(|character| character.is_ascii_digit())
        && parts[2].len() == 8
        && parts[2]
            .chars()
            .all(|character| character.is_ascii_hexdigit())
}

pub(super) async fn recover_missing_live_database(
    admin: &mut PgConnection,
    live: &str,
) -> Result<Option<String>, String> {
    let databases: Vec<String> =
        sqlx::query_scalar("SELECT datname::text FROM pg_database ORDER BY datname")
            .fetch_all(&mut *admin)
            .await
            .map_err(|error| format!("No se pudieron consultar las bases de datos: {error}"))?;
    if databases.iter().any(|name| name == live) {
        return Ok(None);
    }
    let Some(old) = databases
        .iter()
        .filter(|name| pre_restore_candidate(live, name))
        .max()
    else {
        return Ok(None);
    };
    let old = safe_ident(old)?;
    exec(
        admin,
        format!("ALTER DATABASE \"{old}\" RENAME TO \"{live}\""),
    )
    .await
    .map_err(|error| format!("No se pudo recuperar «{live}» desde «{old}»: {error}"))?;
    exec(
        admin,
        format!("ALTER DATABASE \"{live}\" WITH ALLOW_CONNECTIONS true"),
    )
    .await
    .map_err(|error| {
        format!("Se recuperó «{live}», pero no se pudieron habilitar sus conexiones: {error}")
    })?;
    Ok(Some(old))
}

pub(super) async fn cleanup_stale_databases(
    admin: &mut PgConnection,
    live: &str,
) -> Result<Vec<String>, String> {
    let databases: Vec<String> =
        sqlx::query_scalar("SELECT datname::text FROM pg_database ORDER BY datname")
            .fetch_all(&mut *admin)
            .await
            .map_err(|error| format!("No se pudieron consultar las bases temporales: {error}"))?;
    let cutoff = Utc::now().timestamp() - STALE_DATABASE_AFTER_SECS;
    let mut warnings = Vec::new();

    for name in databases {
        if temporary_database_created_at(live, &name).is_none()
            && !legacy_temporary_database(live, &name)
        {
            continue;
        }
        let marker: Option<String> = sqlx::query_scalar(
            "SELECT shobj_description(oid, 'pg_database')
             FROM pg_database WHERE datname = $1",
        )
        .bind(&name)
        .fetch_optional(&mut *admin)
        .await
        .map_err(|error| format!("No se pudo consultar la antigüedad de «{name}»: {error}"))?
        .flatten();
        let created_at = temporary_database_marker_created_at(marker.as_deref());
        let Some(created_at) = created_at else {
            if marker.is_none() && legacy_temporary_database(live, &name) {
                let now = Utc::now().timestamp();
                exec(
                    admin,
                    format!(
                        "COMMENT ON DATABASE \"{}\" IS 'cashflow_temp_created_at={now}'",
                        safe_ident(&name)?
                    ),
                )
                .await
                .map_err(|error| {
                    format!("No se pudo registrar la antigüedad de «{name}»: {error}")
                })?;
                warnings.push(format!(
                    "Se encontró la base temporal antigua «{name}» sin fecha verificable. \
                     Se conservará durante al menos una hora y luego se limpiará si no está en uso."
                ));
                continue;
            }
            tracing::warn!(
                database = %name,
                "Se conservó una base temporal sin marca de creación verificable"
            );
            warnings.push(format!(
                "Se encontró la base temporal «{name}» sin una marca de creación verificable; \
                 se conservó sin eliminarla."
            ));
            continue;
        };
        if created_at > cutoff {
            continue;
        }
        let active: bool = sqlx::query_scalar(
            "SELECT EXISTS(
                SELECT 1 FROM pg_stat_activity
                WHERE datname = $1 AND pid <> pg_backend_pid()
            )",
        )
        .bind(&name)
        .fetch_one(&mut *admin)
        .await
        .map_err(|error| {
            format!("No se pudo comprobar si la base temporal «{name}» está en uso: {error}")
        })?;
        if active {
            continue;
        }
        let name = safe_ident(&name)?;
        exec(
            admin,
            format!("DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)"),
        )
        .await
        .map_err(|error| {
            format!("No se pudo eliminar la base temporal obsoleta «{name}»: {error}")
        })?;
    }
    Ok(warnings)
}

pub async fn recover_startup_state() -> Vec<String> {
    let mut warnings = Vec::new();
    let conn = match ConnParams::from_env() {
        Ok(conn) => conn,
        Err(error) => {
            warnings.push(error);
            return warnings;
        }
    };
    let live = match safe_live_ident(&conn.database) {
        Ok(live) => live,
        Err(error) => {
            warnings.push(error);
            return warnings;
        }
    };

    match open_admin(&conn).await {
        Ok(mut admin) => {
            match recover_missing_live_database(&mut admin, &live).await {
                Ok(Some(old)) => warnings.push(format!(
                    "La base «{live}» no existía. Se recuperó automáticamente desde «{old}»; \
                     verifica tus datos antes de continuar."
                )),
                Ok(None) => {
                    let live_exists: Result<bool, sqlx::Error> = sqlx::query_scalar(
                        "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1)",
                    )
                    .bind(&live)
                    .fetch_one(&mut admin)
                    .await;
                    match live_exists {
                        Ok(true) => {}
                        Ok(false) => warnings.push(format!(
                            "No existe la base «{live}» y no se encontró una base \
                             pre_restore recuperable."
                        )),
                        Err(error) => warnings.push(format!(
                            "No se pudo comprobar si existe la base «{live}»: {error}"
                        )),
                    }
                }
                Err(error) => warnings.push(error),
            }

            match cleanup_stale_databases(&mut admin, &live).await {
                Ok(cleanup_warnings) => warnings.extend(cleanup_warnings),
                Err(error) => warnings.push(error),
            }
        }
        Err(error) => warnings.push(format!(
            "No se pudieron revisar los residuos de restauración: {error}"
        )),
    }

    if let Err(error) = temp::cleanup_stale().await {
        warnings.push(error);
    }
    warnings
}

pub(super) fn options(conn: &ConnParams, database: &str) -> PgConnectOptions {
    let mut opts = PgConnectOptions::new()
        .host(&conn.host)
        .port(conn.port)
        .username(&conn.user)
        .database(database);
    if let Some(password) = &conn.password {
        opts = opts.password(password);
    }
    if let Some(mode) = conn.ssl_mode.as_deref() {
        opts = opts.ssl_mode(match mode {
            "disable" => PgSslMode::Disable,
            "allow" => PgSslMode::Allow,
            "require" => PgSslMode::Require,
            "verify-ca" => PgSslMode::VerifyCa,
            "verify-full" => PgSslMode::VerifyFull,
            _ => PgSslMode::Prefer,
        });
    }
    opts
}

pub(super) async fn open(conn: &ConnParams, database: &str) -> Result<PgConnection, String> {
    PgConnection::connect_with(&options(conn, database))
        .await
        .map_err(|e| format!("No se pudo conectar a la base «{database}»: {e}"))
}

pub(super) async fn open_admin(conn: &ConnParams) -> Result<PgConnection, String> {
    match open(conn, "postgres").await {
        Ok(connection) => Ok(connection),
        Err(postgres_error) => open(conn, "template1").await.map_err(|template_error| {
            format!(
                "No se pudo conectar a una base administrativa de PostgreSQL \
                 (postgres: {postgres_error}; template1: {template_error})"
            )
        }),
    }
}

pub(super) async fn exec(conn: &mut PgConnection, statement: String) -> Result<(), sqlx::Error> {
    sqlx::query(&statement)
        .execute(&mut *conn)
        .await
        .map(|_| ())
}

pub(super) async fn create_scratch(pool: &PgPool, name: &str) -> Result<(), String> {
    let name = safe_ident(name)?;
    sqlx::query(&format!("CREATE DATABASE \"{name}\""))
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|e| {
            format!(
                "No se pudo crear la base temporal «{name}» \
                 (se requiere permiso CREATEDB y que no exista ya): {e}"
            )
        })?;
    let created_at = Utc::now().timestamp();
    if let Err(error) = sqlx::query(&format!(
        "COMMENT ON DATABASE \"{name}\" IS 'cashflow_temp_created_at={created_at}'"
    ))
    .execute(pool)
    .await
    {
        return match drop_scratch(pool, &name).await {
            Ok(()) => Err(format!(
                "No se pudo marcar la base temporal «{name}» para su limpieza segura: {error}"
            )),
            Err(cleanup_error) => Err(format!(
                "No se pudo marcar la base temporal «{name}» ({error}) ni eliminarla \
                 ({cleanup_error})"
            )),
        };
    }
    Ok(())
}

pub(super) async fn drop_scratch(pool: &PgPool, name: &str) -> Result<(), String> {
    let name = safe_ident(name)?;
    sqlx::query(&format!("DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)"))
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(|e| format!("No se pudo eliminar la base temporal «{name}»: {e}"))
}
