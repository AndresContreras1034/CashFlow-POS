use sqlx::{postgres::PgPoolOptions, Connection, PgConnection, PgPool};
use std::time::{Duration, Instant};

/// Tipo central del pool — se comparte via tauri State<DbPool>
pub type DbPool = PgPool;

/// Inicializa el pool de conexiones y corre las migraciones automáticamente.
/// Se llama una sola vez al arrancar la app en `lib.rs`.
pub async fn init_db() -> Result<DbPool, sqlx::Error> {
    // Leer DATABASE_URL desde .env o variable de entorno del sistema
    let database_url = std::env::var("DATABASE_URL").map_err(|_| {
        sqlx::Error::Configuration(
            "DATABASE_URL no está definida. Crea un archivo .env en src-tauri/".into(),
        )
    })?;

    tracing::info!("Conectando a PostgreSQL...");

    // Sonda previa: expone el error real antes de crear el pool.
    PgConnection::connect(&database_url).await?.close().await?;

    let pool = PgPoolOptions::new()
        .max_connections(10)
        .min_connections(2)
        .acquire_timeout(Duration::from_secs(5))
        .idle_timeout(Duration::from_secs(300))
        // Con los 4 MB por defecto, los reportes grandes ordenan en disco.
        .after_connect(|connection, _| {
            Box::pin(async move {
                sqlx::query("SET work_mem = '32MB'")
                    .execute(connection)
                    .await?;
                Ok(())
            })
        })
        .connect(&database_url)
        .await?;

    tracing::info!(ok = true, "Pool de conexiones creado");

    let migrator = sqlx::migrate!("./migrations");

    // Las migraciones no tienen reversa: antes de aplicar las pendientes sobre
    // una base existente se hace un backup. Si falla, no se migra.
    let pre_backup = match super::pre_migration::backup_if_pending(&pool, &migrator).await {
        Ok(backup) => backup,
        Err(message) => {
            tracing::error!(error = %message, "Backup previo a migrar fallido; no se migra");
            return Err(sqlx::Error::Configuration(
                format!(
                    "No se pudo crear el backup de seguridad previo a actualizar la base de datos, \
                     así que no se aplicó ningún cambio. {message}"
                )
                .into(),
            ));
        }
    };

    tracing::info!("Ejecutando migraciones...");
    migrator.run(&pool).await?;

    tracing::info!(ok = true, "Migraciones aplicadas");

    // Ya con el esquema nuevo: el respaldo previo entra al historial y se copia a la segunda carpeta.
    if let Some(backup) = pre_backup {
        super::pre_migration::register(&pool, &backup).await;
    }

    Ok(pool)
}

/// Foto de salud tomada una vez al arrancar (solo para el panel de desarrollo).
#[derive(Debug, Clone)]
pub struct DbHealth {
    pub database: String,
    /// Texto completo de `version()`; el panel lo acorta.
    pub server_version: String,
    pub latency: Duration,
}

/// Consulta ligera con latencia medida. No toca datos de negocio.
pub async fn probe_health(pool: &DbPool) -> Result<DbHealth, sqlx::Error> {
    let started = Instant::now();
    let (database, server_version): (String, String) =
        sqlx::query_as("SELECT current_database(), version()")
            .fetch_one(pool)
            .await?;
    Ok(DbHealth {
        database,
        server_version,
        latency: started.elapsed(),
    })
}
