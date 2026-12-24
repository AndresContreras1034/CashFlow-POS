//! Historial de ventas (P4): etiquetas «Editada», devolución y arrepentimiento, y su filtro.
//! Solo lectura: las ventas, los totales y el stock no cambian por listar.

use pos_lib::modules::sales::dto::SaleFilterDto;
use pos_lib::modules::sales::service;
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 100_000;
const DEVICE: &str = "movil-w1";
const AT: &str = "2026-10-12T09:41:07-05:00";

async fn seed(pool: &PgPool) {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas') RETURNING id")
        .bind(category)
        .fetch_one(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
         VALUES ($1, '{}'::jsonb, $2, $3, 1000, TRUE)",
    )
    .bind(product)
    .bind(BARCODE)
    .bind(PRICE)
    .execute(pool)
    .await
    .unwrap();
}

fn sale(id: &str, local: i64, qty: i64) -> Value {
    let total = PRICE * qty;
    json!({
        "id": id, "local_id": local, "invoice": format!("F-{local}"), "visit_id": null, "customer_key": null,
        "created_at": AT, "observations": null, "status": "completed",
        "subtotal": total, "discount": 0, "tax": 0, "total": total,
        "items": [{ "barcode": BARCODE, "name": "Gomitas", "quantity": qty, "unit_price": PRICE,
                    "discount": 0, "tax": 0, "subtotal": total }],
        "payments": [{ "method": "cash", "amount": total }]
    })
}

fn workday(export_id: &str, sales: Vec<Value>, extra: Value) -> Value {
    let mut file = json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-23T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": DEVICE },
        "worker": { "id": "w1", "name": "Andrés" }, "route": null,
        "shift": { "id": format!("shift-{export_id}"), "opened_at": "2026-12-23T09:00:00-05:00",
                   "closed_at": "2026-12-23T17:00:00-05:00", "timezone": "America/Bogota",
                   "start_location": null, "end_location": null, "breaks": [] },
        "cash": null, "customers_registered": [], "visits": [], "sales": sales
    });
    for (key, value) in extra.as_object().cloned().unwrap_or_default() {
        file[key] = value;
    }
    file
}

