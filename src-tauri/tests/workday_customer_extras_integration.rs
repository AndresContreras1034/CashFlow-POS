//! Tiendas nuevas del celular con contacto, barrio y tipo de negocio (opcionales) y teléfono +57.

use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;

async fn seed(pool: &PgPool) {
    let category_id: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(pool).await.unwrap();
    let product_id: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas') RETURNING id")
        .bind(category_id).fetch_one(pool).await.unwrap();
    sqlx::query("INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative) VALUES ($1, '{}'::jsonb, $2, $3, 10, FALSE)")
        .bind(product_id).bind(BARCODE).bind(PRICE).execute(pool).await.unwrap();
}

fn workday(export_id: &str, customer: Value) -> Value {
    json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" }, "route": null,
        "shift": { "id": format!("shift-{export_id}"), "opened_at": "2026-12-09T09:00:00-05:00", "closed_at": "2026-12-09T17:00:00-05:00",
                   "timezone": "America/Bogota", "start_location": null, "end_location": null, "breaks": [] },
        "cash": null,
        "customers_registered": [customer],
        "visits": [{ "id": format!("v-{export_id}"), "sequence": 1, "planned_stop": null, "customer_key": "local:store-1", "customer_name": "Tienda La Esquina",
            "arrived_at": "2026-12-09T09:00:00-05:00", "departed_at": null, "checkin_method": "manual", "location": null,
            "outcome": "invoiced", "no_sale_reason": null, "notes": null }],
        "sales": [{ "id": format!("s-{export_id}"), "invoice": format!("W1-{export_id}"), "visit_id": format!("v-{export_id}"), "customer_key": "local:store-1",
            "created_at": "2026-12-09T09:10:00-05:00", "observations": null, "status": "completed",
            "subtotal": PRICE, "discount": 0, "tax": 0, "total": PRICE,
            "items": [{ "barcode": BARCODE, "name": "Gomitas", "quantity": 1, "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": PRICE }],
            "payments": [{ "method": "cash", "amount": PRICE }] }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": PRICE }
    })
}

fn customer(extra: Value) -> Value {
    let mut base = json!({ "key": "local:store-1", "registered_at": "2026-12-09T09:00:00-05:00", "name": "Tienda La Esquina",
        "document_type": null, "document_number": null, "phone": "+573001234567", "email": null, "address": "Calle 4 # 5-6", "city": "La Mesa",
        "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": "w1" });
    for (key, value) in extra.as_object().unwrap() {
        base[key] = value.clone();
    }
    base
}

async fn stored(pool: &PgPool) -> (String, Option<String>, Option<String>, Option<String>) {
    sqlx::query_as("SELECT name, address, phone, notes FROM customers").fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn new_fields_reach_the_customer_with_municipality_last(pool: PgPool) {
    seed(&pool).await;
    let file = workday("a", customer(json!({
        "contact_name": "Doña Rosa", "neighborhood": "Barrio El Centro", "business_type": "Tienda de barrio" })));
    assert_eq!(import_workday_sales(&pool, file).await.unwrap().imported.len(), 1);
    let (name, address, phone, notes) = stored(&pool).await;
    assert_eq!(name, "Tienda La Esquina");
    assert_eq!(address.as_deref(), Some("Calle 4 # 5-6, Barrio El Centro, La Mesa"));
    assert_eq!(phone.as_deref(), Some("+573001234567"));
    assert_eq!(
        notes.as_deref(),
        Some("Tienda registrada desde el celular · Contacto: Doña Rosa · Tipo de negocio: Tienda de barrio")
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn an_old_workday_without_the_new_fields_is_stored_exactly_as_before(pool: PgPool) {
    seed(&pool).await;
    import_workday_sales(&pool, workday("b", customer(json!({})))).await.unwrap();
    let (_, address, phone, notes) = stored(&pool).await;
    assert_eq!(address.as_deref(), Some("Calle 4 # 5-6, La Mesa"));
    assert_eq!(phone.as_deref(), Some("+573001234567"));
    assert_eq!(notes.as_deref(), Some("Tienda registrada desde el celular"));
}

#[sqlx::test(migrations = "./migrations")]
async fn only_some_fields_and_bad_values(pool: PgPool) {
    seed(&pool).await;
    import_workday_sales(&pool, workday("c", customer(json!({ "contact_name": "  Luis  " })))).await.unwrap();
    let (_, address, _, notes) = stored(&pool).await;
    assert_eq!(address.as_deref(), Some("Calle 4 # 5-6, La Mesa"));
    assert_eq!(notes.as_deref(), Some("Tienda registrada desde el celular · Contacto: Luis"));

    for (field, value) in [("contact_name", "   ".to_string()), ("business_type", "x".repeat(151)), ("neighborhood", String::new())] {
        let mut extra = json!({});
        extra[field] = json!(value);
        let error = import_workday_sales(&pool, workday("d", customer(extra))).await;
        assert!(error.is_err(), "{field} inválido debe rechazarse");
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM customers").fetch_one(&pool).await.unwrap();
    assert_eq!(count, 1, "una jornada rechazada no crea clientes");
}
