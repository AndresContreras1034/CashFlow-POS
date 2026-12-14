//! Recorrido completo con una jornada firmada del celular: vincular, importar,
//! stock y ventas por vendedor.
//!
//! `jornada-firmada-celular.json` son dos días armados con `buildMobileWorkdays`
//! del celular (rama `vmobile-rutas-comerciales-`, commit 4048e33) y firmados
//! como lo hace su `sign_workday`, con la semilla de prueba `[7; 32]` de su
//! vector en `workday_signing.rs`.

use pos_lib::modules::{
    field_team::service,
    sales::{
        workday_devices::{self, PairDeviceDto},
        workday_import::import_workday_sales,
    },
};
use serde_json::Value;
use sqlx::PgPool;

/// (código, precio, unidades que descuentan las ventas completadas).
const PRODUCTS: [(&str, i64, i32); 3] = [
    ("7700000000012", 5_500, 3),
    ("7700000000043", 4_200, 7),
    ("7700000000067", 2_600, 10),
];
const STOCK: i32 = 100;

fn signed_days() -> Vec<Value> {
    let path = format!(
        "{}/tests/data/jornada-firmada-celular.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let file: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    file["workdays"].as_array().unwrap().clone()
}

async fn seed(pool: &PgPool) {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    for (barcode, price, _) in PRODUCTS {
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
             VALUES ($1, '{}'::jsonb, $2, $3, $4)",
        )
        .bind(product_id)
        .bind(barcode)
        .bind(price)
        .bind(STOCK)
        .execute(pool)
        .await
        .unwrap();
    }
}

async fn assert_stock(pool: &PgPool) {
    for (barcode, _, sold) in PRODUCTS {
        let stock: i32 =
            sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1")
                .bind(barcode)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(stock, STOCK - sold, "{barcode}");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn a_signed_phone_file_is_paired_imported_and_reported(pool: PgPool) {
    seed(&pool).await;
    workday_devices::set_require_signature(&pool, true)
        .await
        .unwrap();
    let days = signed_days();
    assert_eq!(days.len(), 2);

    // Sin vincular no entra, y la vista previa da la huella que muestra el celular.
    let error = import_workday_sales(&pool, days[0].clone())
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("no está vinculado"), "{error}");
    let inspection = workday_devices::inspect(&pool, days[0].clone())
        .await
        .unwrap();
    assert_eq!(
        inspection.fingerprint.as_deref(),
        Some("FE81-2C12-F3AB-4CE6")
    );

    workday_devices::pair_device(
        &pool,
        PairDeviceDto {
            device_id: inspection.device_id.unwrap(),
            public_key: inspection.public_key.unwrap(),
            label: Some("Celular de prueba".into()),
        },
    )
    .await
    .unwrap();

    let mut imported = 0;
    let mut skipped = 0;
    for day in &days {
        let report = import_workday_sales(&pool, day.clone()).await.unwrap();
        assert!(report.signed);
        assert_eq!(report.rejected, vec![], "{}", report.export_id);
        imported += report.imported.len();
        skipped += report.skipped.len();
    }
    assert_eq!((imported, skipped), (3, 1), "la anulada no se importa");
    assert_stock(&pool).await;

    // Cargar el archivo otra vez no duplica ventas ni descuenta dos veces.
    for day in &days {
        let report = import_workday_sales(&pool, day.clone()).await.unwrap();
        assert!(report.replayed);
    }
    assert_stock(&pool).await;

    let date = |text: &str| text.parse().unwrap();
    let board = service::workday_board(&pool, date("2026-12-09"), date("2026-12-10"))
        .await
        .unwrap();
    assert_eq!(board.workdays.len(), 2);
    assert!(board.workdays.iter().all(|workday| workday.complete));

    // El informe cuenta desde hoy; las fechas del archivo son fijas.
    sqlx::query("UPDATE sales SET created_at = NOW()")
        .execute(&pool)
        .await
        .unwrap();
    let report = service::worker_sales(&pool, 1).await.unwrap();
    assert_eq!(report.len(), 1);
    assert_eq!(report[0].worker_id, "w1");
    assert_eq!(report[0].name, "Andrés Ñuste");
    assert_eq!(report[0].sales_count, 3);
    assert_eq!(report[0].total, 44_900 + 26_000);
}