async fn sale_pk(pool: &PgPool, local: i64) -> i32 {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE device_id = $1 AND source_local_id = $2")
        .bind(DEVICE)
        .bind(local)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn report(pool: &PgPool, n: i64, kind: &str, sale_id: i32, link: &str) {
    sqlx::query(
        "INSERT INTO seller_return_reports
             (report_id, device_id, export_id, worker_id, worker_name, store_name, report_date, reported_at,
              reason_code, kind, sale_id, sale_link)
         VALUES (gen_random_uuid(), $1, $2, 'w1', 'Andrés', 'Tienda', '2026-10-13', NOW(),
                 CASE WHEN $3 = 'regret' THEN 'regret' ELSE 'damaged' END, $3, $4, $5)",
    )
    .bind(DEVICE)
    .bind(format!("exp-r{n}"))
    .bind(kind)
    .bind(sale_id)
    .bind(link)
    .execute(pool)
    .await
    .unwrap();
}

fn filter(mark: Option<&str>) -> SaleFilterDto {
    SaleFilterDto { mark: mark.map(str::to_string), ..Default::default() }
}

#[sqlx::test(migrations = "./migrations")]
async fn history_marks_edited_returned_and_regretted_sales_and_filters_by_them(pool: PgPool) {
    seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("exp-1", (1..=4).map(|n| sale(&format!("sale-{n}"), n, 10)).collect(), json!({})),
    )
    .await
    .unwrap();
    let (edited, returned, regretted, plain) =
        (sale_pk(&pool, 1).await, sale_pk(&pool, 2).await, sale_pk(&pool, 3).await, sale_pk(&pool, 4).await);

    // La venta 1 se edita (10 → 4; período abierto: se aplica sola).
    let total = PRICE * 4;
    let edit = json!({
        "id": "e1", "localId": 1, "baseRevision": 0, "revision": 1, "editedAt": "2026-12-23T08:15:00-05:00",
        "reason": "error", "note": "x", "saleCreatedAt": AT, "saleTotal": PRICE * 10,
        "previous": { "total": PRICE * 10, "discount": 0, "notes": null, "paid": PRICE * 10, "credit": 0, "items": [] },
        "sale": { "observations": null, "subtotal": total, "discount": 0, "tax": 0, "total": total,
                  "items": [{ "barcode": BARCODE, "name": "Gomitas", "quantity": 4, "unit_price": PRICE,
                              "discount": 0, "tax": 0, "subtotal": total }],
                  "payments": [{ "method": "cash", "amount": total, "declared": false }] },
        "credit": null
    });
    import_workday_sales(&pool, workday("exp-2", vec![], json!({ "saleEdits": [edit] }))).await.unwrap();
    // Venta 2: informe de devolución vinculado; venta 3: arrepentimiento vinculado y otro sin vincular.
    report(&pool, 1, "return", returned, "linked").await;
    report(&pool, 2, "regret", regretted, "linked").await;
    report(&pool, 3, "regret", plain, "pending").await;

    let all = service::list_sales(&pool, filter(None)).await.unwrap();
    assert_eq!(all.data.len(), 4);
    let mark = |id: i32| all.marks.iter().find(|m| m.sale_id == id).unwrap();
    assert_eq!(mark(edited).revision, 1);
    assert_eq!((mark(returned).return_reports, mark(returned).regret_reports, mark(returned).revision), (1, 0, 0));
    assert_eq!((mark(regretted).return_reports, mark(regretted).regret_reports), (0, 1));
    assert_eq!(
        (mark(plain).revision, mark(plain).return_reports, mark(plain).regret_reports, mark(plain).money_returns),
        (0, 0, 0, 0),
        "un informe sin vincular no rotula la venta"
    );

    let only = |response: &pos_lib::modules::sales::dto::SaleListResponse| -> Vec<i32> {
        let mut ids: Vec<i32> = response.data.iter().map(|s| s.id).collect();
        ids.sort();
        ids
    };
    let by_edit = service::list_sales(&pool, filter(Some("edited"))).await.unwrap();
    assert_eq!((only(&by_edit), by_edit.total), (vec![edited], 1));
    let by_return = service::list_sales(&pool, filter(Some("returns"))).await.unwrap();
    assert_eq!((only(&by_return), by_return.total), (vec![returned], 1));
    let by_regret = service::list_sales(&pool, filter(Some("regret"))).await.unwrap();
    assert_eq!((only(&by_regret), by_regret.total), (vec![regretted], 1));
    // El total sumado respeta el filtro y el vacío equivale a «todas».
    assert_eq!(by_edit.total_amount, PRICE * 4);
    assert_eq!(service::list_sales(&pool, filter(Some(""))).await.unwrap().total, 4);
    assert!(service::list_sales(&pool, filter(Some("otra"))).await.is_err());

    // Igualdad antes/después (auditoría de escala): el filtro reescrito devuelve EXACTAMENTE las mismas ventas
    // que la consulta original con `CASE`, también con una devolución de dinero confirmada.
    sqlx::query(
        "INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code, total_value, total_tax, total_units, created_by)
         VALUES (gen_random_uuid(), $1, CURRENT_DATE, 'damaged', 500, 0, 1, 't')",
    )
    .bind(plain)
    .execute(&pool)
    .await
    .unwrap();
    for mark in ["edited", "returns", "regret"] {
        let reference: Vec<i32> = sqlx::query_scalar(
            "SELECT id FROM sales WHERE CASE $1::TEXT
               WHEN 'edited' THEN EXISTS (SELECT 1 FROM imported_workday_sales i WHERE i.sale_id = sales.id AND i.revision > 0)
               WHEN 'returns' THEN
                    EXISTS (SELECT 1 FROM seller_return_reports r WHERE r.sale_id = sales.id AND r.sale_link = 'linked' AND r.kind = 'return')
                    OR EXISTS (SELECT 1 FROM sale_returns sr WHERE sr.sale_id = sales.id AND sr.status = 'confirmed')
               WHEN 'regret' THEN EXISTS (SELECT 1 FROM seller_return_reports r WHERE r.sale_id = sales.id AND r.sale_link = 'linked' AND r.kind = 'regret')
               ELSE TRUE END
             ORDER BY id",
        )
        .bind(mark)
        .fetch_all(&pool)
        .await
        .unwrap();
        let now = service::list_sales(&pool, filter(Some(mark))).await.unwrap();
        assert_eq!(only(&now), reference, "filtro «{mark}»");
        assert_eq!(now.total, reference.len() as i64, "total del filtro «{mark}»");
    }
    let by_return = service::list_sales(&pool, filter(Some("returns"))).await.unwrap();
    assert_eq!(only(&by_return), { let mut v = vec![returned, plain]; v.sort(); v }, "informe vinculado + devolución de dinero");
}
