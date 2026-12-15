//! Importa la semana demo del celular (jornadas firmadas) por el mismo código
//! que usa el panel: vincula el celular y llama a `import_workday_sales`.
//!
//! Uso: DEMO_DATABASE_URL=... seed_demo_week <Semana-completa_firmada.json> <celular-de-prueba.json>
//! Es idempotente: una jornada ya importada (device_id + export_id) se repite
//! sin duplicar ventas.
use pos_lib::modules::sales::{
    workday_devices::{self, PairDeviceDto},
    workday_import::import_workday_sales,
};
use serde_json::Value;
use sqlx::postgres::PgPoolOptions;
use url::Url;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let week_path = args.next().ok_or("falta el archivo de la semana")?;
    let device_path = args.next().ok_or("falta el archivo del celular")?;
    let database_url = std::env::var("DEMO_DATABASE_URL")?;
    let parsed = Url::parse(&database_url)?;
    if !matches!(parsed.host_str(), Some("localhost" | "127.0.0.1")) {
        return Err("Solo se permite PostgreSQL local.".into());
    }
    println!("Base: {}", parsed.path().trim_start_matches('/'));

    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&database_url)
        .await?;

    let device: Value = serde_json::from_str(&std::fs::read_to_string(device_path)?)?;
    let paired = workday_devices::pair_device(
        &pool,
        PairDeviceDto {
            device_id: device["device_id"].as_str().ok_or("device_id")?.to_string(),
            public_key: device["public_key"].as_str().ok_or("public_key")?.to_string(),
            label: device["label"].as_str().map(str::to_string),
        },
    )
    .await
    .map_err(|e| format!("No se pudo vincular: {e:?}"))?;
    println!("Celular vinculado: {} ({})", paired.device_id, paired.fingerprint);

    let week: Value = serde_json::from_str(&std::fs::read_to_string(week_path)?)?;
    for file in week["workdays"].as_array().ok_or("workdays")? {
        let report = import_workday_sales(&pool, file.clone())
            .await
            .map_err(|e| format!("Jornada rechazada: {e:?}"))?;
        println!(
            "{} importadas={} rechazadas={} omitidas={} repetida={} firmada={}",
            report.export_id,
            report.imported.len(),
            report.rejected.len(),
            report.skipped.len(),
            report.replayed,
            report.signed
        );
    }
    Ok(())
}
