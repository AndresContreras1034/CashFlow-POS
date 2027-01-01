//! Contrato con el celular actual: `jornadas-celular-actual.json` son dos envíos armados con la base
//! del celular (rama `movil-dulceria`): contado, «Pagado», transferencia, tarjeta, descuentos, fiados,
//! abonos, ediciones antes y después de enviar, una anulada y una tienda nueva.

use pos_lib::modules::sales::workday_import::{import_workday_sales, inventory_snapshot};
use serde_json::Value;
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn current_phone_workdays_import_and_match_the_phone(pool: PgPool) {
    let path = format!(
        "{}/tests/data/jornadas-celular-actual.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let file: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let category: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
    for (barcode, price) in [("7700000000043", 420_000i64), ("7700000000050", 100_000)] {
        let product: i32 = sqlx::query_scalar(
            "INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id",
        )
        .bind(category)
        .bind(barcode)
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
             VALUES ($1, '{}'::jsonb, $2, $3, 100)",
        )
        .bind(product)
        .bind(barcode)
        .bind(price)
        .execute(&pool)
        .await
        .unwrap();
    }

    for day in file["workdays"].as_array().unwrap() {
        let report = import_workday_sales(&pool, day.clone()).await.unwrap();
        assert_eq!(report.rejected, vec![], "{}", report.export_id);
    }

    // Las existencias quedan igual que en el celular.
    for pair in file["stock"].as_array().unwrap() {
        let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1")
            .bind(pair[0].as_str().unwrap())
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(i64::from(stock), pair[1].as_i64().unwrap(), "{}", pair[0]);
    }
    let paid: Vec<(String, i64)> = sqlx::query_as(
        "SELECT method::text, SUM(amount)::BIGINT FROM sale_payments GROUP BY 1 ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        paid,
        [("card", 100_000), ("cash", 3_950_000), ("transfer", 420_000)]
            .map(|(method, sum)| (method.to_string(), sum))
    );
    let abonos: i64 = sqlx::query_scalar("SELECT SUM(amount)::BIGINT FROM fiado_payments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(abonos, 800_000);
    let located: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM customers WHERE latitude IS NOT NULL AND longitude IS NOT NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(located, 1, "la tienda nueva llega con su ubicación");

    // El inventario dice qué cliente es la tienda del celular, aunque la oficina le cambie el nombre.
    sqlx::query("UPDATE customers SET name = 'Otro nombre'").execute(&pool).await.unwrap();
    let snapshot = serde_json::to_value(inventory_snapshot(&pool).await.unwrap()).unwrap();
    let links = snapshot["store_links"].as_array().unwrap();
    assert_eq!(links.len(), 1, "{links:?}");
    assert!(links[0]["local_id"].as_str().unwrap().starts_with("store-"));
    assert!(links[0]["customer_id"].as_i64().is_some());
}
