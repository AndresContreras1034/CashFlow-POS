//! P1: la verificación del respaldo lee el archivo COMPLETO. Un dump con el cuerpo cortado conserva un
//! índice legible (pasa `pg_restore --list`) pero falla al leer los datos.
//!
//! Usa una base propia creada y borrada por la prueba (necesita pg_dump/pg_restore de la misma versión
//! mayor que el servidor, como `backup_restore`).

use std::time::Duration;

use pos_lib::modules::backup::pg_tools::{self, ConnParams};
use sqlx::{postgres::PgPoolOptions, Connection, PgConnection};

#[tokio::test]
async fn truncated_dump_body_fails_full_read_but_passes_the_index() {
    let _ = dotenvy::dotenv();
    let master_url = std::env::var("DATABASE_URL").expect("DATABASE_URL es obligatoria para este ensayo");
    let database = format!("cf_vfy_{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() % 0xffff_ffff);
    let mut url = url::Url::parse(&master_url).unwrap();
    url.set_path(&format!("/{database}"));
    let live_url = url.to_string();
    let dir = std::env::temp_dir().join(format!("cashflow-vfy-{database}"));
    std::fs::create_dir_all(&dir).unwrap();

    let mut admin = PgConnection::connect(&master_url).await.unwrap();
    sqlx::query(&format!("CREATE DATABASE \"{database}\"")).execute(&mut admin).await.unwrap();
    let pool = PgPoolOptions::new().max_connections(2).connect(&live_url).await.unwrap();
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();
    // Datos suficientes para que el cuerpo del dump ocupe bastante más que el índice.
    sqlx::query("INSERT INTO customers (name) SELECT md5(g::text) || md5((g + 1)::text) || md5((g + 2)::text) || md5((g + 3)::text) FROM generate_series(1, 60000) g")
        .execute(&pool)
        .await
        .unwrap();
    let major: u32 = sqlx::query_scalar::<_, String>("SHOW server_version_num").fetch_one(&pool).await.unwrap()[..2].parse().unwrap();
    pool.close().await;

    let tools = pg_tools::locate(None, major).await.expect("pg_dump/pg_restore del mismo mayor que el servidor");
    let conn = ConnParams::from_database_url(&live_url).unwrap();
    let good = dir.join("bueno.dump");
    pg_tools::dump(&tools, &conn, &good, Duration::from_secs(120)).await.unwrap();
    pg_tools::verify(&tools, &good, Duration::from_secs(120)).await.expect("el dump íntegro pasa ambas lecturas");

    // Cuerpo cortado: se conserva el principio (con el índice) y se pierde el final.
    let bytes = std::fs::read(&good).unwrap();
    let cut = dir.join("cortado.dump");
    std::fs::write(&cut, &bytes[..bytes.len() * 6 / 10]).unwrap();
    let list_only = std::process::Command::new(&tools.pg_restore).arg("--list").arg(&cut).output().unwrap();
    assert!(list_only.status.success(), "el índice de un dump cortado sigue siendo legible: eso es lo que la verificación vieja no veía");
    let error = pg_tools::verify(&tools, &cut, Duration::from_secs(120)).await.expect_err("la lectura completa debe fallar");
    assert!(error.contains("el contenido completo"), "{error}");

    // Bytes dañados en medio del cuerpo.
    let mut damaged = bytes.clone();
    let middle = damaged.len() / 2;
    for byte in &mut damaged[middle..middle + 4096] {
        *byte ^= 0xFF;
    }
    let bad = dir.join("danado.dump");
    std::fs::write(&bad, &damaged).unwrap();
    assert!(pg_tools::verify(&tools, &bad, Duration::from_secs(120)).await.is_err(), "un cuerpo dañado no pasa");

    // Un archivo que no es un dump falla en el índice.
    let junk = dir.join("basura.dump");
    std::fs::write(&junk, b"esto no es un respaldo").unwrap();
    assert!(pg_tools::verify(&tools, &junk, Duration::from_secs(30)).await.unwrap_err().contains("el índice"));

    sqlx::query(&format!("DROP DATABASE IF EXISTS \"{database}\" WITH (FORCE)")).execute(&mut admin).await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}
