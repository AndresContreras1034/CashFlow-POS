//! Recepción de una jornada tal como la genera el celular.
//! Cada test usa una base temporal con las migraciones del repositorio.

use pos_lib::modules::{
    field_team::service::workday_board,
    sales::{
        workday_devices::{revoke_device, set_require_signature},
        workday_import::{
            dismiss_sale, import_workday_sales, inventory_snapshot, list_pending_sales,
            retry_import,
        },
    },
};
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;

async fn seed(pool: &PgPool, stock: i32) -> i32 {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu 80 g') RETURNING id",
    )
    .bind(category_id)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, $2, $3, $4) RETURNING id",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Una tienda nueva (sin documento), una venta de 2 unidades sin IVA calculado.
fn workday() -> Value {
    let total = PRICE * 2;
    json!({
        "schema_version": 1,
        "export_id": "exp-shift-w1-20261209-1",
        "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": "shift-w1-20261209-1",
            "opened_at": "2026-12-09T09:00:00-05:00",
            "closed_at": "2026-12-09T09:01:00-05:00",
            "timezone": "America/Bogota",
            "start_location": null,
            "end_location": null,
            "breaks": []
        },
        "cash": null,
        "customers_registered": [{
            "key": "local:store-1",
            "registered_at": "2026-12-09T09:00:00-05:00",
            "name": "Tienda La Esquina",
            "document_type": null,
            "document_number": null,
            "phone": null,
            "email": null,
            "address": "Calle 4",
            "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 },
            "created_by_worker_id": "w1"
        }],
        "visits": [{
            "id": "visit-1",
            "sequence": 1,
            "planned_stop": null,
            "customer_key": "local:store-1",
            "customer_name": "Tienda La Esquina",
            "arrived_at": "2026-12-09T09:00:00-05:00",
            "departed_at": null,
            "checkin_method": "manual",
            "location": null,
            "outcome": "invoiced",
            "no_sale_reason": null,
            "notes": null
        }],
        "sales": [{
            "id": "sale-1",
            "invoice": "W1-1",
            "visit_id": "visit-1",
            "customer_key": "local:store-1",
            "created_at": "2026-12-09T09:00:00-05:00",
            "observations": null,
            "status": "completed",
            "subtotal": total,
            "discount": 0,
            "tax": 0,
            "total": total,
            "items": [{
                "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": 2,
                "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
            }],
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn mobile_workday_creates_store_visit_and_sale_once(pool: PgPool) {
    let variant_id = seed(&pool, 10).await;
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 1900 WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();

    let report = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 1);

    let (customer, address, total, tax): (String, String, i64, i64) = sqlx::query_as(
        "SELECT c.name, c.address, s.total, s.tax
         FROM sales s JOIN customers c ON c.id = s.customer_id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(customer, "Tienda La Esquina");
    assert_eq!(address, "Calle 4, La Mesa");
    assert_eq!(total, 840_000);
    assert!(tax > 0, "el IVA incluido se calcula en el administrador");
    assert_eq!(count(&pool, "workday_visits").await, 1);

    let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stock, 8);

    let again = import_workday_sales(&pool, workday()).await.unwrap();
    assert!(again.replayed);
    assert_eq!(count(&pool, "sales").await, 1);
    assert_eq!(count(&pool, "customers").await, 1);

    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.applied_shift_ids, vec!["shift-w1-20261209-1"]);
    assert_eq!(snapshot.products.len(), 1);
    assert_eq!(snapshot.products[0].barcode, BARCODE);
    assert_eq!(snapshot.products[0].price, PRICE);
    assert_eq!(snapshot.products[0].stock, 8);
}

/// Sin código de barras el producto igual viaja al celular: con su SKU como código, o con
/// su id si tampoco tiene SKU. Antes se excluía y el celular recibía el inventario vacío.
#[sqlx::test(migrations = "./migrations")]
async fn variants_without_barcode_travel_with_sku_or_id(pool: PgPool) {
    let with_barcode = seed(&pool, 5).await;
    let product_id: i32 = sqlx::query_scalar("SELECT product_id FROM product_variants WHERE id = $1")
        .bind(with_barcode)
        .fetch_one(&pool)
        .await
        .unwrap();
    let sku_variant: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, sku, price, stock)
         VALUES ($1, '{\"t\":\"sku\"}'::jsonb, '  0325 ', 1000, 3) RETURNING id",
    )
    .bind(product_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let bare_variant: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, stock)
         VALUES ($1, '{\"t\":\"nada\"}'::jsonb, 2000, 4) RETURNING id",
    )
    .bind(product_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    let snapshot = inventory_snapshot(&pool).await.unwrap();
    let codes: Vec<&str> = snapshot.products.iter().map(|p| p.barcode.as_str()).collect();
    assert_eq!(snapshot.products.len(), 3, "{codes:?}");
    assert!(codes.contains(&BARCODE));
    assert!(codes.contains(&"0325"), "el SKU va sin espacios: {codes:?}");
    assert!(codes.contains(&bare_variant.to_string().as_str()), "sin SKU, el id: {codes:?}");
    assert_eq!(snapshot.skipped_without_barcode, 0);
    let _ = sku_variant;
}

