//! Compatibilidad con la app del celular: las jornadas de `tests/data` son
//! exportaciones reales del celular (rama `vmobile-rutas-comerciales-`, ver su
//! `docs/TRASPASO-JORNADAS-PC.md`). Si un cambio en el PC rompe el contrato
//! WorkdayExport v1, esta prueba falla en la CI.

use std::collections::BTreeSet;

use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::Value;
use sqlx::PgPool;

const PRODUCTS: [(&str, i64); 6] = [
    ("7700000000012", 5_500),
    ("7700000000029", 2_800),
    ("7700000000036", 1_800),
    ("7700000000043", 4_200),
    ("7700000000050", 4_800),
    ("7700000000067", 2_600),
];

fn load(name: &str) -> Value {
    let path = format!("{}/tests/data/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

async fn seed(pool: &PgPool, files: &[&Value]) {
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 1900 WHERE id = 1")
        .execute(pool)
        .await
        .unwrap();
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    for (barcode, price) in PRODUCTS {
        let product_id: i32 = sqlx::query_scalar(
            "INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id",
        )
        .bind(category_id)
        .bind(format!("Producto {barcode}"))
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
             VALUES ($1, '{}'::jsonb, $2, $3, 1000)",
        )
        .bind(product_id)
        .bind(barcode)
        .bind(price)
        .execute(pool)
        .await
        .unwrap();
    }
    // Clientes con documento que aparecen en las ventas.
    let documents: BTreeSet<String> = files
        .iter()
        .flat_map(|file| file["sales"].as_array().unwrap().iter())
        .filter_map(|sale| sale["customer_key"].as_str())
        .filter(|key| key.starts_with("NIT:"))
        .map(str::to_string)
        .collect();
    for key in documents {
        let (kind, number) = key.split_once(':').unwrap();
        sqlx::query(
            "INSERT INTO customers (name, document_type, document_number) VALUES ($1, $2, $3)",
        )
        .bind(format!("Tienda {number}"))
        .bind(kind)
        .bind(number)
        .execute(pool)
        .await
        .unwrap();
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn phone_workdays_import_without_rejections(pool: PgPool) {
    let laura = load("jornada-laura.json");
    let andres = load("jornada-andres.json");
    seed(&pool, &[&laura, &andres]).await;

    for file in [laura, andres] {
        let expected = file["sales"].as_array().unwrap().len();
        let report = import_workday_sales(&pool, file).await.unwrap();
        assert_eq!(report.rejected, vec![], "{}", report.export_id);
        assert_eq!(report.imported.len(), expected, "{}", report.export_id);
    }
    let (sales, tax): (i64, i64) =
        sqlx::query_as("SELECT COUNT(*), COALESCE(SUM(tax), 0)::BIGINT FROM sales")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(sales, 28);
    assert!(tax > 0, "el servidor calcula el IVA incluido");
}
