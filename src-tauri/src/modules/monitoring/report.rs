use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgPool;
use std::collections::BTreeMap;

pub const REPORT_TYPE: &str = "cashflow-pos-monitoreo";

#[derive(Debug, Clone, Serialize)]
pub struct MonitoringReport {
    pub tipo: &'static str,
    pub version_informe: u32,
    pub enviado: DateTime<Utc>,
    pub instalacion: String,
    pub negocio: String,
    pub version_app: &'static str,
    pub base: DatabaseStatus,
    pub backups: BackupStatus,
    /// Errores registrados en las últimas 24 horas, por módulo. Solo cantidades.
    pub errores_24h: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DatabaseStatus {
    pub incluida: bool,
    pub version_servidor: String,
    pub migracion: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BackupStatus {
    pub automatico: bool,
    pub cifrado: bool,
    pub ultimo_exito: Option<DateTime<Utc>>,
    pub ultimo_fallo: Option<DateTime<Utc>>,
    /// Horas desde el último backup correcto (`None`: nunca hubo uno).
    pub horas_sin_backup: Option<i64>,
}

pub async fn build(pool: &PgPool, embedded: bool) -> Result<MonitoringReport, sqlx::Error> {
    let now = Utc::now();
    let instalacion: String =
        sqlx::query_scalar("SELECT installation_id::TEXT FROM license_state WHERE id = 1")
            .fetch_optional(pool)
            .await?
            .unwrap_or_default();
    let negocio: String = sqlx::query_scalar("SELECT business_name FROM app_settings WHERE id = 1")
        .fetch_one(pool)
        .await?;
    let version_servidor: String = sqlx::query_scalar("SHOW server_version")
        .fetch_one(pool)
        .await?;
    let migracion: Option<i64> =
        sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success")
            .fetch_one(pool)
            .await?;

    let (automatico, cifrado): (bool, bool) =
        sqlx::query_as("SELECT auto_enabled, encrypt_enabled FROM backup_settings WHERE id = 1")
            .fetch_one(pool)
            .await?;
    let (ultimo_exito, ultimo_fallo): (Option<DateTime<Utc>>, Option<DateTime<Utc>>) =
        sqlx::query_as(
            "SELECT MAX(finished_at) FILTER (WHERE status = 'success'),
                    MAX(finished_at) FILTER (WHERE status = 'failed')
             FROM backup_history",
        )
        .fetch_one(pool)
        .await?;

    let errores: Vec<(String, i64)> = sqlx::query_as(
        "SELECT module::TEXT, COUNT(*) FROM audit_events
         WHERE outcome = 'failure' AND created_at > NOW() - INTERVAL '24 hours'
         GROUP BY module ORDER BY module",
    )
    .fetch_all(pool)
    .await?;

    Ok(MonitoringReport {
        tipo: REPORT_TYPE,
        version_informe: 1,
        enviado: now,
        instalacion,
        negocio,
        version_app: env!("CARGO_PKG_VERSION"),
        base: DatabaseStatus {
            incluida: embedded,
            version_servidor,
            migracion,
        },
        backups: BackupStatus {
            automatico,
            cifrado,
            ultimo_exito,
            ultimo_fallo,
            horas_sin_backup: ultimo_exito.map(|at| (now - at).num_hours()),
        },
        errores_24h: errores.into_iter().collect(),
    })
}