/// Cambia el código de la variante para que la venta quede pendiente.
async fn set_barcode(pool: &PgPool, variant_id: i32, barcode: &str) {
    sqlx::query("UPDATE product_variants SET barcode = $2 WHERE id = $1")
        .bind(variant_id)
        .bind(barcode)
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn rejected_sale_can_be_retried_after_fixing_the_product(pool: PgPool) {
    let variant_id = seed(&pool, 5).await;
    set_barcode(&pool, variant_id, "otro").await;

    let first = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(first.imported.len(), 0);
    assert_eq!(first.rejected.len(), 1);
    // La jornada llegó, pero esa venta no se descontó: el celular la sigue restando.
    let partial = inventory_snapshot(&pool).await.unwrap();
    assert!(partial.applied_shift_ids.is_empty());
    assert_eq!(partial.partial_shift_ids, vec!["shift-w1-20261209-1"]);
    assert_eq!(
        partial.unapplied_sale_ids,
        vec![first.rejected[0].source_sale_id.clone()]
    );

    set_barcode(&pool, variant_id, BARCODE).await;
    let second = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(second.rejected, vec![]);
    assert_eq!(second.imported.len(), 1);
    assert_eq!(count(&pool, "sales").await, 1);
    assert_eq!(count(&pool, "workday_visits").await, 1);
    assert!(inventory_snapshot(&pool)
        .await
        .unwrap()
        .unapplied_sale_ids
        .is_empty());
}

// ---------------------------------------------------------------------------
// Contrato acordado con la app del celular (docs/TRASPASO-JORNADAS-PC.md en
// vmobile-rutas-comerciales-): IVA informativo, tiendas de ruta sin cliente,
// anuladas omitidas y rechazos reintentables.
// ---------------------------------------------------------------------------

fn with_sale(mut file: Value, sale: Value) -> Value {
    file["sales"] = json!([sale]);
    file
}

fn sale(id: &str, customer_key: Option<&str>, quantity: i64, discount: i64, tax: i64) -> Value {
    let gross = PRICE * quantity;
    let total = gross - discount;
    json!({
        "id": id, "invoice": format!("W1-{id}"), "visit_id": null,
        "customer_key": customer_key, "created_at": "2026-12-09T09:00:00-05:00",
        "observations": null, "status": "completed",
        "subtotal": gross, "discount": discount, "tax": tax, "total": total,
        "items": [{
            "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": quantity,
            "unit_price": PRICE, "discount": discount, "tax": tax, "subtotal": total
        }],
        "payments": [{ "method": "cash", "amount": total }]
    })
}

async fn use_default_vat(pool: &PgPool) {
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 1900 WHERE id = 1")
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn phone_sale_with_line_discount_imports_with_default_vat(pool: PgPool) {
    seed(&pool, 10).await;
    use_default_vat(&pool).await;
    // El celular manda un IVA que no coincide con el del servidor: es informativo.
    let file = with_sale(workday(), sale("sale-vat", None, 2, 1_000, 123));

    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    let (tax, items_tax): (i64, i64) = sqlx::query_as(
        "SELECT s.tax, (SELECT SUM(tax)::BIGINT FROM sale_items WHERE sale_id = s.id) FROM sales s",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(tax > 0 && tax != 123, "el servidor calcula el IVA incluido");
    assert_eq!(items_tax, tax);
}

#[sqlx::test(migrations = "./migrations")]
async fn negative_tax_is_a_permanent_rejection(pool: PgPool) {
    seed(&pool, 10).await;
    let mut bad = sale("sale-neg", None, 1, 0, 0);
    bad["tax"] = json!(-1);
    let file = with_sale(workday(), bad);

    let first = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!(first.rejected.len(), 1);
    assert!(!first.rejected[0].retryable);
    // Reimportar no cambia nada: se repite el resultado.
    let again = import_workday_sales(&pool, file).await.unwrap();
    assert!(again.replayed);
}

#[sqlx::test(migrations = "./migrations")]
async fn sales_at_route_stores_import_without_customer(pool: PgPool) {
    seed(&pool, 10).await;
    let mut file = workday();
    // Tienda creada en el celular (`local:`, ya registrada en el archivo y vinculada como cliente) o `TDA:` sin
    // número: entran sin cliente. (`TDA:<id>` inexistente ya no: H-18, ver la prueba siguiente.)
    file["sales"] = json!([
        sale("sale-tda", Some("TDA:sin-numero"), 1, 0, 0),
        sale("sale-local", Some("local:store-1"), 1, 0, 0),
    ]);

    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 2);
    let without_customer: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sales WHERE customer_id IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(without_customer, 1, "solo la tienda TDA: sin número entra sin cliente");
}

#[sqlx::test(migrations = "./migrations")]
async fn route_store_whose_customer_is_missing_is_retryable_with_a_limit(pool: PgPool) {
    // H-18: `TDA:<id>` inexistente → la venta NO entra sin cliente en silencio: queda por resolver (reintentable),
    // con tope de intentos; agotado, deja de reintentarse pero sigue visible en «Ventas por resolver».
    seed(&pool, 10).await;
    let mut file = workday();
    file["sales"] = json!([sale("sale-tda", Some("TDA:42"), 1, 0, 0), sale("sale-local", Some("local:store-1"), 1, 0, 0)]);

    let first = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!(first.imported.len(), 1, "{first:?}");
    assert_eq!(first.rejected.len(), 1);
    assert!(first.rejected[0].retryable && first.rejected[0].attempts == 1, "{:?}", first.rejected);
    assert!(first.rejected[0].reason.contains("TDA:42"));
    let pending = list_pending_sales(&pool).await.unwrap();
    assert_eq!(pending.len(), 1, "visible en «Ventas por resolver»");
    assert!(pending[0].retryable);

    // Reintentos mientras el cliente siga sin existir: 2, 3, 4 reintentables; el 5.º agota el tope.
    for attempt in 2..=4 {
        let again = import_workday_sales(&pool, file.clone()).await.unwrap();
        assert!(!again.replayed);
        assert_eq!((again.rejected[0].attempts, again.rejected[0].retryable), (attempt, true), "{:?}", again.rejected);
        assert_eq!(again.imported.len(), 1, "la venta ya importada no se duplica");
    }
    let last = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!((last.rejected[0].attempts, last.rejected[0].retryable), (5, false), "{:?}", last.rejected);
    assert!(last.rejected[0].reason.contains("descarta"), "{:?}", last.rejected);
    assert_eq!(list_pending_sales(&pool).await.unwrap().len(), 1, "sigue visible");
    // Agotado el tope, el archivo ya no se reprocesa.
    assert!(import_workday_sales(&pool, file).await.unwrap().replayed);
    let sales: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales").fetch_one(&pool).await.unwrap();
    assert_eq!(sales, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn missing_route_customer_is_picked_up_once_it_exists(pool: PgPool) {
    seed(&pool, 10).await;
    let mut file = workday();
    file["sales"] = json!([sale("sale-tda", Some("TDA:42"), 1, 0, 0)]);
    let first = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!((first.imported.len(), first.rejected.len()), (0, 1));
    sqlx::query("INSERT INTO customers (id, name) VALUES (42, 'La Esquina')").execute(&pool).await.unwrap();
    let retry = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!((retry.imported.len(), retry.rejected.len()), (1, 0), "{retry:?}");
    let customer: Option<i32> = sqlx::query_scalar("SELECT customer_id FROM sales").fetch_one(&pool).await.unwrap();
    assert_eq!(customer, Some(42));
}

#[sqlx::test(migrations = "./migrations")]
async fn applied_shift_ids_only_list_the_recent_window_and_add_a_watermark(pool: PgPool) {
    // H-09/R-03 (aditivo): sin jornadas viejas el archivo queda igual que antes (sin `applied_before`); con jornadas
    // de más de 120 días salen de la lista y la marca avisa que lo anterior a esa fecha ya está aplicado.
    seed(&pool, 10).await;
    let file = workday();
    let imported = import_workday_sales(&pool, file).await.unwrap();
    assert!(imported.rejected.is_empty());
    let fresh = inventory_snapshot(&pool).await.unwrap();
    assert_eq!(fresh.applied_shift_ids.len(), 1);
    assert_eq!(fresh.applied_before, None);
    assert!(serde_json::to_value(&fresh).unwrap().get("applied_before").is_none(), "formato idéntico al anterior");

    sqlx::query("UPDATE workday_sales_imports SET created_at = NOW() - INTERVAL '200 days'").execute(&pool).await.unwrap();
    let old = inventory_snapshot(&pool).await.unwrap();
    assert!(old.applied_shift_ids.is_empty(), "{:?}", old.applied_shift_ids);
    let mark = old.applied_before.expect("marca de agua");
    assert_eq!(mark.len(), 10, "{mark}");
}

#[sqlx::test(migrations = "./migrations")]
async fn unknown_document_customer_is_still_rejected(pool: PgPool) {
    seed(&pool, 10).await;
    let file = with_sale(workday(), sale("sale-nit", Some("NIT:900123456"), 1, 0, 0));

    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.imported.len(), 0);
    assert_eq!(report.rejected.len(), 1);
    assert!(
        report.rejected[0].retryable,
        "se arregla creando el cliente"
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn sale_voided_on_the_phone_is_skipped_not_rejected(pool: PgPool) {
    seed(&pool, 10).await;
    let mut voided = sale("sale-void", None, 1, 0, 0);
    voided["status"] = json!("cancelled");
    let mut file = workday();
    file["sales"] = json!([voided, sale("sale-ok", None, 1, 0, 0)]);

    let report = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 1);
    assert_eq!(report.skipped.len(), 1);
    assert_eq!(report.skipped[0].source_sale_id, "sale-void");
    assert!(import_workday_sales(&pool, file).await.unwrap().replayed);
}

#[sqlx::test(migrations = "./migrations")]
async fn unknown_product_is_a_retryable_rejection(pool: PgPool) {
    let report = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(report.rejected.len(), 1);
    assert!(report.rejected[0].retryable);
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_sale_data_is_a_permanent_rejection(pool: PgPool) {
    seed(&pool, 10).await;
    let mut bad = sale("sale-bad", None, 1, 0, 0);
    bad["total"] = json!(1);
    let report = import_workday_sales(&pool, with_sale(workday(), bad))
        .await
        .unwrap();
    assert_eq!(report.rejected.len(), 1);
    assert!(!report.rejected[0].retryable);
}

// ---------------------------------------------------------------------------
// Venta sin existencias desde el celular (con confirmación del vendedor) y la
// marca «Confirmada por el PC», que sale de `applied_shift_ids`.
// ---------------------------------------------------------------------------

/// Otra jornada del mismo celular con una sola venta de `quantity` unidades.
fn another_shift(number: u32, quantity: i64) -> Value {
    let mut file = with_sale(workday(), sale(&format!("s{number}"), None, quantity, 0, 0));
    file["export_id"] = json!(format!("exp-{number}"));
    file["shift"]["id"] = json!(format!("shift-{number}"));
    file
}

async fn stock_and_confirmed(pool: &PgPool) -> (i32, Vec<String>) {
    let snapshot = inventory_snapshot(pool).await.unwrap();
    (snapshot.products[0].stock, snapshot.applied_shift_ids)
}

#[sqlx::test(migrations = "./migrations")]
async fn route_sales_enter_without_stock_and_leave_it_negative(pool: PgPool) {
    use_default_vat(&pool).await;
    let variant_id = seed(&pool, 1).await;
    // Las variantes nuevas permiten negativos por defecto (migración 052).
    sqlx::query("UPDATE product_variants SET allow_negative = FALSE WHERE id = $1")
        .bind(variant_id)
        .execute(&pool)
        .await
        .unwrap();

    // La variante no permite negativos, pero la venta de ruta ya ocurrió.
    let report = import_workday_sales(&pool, another_shift(1, 3))
        .await
        .unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 1);
    assert_eq!(report.negative_stock.len(), 1);
    assert_eq!(report.negative_stock[0].stock, -2);
    assert_eq!(
        stock_and_confirmed(&pool).await,
        (-2, vec!["shift-1".to_string()])
    );
    let movement: (i32, i32, i32) = sqlx::query_as(
        "SELECT quantity, stock_before, stock_after FROM inventory_movements
         WHERE variant_id = $1 ORDER BY id DESC LIMIT 1",
    )
    .bind(variant_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(movement, (3, 1, -2));

    // El resto de salidas sigue sin poder bajar de cero.
    let set_stock = |value: i32| {
        sqlx::query("UPDATE product_variants SET stock = $2 WHERE id = $1")
            .bind(variant_id)
            .bind(value)
            .execute(&pool)
    };
    assert!(set_stock(-3).await.is_err());
    // Una entrada que aún no alcanza y editar la variante sí se permiten.
    set_stock(-1).await.unwrap();
    sqlx::query("UPDATE product_variants SET price = price + 1, stock = stock WHERE id = $1")
        .bind(variant_id)
        .execute(&pool)
        .await
        .unwrap();
    set_stock(5).await.unwrap();
    assert!(set_stock(-1).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn a_shift_with_any_sale_left_out_is_not_confirmed(pool: PgPool) {
    use_default_vat(&pool).await;
    seed(&pool, 10).await;
    let mut file = another_shift(1, 1);
    let mut invalid = sale("s2", None, 1, 0, 0);
    invalid["total"] = json!(1);
    file["sales"].as_array_mut().unwrap().push(invalid);

    // Un rechazo definitivo (dato inválido) también deja la venta por fuera.
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.imported.len(), 1);
    assert!(!report.rejected[0].retryable);
    assert_eq!(stock_and_confirmed(&pool).await, (9, vec![]));
}

// ---------------------------------------------------------------------------
// La misma venta con otro id: se restaura en el celular un respaldo anterior
// al cierre y se vuelve a cerrar. La jornada, el id y la factura llevan la
// hora del cierre; la hora de la venta, el número local y el contenido no.
// ---------------------------------------------------------------------------

/// Cierre hecho a la hora `stamp` con las ventas locales `(id, hora, cantidad)`.
fn closing(stamp: &str, sales: &[(u32, &str, i64)]) -> Value {
    let shift = format!("shift-w1-20261209-{stamp}");
    let mut file = workday();
    file["export_id"] = json!(format!("exp-{shift}"));
    file["shift"]["id"] = json!(shift);
    file["sales"] = sales
        .iter()
        .map(|(local, time, quantity)| {
            let mut sale = sale("x", None, *quantity, 0, 0);
            sale["id"] = json!(format!("sale-{shift}-{local}"));
            sale["invoice"] = json!(format!("W1-20261209-{stamp}-{local}"));
            sale["created_at"] = json!(format!("2026-12-09T{time}-05:00"));
            sale
        })
        .collect();
    file
}

#[sqlx::test(migrations = "./migrations")]
async fn closing_again_after_a_restore_does_not_duplicate_sales(pool: PgPool) {
    use_default_vat(&pool).await;
    seed(&pool, 20).await;
    let first = closing("20261209170000", &[(1, "10:00:00", 2)]);
    import_workday_sales(&pool, first).await.unwrap();

    // Mismo número local y contenido, otro cierre; además, dos ventas reales:
    // otra hora y otro número a la misma hora.
    let again = closing(
        "20261209190000",
        &[(1, "10:00:00", 2), (2, "10:00:00", 2), (3, "11:00:00", 2)],
    );
    let report = import_workday_sales(&pool, again).await.unwrap();

    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 2);
    assert_eq!(report.skipped.len(), 1);
    assert!(report.skipped[0].reason.starts_with("Ya recibida"));
    assert_eq!(count(&pool, "sales").await, 3);
    let (stock, confirmed) = stock_and_confirmed(&pool).await;
    assert_eq!(stock, 14);
    assert_eq!(confirmed.len(), 2, "las dos jornadas quedan confirmadas");

    // El número local se reutiliza para una venta distinta: entra.
    let other = closing("20261209200000", &[(1, "10:00:00", 3)]);
    assert_eq!(
        import_workday_sales(&pool, other)
            .await
            .unwrap()
            .imported
            .len(),
        1
    );
}

// ---------------------------------------------------------------------------
// «Ventas por resolver»: reintentar sin el archivo o descartar con motivo.
// ---------------------------------------------------------------------------

/// Una venta que entra, una que espera un producto y una con datos inválidos.
fn mixed_shift() -> Value {
    let mut file = another_shift(1, 2);
    let mut unknown = sale("sin-producto", None, 1, 0, 0);
    unknown["items"][0]["barcode"] = json!("999");
    let mut invalid = sale("invalida", None, 1, 0, 0);
    invalid["total"] = json!(1);
    let sales = file["sales"].as_array_mut().unwrap();
    sales.push(unknown);
    sales.push(invalid);
    file
}

#[sqlx::test(migrations = "./migrations")]
async fn pending_sales_are_retried_or_dismissed_and_the_shift_gets_confirmed(pool: PgPool) {
    use_default_vat(&pool).await;
    let variant_id = seed(&pool, 10).await;
    import_workday_sales(&pool, mixed_shift()).await.unwrap();

    let pending = list_pending_sales(&pool).await.unwrap();
    assert_eq!(pending.len(), 2);
    assert_eq!(pending[0].source_sale_id, "sin-producto");
    assert!(pending[0].retryable && !pending[1].retryable);
    assert_eq!(pending[0].total, Some(PRICE));
    assert_eq!(pending[0].items, vec!["Gomitas Trululu 80 g × 1"]);
    let (device, export) = (pending[0].device_id.clone(), pending[0].export_id.clone());

    // Si ahora se exige firma, un archivo sin firmar no se puede reintentar.
    set_require_signature(&pool, true).await.unwrap();
    assert!(retry_import(&pool, &device, &export).await.is_err());
    assert_eq!(count(&pool, "sales").await, 1);
    set_require_signature(&pool, false).await.unwrap();

    // Reintentar usa el archivo guardado.
    let report = retry_import(&pool, &device, &export).await.unwrap();
    assert_eq!(report.rejected.len(), 2);
    assert_eq!(count(&pool, "sales").await, 1);
    set_barcode(&pool, variant_id, "999").await;
    let report = retry_import(&pool, &device, &export).await.unwrap();
    assert_eq!(report.imported.len(), 2);
    set_barcode(&pool, variant_id, BARCODE).await;
    assert_eq!(stock_and_confirmed(&pool).await, (7, vec![]));

    // Descartar exige motivo, no descuenta y confirma la jornada.
    assert!(dismiss_sale(&pool, &device, &export, "invalida", "  ")
        .await
        .is_err());
    dismiss_sale(&pool, &device, &export, "invalida", "Se cobró dos veces")
        .await
        .unwrap();
    assert!(
        dismiss_sale(&pool, &device, &export, "invalida", "otra vez")
            .await
            .is_err()
    );
    assert!(list_pending_sales(&pool).await.unwrap().is_empty());
    // El celular toma estas existencias y ya no resta ninguna venta de la jornada.
    assert_eq!(
        stock_and_confirmed(&pool).await,
        (7, vec!["shift-1".to_string()])
    );
    assert_eq!(count(&pool, "workday_sale_dismissals").await, 1);
    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'dismiss_mobile_sale'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 1);

    // La descartada sale del panel; la jornada guardada no se toca.
    let day = "2026-12-09".parse().unwrap();
    let board = workday_board(&pool, day, day).await.unwrap();
    assert_eq!(
        board.workdays[0].payload["sales"].as_array().unwrap().len(),
        2
    );
    let stored: i32 = sqlx::query_scalar(
        "SELECT jsonb_array_length(payload -> 'sales') FROM workday_sales_imports",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, 3);

    // Cargar el archivo otra vez no la recupera.
    assert!(
        import_workday_sales(&pool, mixed_shift())
            .await
            .unwrap()
            .replayed
    );
    assert_eq!(count(&pool, "sales").await, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_repeated_closing_is_not_counted_twice_in_the_board(pool: PgPool) {
    use_default_vat(&pool).await;
    seed(&pool, 20).await;
    for stamp in ["20261209170000", "20261209190000"] {
        let mut file = closing(stamp, &[(1, "10:00:00", 2)]);
        file["visits"][0]["id"] = json!(format!("visit-{stamp}"));
        import_workday_sales(&pool, file).await.unwrap();
    }
    let day = "2026-12-09".parse().unwrap();
    let board = workday_board(&pool, day, day).await.unwrap();
    let total = |key: &str| {
        board
            .workdays
            .iter()
            .map(|workday| workday.payload[key].as_array().unwrap().len())
            .sum::<usize>()
    };
    assert_eq!(total("sales"), 1);
    assert_eq!(total("visits"), 1);
}

async fn audited_skips(pool: &PgPool) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'skip_duplicate_mobile_sale'",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Cierre con ventas que quedan pendientes: un producto que falta (id 1) y un
/// total dañado (id 2).
fn broken_closing(stamp: &str) -> Value {
    let mut file = closing(stamp, &[(1, "10:00:00", 1), (2, "10:05:00", 2)]);
    file["sales"][0]["items"][0]["barcode"] = json!("999");
    file["sales"][1]["total"] = json!("dañado");
    file
}

#[sqlx::test(migrations = "./migrations")]
async fn a_dismissed_sale_stays_dismissed_after_closing_again(pool: PgPool) {
    use_default_vat(&pool).await;
    let variant_id = seed(&pool, 20).await;
    import_workday_sales(&pool, broken_closing("20261209170000"))
        .await
        .unwrap();
    for pending in list_pending_sales(&pool).await.unwrap() {
        dismiss_sale(
            &pool,
            &pending.device_id,
            &pending.export_id,
            &pending.source_sale_id,
            "No se entregó",
        )
        .await
        .unwrap();
    }

    // Otro cierre de las mismas ventas, ahora con el producto ya creado.
    set_barcode(&pool, variant_id, "999").await;
    let report = import_workday_sales(&pool, broken_closing("20261209190000"))
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 0);
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.skipped.len(), 2);
    assert!(report.skipped[0]
        .reason
        .starts_with("Descartada en el computador"));
    assert_eq!(count(&pool, "sales").await, 0);
    assert_eq!(audited_skips(&pool).await, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_damaged_dismissed_sale_does_not_come_back_on_retry(pool: PgPool) {
    use_default_vat(&pool).await;
    let variant_id = seed(&pool, 20).await;
    import_workday_sales(&pool, broken_closing("20261209170000"))
        .await
        .unwrap();
    let pending = list_pending_sales(&pool).await.unwrap();
    let damaged = &pending[1];
    dismiss_sale(
        &pool,
        &damaged.device_id,
        &damaged.export_id,
        &damaged.source_sale_id,
        "Dañada",
    )
    .await
    .unwrap();

    set_barcode(&pool, variant_id, "999").await;
    let report = retry_import(&pool, &damaged.device_id, &damaged.export_id)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1);
    assert_eq!(report.rejected, vec![]);
    assert!(list_pending_sales(&pool).await.unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn a_repeated_sale_is_audited_once(pool: PgPool) {
    use_default_vat(&pool).await;
    seed(&pool, 20).await;
    import_workday_sales(&pool, closing("20261209170000", &[(1, "10:00:00", 2)]))
        .await
        .unwrap();
    let mut again = closing("20261209190000", &[(1, "10:00:00", 2), (2, "11:00:00", 1)]);
    again["sales"][1]["items"][0]["barcode"] = json!("999");
    import_workday_sales(&pool, again.clone()).await.unwrap();
    assert_eq!(audited_skips(&pool).await, 1);
    // Reintentar el mismo archivo no repite el evento.
    import_workday_sales(&pool, again).await.unwrap();
    assert_eq!(audited_skips(&pool).await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn retrying_a_signed_workday_respects_revocation(pool: PgPool) {
    use_default_vat(&pool).await;
    seed(&pool, 20).await;
    let mut file = another_shift(1, 1);
    file["sales"][0]["items"][0]["barcode"] = json!("999");
    import_workday_sales(&pool, file).await.unwrap();
    let pending = list_pending_sales(&pool).await.unwrap();
    let (device, export) = (pending[0].device_id.clone(), pending[0].export_id.clone());

    // La jornada llegó firmada por un celular vinculado que luego se revocó.
    sqlx::query(
        "UPDATE workday_sales_imports SET signature_status = 'signed', device_fingerprint = 'AAAA'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let refusal = retry_import(&pool, &device, &export)
        .await
        .unwrap_err()
        .to_string();
    assert!(refusal.contains("ya no está vinculada"), "{refusal}");
    sqlx::query(
        "INSERT INTO workday_devices (device_id, public_key, fingerprint, paired_by)
         VALUES ($1, $2, 'AAAA', 'admin')",
    )
    .bind(&device)
    .bind("a".repeat(64))
    .execute(&pool)
    .await
    .unwrap();
    assert!(retry_import(&pool, &device, &export).await.is_ok());
    revoke_device(&pool, &device).await.unwrap();
    let refusal = retry_import(&pool, &device, &export)
        .await
        .unwrap_err()
        .to_string();
    assert!(refusal.contains("revocado"), "{refusal}");
}

#[sqlx::test(migrations = "./migrations")]
async fn assigned_stores_travel_to_the_phone_and_link_back(pool: PgPool) {
    seed(&pool, 10).await;
    let customer: i32 = sqlx::query_scalar(
        "INSERT INTO customers (name, address, created_by)
         VALUES ('Tienda de la ruta', 'Calle 1, Tena', 'admin') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO field_workers (id, name, role) VALUES ('w1', 'Andrés', 'Vendedor')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, 'w1')")
        .bind(customer)
        .execute(&pool)
        .await
        .unwrap();

    let snapshot = pos_lib::modules::sales::workday_import::inventory_snapshot(&pool)
        .await
        .unwrap();
    assert_eq!(snapshot.route_stores.len(), 1);
    assert_eq!(snapshot.route_stores[0].customer_id, customer);
    assert_eq!(snapshot.route_stores[0].worker_id, "w1");

    let key = format!("TDA:{customer}");
    let file = with_sale(workday(), sale("sale-ruta", Some(&key), 1, 0, 0));
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    let linked: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales WHERE customer_id = $1")
        .bind(customer)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(linked >= 1, "la venta queda a nombre de la tienda del PC");
}

#[sqlx::test(migrations = "./migrations")]
async fn a_store_created_on_the_phone_joins_the_route_of_its_seller(pool: PgPool) {
    seed(&pool, 10).await;
    let report = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(report.rejected, vec![]);

    let (customer, worker): (i32, String) =
        sqlx::query_as("SELECT customer_id, worker_id FROM route_assignments")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(worker, "w1");

    // Si el administrador la pasa a otro vendedor, volver a recibir la jornada no la devuelve.
    sqlx::query("INSERT INTO field_workers (id, name, role) VALUES ('w2', 'Otro', 'Vendedor')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE route_assignments SET worker_id = 'w2' WHERE customer_id = $1")
        .bind(customer)
        .execute(&pool)
        .await
        .unwrap();
    let mut again = workday();
    again["export_id"] = json!("exp-shift-w1-20261209-2");
    again["shift"]["id"] = json!("shift-w1-20261209-2");
    again["sales"][0]["id"] = json!("sale-2");
    again["sales"][0]["invoice"] = json!("W1-2");
    import_workday_sales(&pool, again).await.unwrap();
    let kept: String =
        sqlx::query_scalar("SELECT worker_id FROM route_assignments WHERE customer_id = $1")
            .bind(customer)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(kept, "w2");
    assert_eq!(count(&pool, "route_assignments").await, 1);
}

// ---------------------------------------------------------------------------
// Presentaciones (cajas) en el snapshot y en la importación
// ---------------------------------------------------------------------------

async fn add_presentation(
    pool: &PgPool,
    variant_id: i32,
    name: &str,
    units: i32,
    barcode: Option<&str>,
    price: i64,
) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO product_presentations (variant_id, name, kind, units, barcode, price, for_sale)
         VALUES ($1, $2, 'caja', $3, $4, $5, $4 IS NOT NULL) RETURNING id",
    )
    .bind(variant_id)
    .bind(name)
    .bind(units)
    .bind(barcode)
    .bind(price)
    .fetch_one(pool)
    .await
    .unwrap()
}

// ───────────────────────── Campos nuevos del contrato (paso P0) ─────────────────────────
// `local_id`, `payments[].declared`, pagos sin método, fiado/mixto e informes `regret`.
// Una jornada vieja, sin ninguno de esos campos, importa exactamente igual que siempre.

const TOTAL: i64 = PRICE * 2;

/// (método, método_source, importe) de los pagos de una venta importada.
async fn payment_rows(pool: &PgPool, source_sale_id: &str) -> Vec<(String, String, i64)> {
    sqlx::query_as(
        "SELECT p.method::text, p.method_source, p.amount
         FROM sale_payments p JOIN imported_workday_sales i ON i.sale_id = p.sale_id
         WHERE i.source_sale_id = $1 ORDER BY p.id",
    )
    .bind(source_sale_id)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn presentations_travel_with_base_barcode_and_units(pool: PgPool) {
    let with_barcode = seed(&pool, 100).await;
    let product_id: i32 = sqlx::query_scalar("SELECT product_id FROM product_variants WHERE id = $1")
        .bind(with_barcode)
        .fetch_one(&pool)
        .await
        .unwrap();
    let sku_variant: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, sku, price, stock)
         VALUES ($1, '{\"t\":\"sku\"}'::jsonb, ' S-1 ', 1000, 50) RETURNING id",
    )
    .bind(product_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    let bare_variant: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, stock)
         VALUES ($1, '{\"t\":\"nada\"}'::jsonb, 2000, 24) RETURNING id",
    )
    .bind(product_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    add_presentation(&pool, with_barcode, "Caja x12", 12, Some("CAJA-A"), 4_500_000).await;
    add_presentation(&pool, sku_variant, "Caja x10", 10, Some("CAJA-B"), 9_000).await;
    add_presentation(&pool, bare_variant, "Caja x12", 12, Some("CAJA-C"), 20_000).await;

    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.products.len(), 6);
    assert_eq!(snapshot.presentations, Some(3));
    let by = |code: &str| snapshot.products.iter().find(|p| p.barcode == code).unwrap();
    assert_eq!((by("CAJA-A").base_barcode.as_deref(), by("CAJA-A").units), (Some(BARCODE), Some(12)));
    assert_eq!(by("CAJA-A").stock, 8);
    assert_eq!((by("CAJA-B").base_barcode.as_deref(), by("CAJA-B").units), (Some("S-1"), Some(10)));
    assert_eq!(by("CAJA-B").stock, 5);
    let bare = bare_variant.to_string();
    assert_eq!(by("CAJA-C").base_barcode.as_deref(), Some(bare.as_str()));
    assert_eq!(by("CAJA-C").stock, 2);
    // Cada base viaja en el mismo archivo con ese código.
    for caja in ["CAJA-A", "CAJA-B", "CAJA-C"] {
        let base = by(caja).base_barcode.clone().unwrap();
        assert!(snapshot.products.iter().any(|p| p.barcode == base && p.units.is_none()));
    }
    // JSON: las variantes no llevan los campos nuevos.
    let json = serde_json::to_value(&snapshot).unwrap();
    assert_eq!(json["presentations"], 3);
    assert_eq!(json["schema_version"], 1);
    for p in json["products"].as_array().unwrap() {
        let is_box = p["barcode"].as_str().unwrap().starts_with("CAJA-");
        assert_eq!(p.get("units").is_some(), is_box, "{p}");
        assert_eq!(p.get("base_barcode").is_some(), is_box, "{p}");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn inactive_or_not_for_sale_presentations_do_not_travel(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let off_sale = add_presentation(&pool, variant, "Caja x12", 12, Some("CAJA-OFF"), 4_500_000).await;
    let inactive = add_presentation(&pool, variant, "Caja x24", 24, Some("CAJA-INACT"), 9_000_000).await;
    let no_code = add_presentation(&pool, variant, "Caja x6", 6, None, 2_000_000).await;
    sqlx::query("UPDATE product_presentations SET for_sale = FALSE WHERE id = $1")
        .bind(off_sale)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE product_presentations SET is_active = FALSE WHERE id = $1")
        .bind(inactive)
        .execute(&pool)
        .await
        .unwrap();
    let _ = no_code;

    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.products.len(), 1);
    assert_eq!(snapshot.presentations, None);

    // Con la base inactiva tampoco viaja la caja vendible.
    add_presentation(&pool, variant, "Caja x20", 20, Some("CAJA-OK"), 8_000_000).await;
    assert_eq!(inventory_snapshot(&pool).await.unwrap().products.len(), 2);
    sqlx::query("UPDATE product_variants SET is_active = FALSE WHERE id = $1")
        .bind(variant)
        .execute(&pool)
        .await
        .unwrap();
    assert!(inventory_snapshot(&pool).await.unwrap().products.is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn snapshot_without_presentations_is_identical_to_before(pool: PgPool) {
    seed(&pool, 8).await;
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    let json = serde_json::to_value(&snapshot).unwrap();
    assert!(json.get("presentations").is_none());
    assert_eq!(
        json["products"],
        json!([{
            "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "stock": 8, "price": PRICE
        }])
    );
    // Pedir el snapshot dos veces reutiliza el mismo id (huella de precios estable).
    let before = snapshot.snapshot_id;
    assert_eq!(inventory_snapshot(&pool).await.unwrap().snapshot_id, before);
}

#[sqlx::test(migrations = "./migrations")]
async fn selling_boxes_on_the_phone_discounts_units(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let box_price = 4_500_000_i64;
    add_presentation(&pool, variant, "Caja x12", 12, Some("CAJA-A"), box_price).await;
    let mut file = workday();
    let total = box_price * 3;
    file["sales"] = json!([{
        "id": "sale-box", "invoice": "W1-box", "visit_id": null, "customer_key": null,
        "created_at": "2026-12-09T09:00:00-05:00", "observations": null, "status": "completed",
        "subtotal": total, "discount": 0, "tax": 0, "total": total,
        "items": [{
            "barcode": "CAJA-A", "name": "Caja x12", "quantity": 3,
            "unit_price": box_price, "discount": 0, "tax": 0, "subtotal": total
        }],
        "payments": [{ "method": "cash", "amount": total }]
    }]);
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stock, 100 - 36);
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    let caja = snapshot.products.iter().find(|p| p.barcode == "CAJA-A").unwrap();
    assert_eq!(caja.stock, 5); // floor(64 / 12)

    // Un celular con inventario viejo aún puede vender una caja ya retirada del snapshot.
    sqlx::query("UPDATE product_presentations SET for_sale = FALSE WHERE barcode = 'CAJA-A'")
        .execute(&pool)
        .await
        .unwrap();
    let mut again = workday();
    again["export_id"] = json!("exp-2");
    again["shift"]["id"] = json!("shift-w1-20261209-2");
    again["sales"] = json!([{
        "id": "sale-box-2", "invoice": "W1-box2", "visit_id": null, "customer_key": null,
        "created_at": "2026-12-09T09:05:00-05:00", "observations": null, "status": "completed",
        "subtotal": box_price, "discount": 0, "tax": 0, "total": box_price,
        "items": [{
            "barcode": "CAJA-A", "name": "Caja x12", "quantity": 1,
            "unit_price": box_price, "discount": 0, "tax": 0, "subtotal": box_price
        }],
        "payments": [{ "method": "cash", "amount": box_price }]
    }]);
    let report = import_workday_sales(&pool, again).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stock, 52);
}

async fn local_id_of(pool: &PgPool, source_sale_id: &str) -> Option<i64> {
    sqlx::query_scalar("SELECT source_local_id FROM imported_workday_sales WHERE source_sale_id = $1")
        .bind(source_sale_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn sale_with_payments(id: &str, payments: Value) -> Value {
    let mut value = sale(id, None, 2, 0, 0);
    value["payments"] = payments;
    value
}

fn credit_for(sale_id: &str, id: &str, amount: i64) -> Value {
    json!({ "id": id, "saleId": sale_id, "storeId": "local:99", "storeName": "Tienda La Esquina",
            "date": "2026-12-09", "dueDate": "2026-12-20", "amount": amount, "note": null })
}

#[sqlx::test(migrations = "./migrations")]
async fn an_old_workday_without_new_fields_imports_as_always(pool: PgPool) {
    seed(&pool, 10).await;
    let report = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 1);
    // Método elegido por quien vendió: igual que antes de la 076.
    assert_eq!(
        payment_rows(&pool, "sale-1").await,
        vec![("cash".into(), "explicit".into(), TOTAL)]
    );
    // Sin `local_id` se deduce del sufijo numérico del id (como el relleno de la 076).
    assert_eq!(local_id_of(&pool, "sale-1").await, Some(1));

    // Un id sin número final no inventa uno.
    let mut file = with_sale(workday(), sale("venta-sin-numero", None, 2, 0, 0));
    file["export_id"] = json!("exp-old-2");
    import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(local_id_of(&pool, "venta-sin-numero").await, None);
}

#[sqlx::test(migrations = "./migrations")]
async fn local_id_and_undeclared_payment_are_stored(pool: PgPool) {
    seed(&pool, 10).await;
    let mut item = sale_with_payments(
        "sale-shift-w1-20261209-104500-7",
        json!([{ "method": "cash", "amount": TOTAL, "declared": false }]),
    );
    item["local_id"] = json!(118);
    let report = import_workday_sales(&pool, with_sale(workday(), item)).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    let id = "sale-shift-w1-20261209-104500-7";
    // `local_id` manda sobre el sufijo del id.
    assert_eq!(local_id_of(&pool, id).await, Some(118));
    assert_eq!(
        payment_rows(&pool, id).await,
        vec![("cash".into(), "default".into(), TOTAL)]
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn unreadable_new_fields_never_reject_the_sale(pool: PgPool) {
    seed(&pool, 10).await;
    let mut item = sale_with_payments(
        "sale-9",
        json!([{ "method": "cash", "amount": TOTAL, "declared": "no", "campo_futuro": 1 }]),
    );
    item["local_id"] = json!("abc");
    item["edit"] = json!({ "id": "e1", "revision": 1 });
    item["campo_futuro"] = json!({ "x": 1 });
    let report = import_workday_sales(&pool, with_sale(workday(), item)).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 1);
    assert_eq!(local_id_of(&pool, "sale-9").await, Some(9));
    assert_eq!(
        payment_rows(&pool, "sale-9").await,
        vec![("cash".into(), "explicit".into(), TOTAL)]
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn a_payment_without_method_is_tolerated_as_undeclared_cash(pool: PgPool) {
    seed(&pool, 10).await;
    let mut file = with_sale(workday(), sale_with_payments("sale-1", json!([{ "amount": TOTAL }])));
    let second = sale_with_payments("sale-2", json!([{ "method": null, "amount": TOTAL }]));
    file["sales"].as_array_mut().unwrap().push(second);
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![], "{report:?}");
    assert_eq!(report.imported.len(), 2);
    for id in ["sale-1", "sale-2"] {
        assert_eq!(
            payment_rows(&pool, id).await,
            vec![("cash".into(), "default".into(), TOTAL)],
            "{id}"
        );
    }

    // Un texto que no es un método conocido sigue invalidando esa venta.
    let mut bad = with_sale(
        workday(),
        sale_with_payments("sale-3", json!([{ "method": "bitcoin", "amount": TOTAL }])),
    );
    bad["export_id"] = json!("exp-bad-method");
    let report = import_workday_sales(&pool, bad).await.unwrap();
    assert_eq!(report.imported.len(), 0);
    assert_eq!(report.rejected.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn credit_and_mixed_sales_import_and_a_wrong_split_is_rejected(pool: PgPool) {
    seed(&pool, 20).await;
    // Mixta: 300.000 pagado sin método + 540.000 fiado = 840.000.
    let mixed = sale_with_payments(
        "sale-1",
        json!([{ "method": "cash", "amount": 300_000, "declared": false }]),
    );
    // Toda fiada: sin pagos.
    let credit_only = sale_with_payments("sale-2", json!([]));
    // Mal repartida: 300.000 + 100.000 ≠ 840.000.
    let wrong = sale_with_payments("sale-3", json!([{ "method": "cash", "amount": 300_000 }]));
    // Sin pagos ni fiado.
    let nothing = sale_with_payments("sale-4", json!([]));
    let mut file = workday();
    file["sales"] = json!([mixed, credit_only, wrong, nothing]);
    file["creditSales"] = json!([
        credit_for("sale-1", "c-1", 540_000),
        credit_for("sale-2", "c-2", TOTAL),
        credit_for("sale-3", "c-3", 100_000),
    ]);

    let report = import_workday_sales(&pool, file.clone()).await.unwrap();
    let rejected: Vec<_> = report.rejected.iter().map(|r| r.source_sale_id.as_str()).collect();
    assert_eq!(rejected, ["sale-3", "sale-4"], "{report:?}");
    assert!(report.rejected.iter().all(|r| r.reason.contains("Los pagos no suman")));
    assert_eq!(report.imported.len(), 2);
    assert_eq!(
        payment_rows(&pool, "sale-1").await,
        vec![("cash".into(), "default".into(), 300_000)]
    );
    assert!(payment_rows(&pool, "sale-2").await.is_empty());
    let credited: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(total), 0)::BIGINT FROM fiados")
        .fetch_one(&pool)
        .await
        .unwrap();
    // El fiado de una venta rechazada se guarda igual que antes (viaja por su cuenta).
    assert!(credited >= 540_000 + TOTAL);
    // La venta mixta y la toda fiada valen su total completo (la comisión no cambia).
    let total: i64 = sqlx::query_scalar("SELECT SUM(total)::BIGINT FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total, TOTAL * 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn importing_the_same_workday_again_changes_nothing(pool: PgPool) {
    seed(&pool, 20).await;
    let mut item = sale_with_payments(
        "sale-shift-w1-20261209-5",
        json!([{ "method": "cash", "amount": 300_000, "declared": false }]),
    );
    item["local_id"] = json!(5);
    let mut file = with_sale(workday(), item);
    file["creditSales"] = json!([credit_for("sale-shift-w1-20261209-5", "c-1", 540_000)]);
    file["returnReports"] = json!([regret_report("6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11", Some(5))]);

    let first = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!(first.rejected, vec![]);
    let tables = ["sales", "sale_items", "sale_payments", "imported_workday_sales", "fiados", "seller_return_reports", "inventory_movements"];
    let mut before = Vec::new();
    for table in tables {
        before.push(count(&pool, table).await);
    }
    let again = import_workday_sales(&pool, file).await.unwrap();
    assert!(again.replayed);
    for (table, expected) in tables.iter().zip(before) {
        assert_eq!(count(&pool, table).await, expected, "{table}");
    }
    assert_eq!(local_id_of(&pool, "sale-shift-w1-20261209-5").await, Some(5));
}

fn regret_report(id: &str, sale_local_id: Option<i64>) -> Value {
    let mut report = json!({
        "id": id, "reportDate": "2026-12-09", "storeId": "TDA:12", "storeName": "La Esquina",
        "reason": "regret", "kind": "regret", "note": "Se arrepintió de las gomitas",
        "items": [{ "productId": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": 2 }],
        "createdAt": "2026-12-09T16:02:00-05:00"
    });
    if let Some(local) = sale_local_id {
        report["saleLocalId"] = json!(local);
        report["saleInvoice"] = json!("W1-20261209-5");
        report["saleCreatedAt"] = json!("2026-12-09T09:00:00-05:00");
        report["saleTotal"] = json!(TOTAL);
    }
    report
}

#[sqlx::test(migrations = "./migrations")]
async fn regret_reports_keep_their_sale_attribution_and_old_reports_still_import(pool: PgPool) {
    seed(&pool, 10).await;
    let old_report = json!({
        "id": "0b1c2d3e-8a0e-4c47-9b57-2f3f3f7a1a22", "reportDate": "2026-12-09",
        "storeName": "La Esquina", "reason": "damaged", "note": null,
        "items": [{ "name": "Gomitas Trululu 80 g", "quantity": 1 }],
        "createdAt": "2026-12-09T16:00:00-05:00"
    });
    let mut file = workday();
    file["returnReports"] = json!([
        regret_report("6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11", Some(118)),
        regret_report("7f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a33", None),
        old_report
    ]);
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.return_reports.rejected, vec![]);
    assert_eq!(report.return_reports.stored, 3);

    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, Option<i64>, Option<String>, Option<i64>, String)> =
        sqlx::query_as(
            "SELECT report_id::text, kind, reason_code, sale_local_id, sale_invoice, sale_total, sale_link
             FROM seller_return_reports ORDER BY report_id::text",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
    let find = |prefix: &str| rows.iter().find(|r| r.0.starts_with(prefix)).unwrap();
    let attributed = find("6f1c");
    assert_eq!(
        (attributed.1.as_str(), attributed.2.as_str(), attributed.3, attributed.4.as_deref(), attributed.5, attributed.6.as_str()),
        ("regret", "regret", Some(118), Some("W1-20261209-5"), Some(TOTAL), "pending")
    );
    let no_sale = find("7f1c");
    assert_eq!((no_sale.1.as_str(), no_sale.3, no_sale.6.as_str()), ("regret", None, "none"));
    let legacy = find("0b1c");
    assert_eq!(
        (legacy.1.as_str(), legacy.2.as_str(), legacy.3, legacy.6.as_str()),
        ("return", "damaged", None, "none")
    );
}
