use sqlx::postgres::PgPoolOptions;
use std::path::PathBuf;
use url::Url;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    dotenvy::from_path(manifest_dir.join(".env"))?;

    let database_url = std::env::var("DATABASE_URL")?;
    let parsed = Url::parse(&database_url)?;
    let host = parsed.host_str().unwrap_or_default();
    let database = parsed.path().trim_start_matches('/');
    if !matches!(host, "localhost" | "127.0.0.1" | "::1") || parsed.port().unwrap_or(5432) != 5433 {
        return Err(
            "La carga de referencia solo se permite en PostgreSQL local, puerto 5433.".into(),
        );
    }

    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&database_url)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;

    let existing: (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT
           (SELECT COUNT(*) FROM products),
           (SELECT COUNT(*) FROM customers),
           (SELECT COUNT(*) FROM sales),
           (SELECT COUNT(*) FROM suppliers),
           (SELECT COUNT(*) FROM debts)",
    )
    .fetch_one(&pool)
    .await?;
    if existing != (0, 0, 0, 0, 0) {
        return Err(format!(
            "La base «{database}» ya contiene datos de negocio ({} productos, {} clientes, {} ventas, {} proveedores, {} deudas). Se cancela sin cargar datos.",
            existing.0, existing.1, existing.2, existing.3, existing.4
        )
        .into());
    }

    sqlx::raw_sql(include_str!("../../scripts/seed_local.sql"))
        .execute(&pool)
        .await?;

    let counts: (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT
           (SELECT COUNT(*) FROM products),
           (SELECT COUNT(*) FROM product_variants),
           (SELECT COUNT(*) FROM customers),
           (SELECT COUNT(*) FROM sales),
           (SELECT COUNT(*) FROM suppliers),
           (SELECT COUNT(*) FROM debts)",
    )
    .fetch_one(&pool)
    .await?;
    let minimum_stock: i32 = sqlx::query_scalar("SELECT MIN(stock) FROM product_variants")
        .fetch_one(&pool)
        .await?;
    if counts != (20, 40, 15, 98, 8, 3) || minimum_stock < 0 {
        return Err(format!(
            "La carga no pasó validación: productos={}, variantes={}, clientes={}, ventas={}, proveedores={}, deudas={}, stock mínimo={minimum_stock}.",
            counts.0, counts.1, counts.2, counts.3, counts.4, counts.5
        )
        .into());
    }
    println!(
        "Carga local completada en {database}: {} productos, {} variantes, {} clientes, {} ventas, {} proveedores y {} deudas.",
        counts.0, counts.1, counts.2, counts.3, counts.4, counts.5
    );
    Ok(())
}
