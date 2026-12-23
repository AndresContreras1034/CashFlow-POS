//! Viaje: integridad e idempotencia (auditoría H-05, H-06 y H-07 del lado del PC).
//! Cada prueba usa una base temporal con las migraciones del repositorio.
//!
//! * H-05 · resultados de entrega rechazados dejan rastro, se resuelven y el celular se entera.
//! * H-06 · la misma visita en dos jornadas es una sola fila.
//! * H-07 · todo camino que mueve existencias en el PC pide publicar el inventario.

use chrono::{NaiveDate, Utc};
use pos_lib::modules::agenda::{publish as agenda_publish, rejections};
use pos_lib::modules::drive_sync::publish::stock_requests;
use pos_lib::modules::returns::{
    dto::{CreateReturnDto, ReturnItemDto, VoidReturnDto},
    models::{ReturnDestination, ReturnReason},
    service as returns_service,
};
use pos_lib::modules::sales::{
    dto::{CreateSaleDto, CreateSaleItemDto, CreateSalePaymentDto, VoidSaleDto},
    models::{PaymentMethod, SaleStatus},
    service as sales_service,
    workday_import::import_workday_sales,
};
use pos_lib::modules::stocktake::{dto::CreateStocktakeDto, service as stocktake_service};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;

async fn seed(pool: &PgPool, stock: i32) -> i32 {
    let category_id: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    let product_id: i32 =
        sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu 80 g') RETURNING id")
            .bind(category_id)
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
         VALUES ($1, '{}'::jsonb, $2, $3, $4, FALSE) RETURNING id",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn stock_of(pool: &PgPool, variant_id: i32) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1").bind(variant_id).fetch_one(pool).await.unwrap()
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(pool).await.unwrap()
}

/// Una jornada con una tienda, una visita y UNA venta de una unidad. `departed` es la salida de la visita.
#[allow(clippy::too_many_arguments)]
fn workday(
    export_id: &str,
    shift_id: &str,
    visit_id: &str,
    sale_id: &str,
    created_at: &str,
    departed: Option<&str>,
    results: Option<Value>,
) -> Value {
    let mut file = json!({
        "schema_version": 1,
        "export_id": export_id,
        "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": { "id": shift_id, "opened_at": "2026-12-09T09:00:00-05:00", "closed_at": "2026-12-09T17:00:00-05:00",
                   "timezone": "America/Bogota", "start_location": null, "end_location": null, "breaks": [] },
        "cash": null,
        "customers_registered": [{ "key": "local:store-1", "registered_at": "2026-12-09T09:00:00-05:00", "name": "Tienda La Esquina",
            "document_type": null, "document_number": null, "phone": null, "email": null, "address": "Calle 4", "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": "w1" }],
        "visits": [{ "id": visit_id, "sequence": 1, "planned_stop": null, "customer_key": "local:store-1", "customer_name": "Tienda La Esquina",
            "arrived_at": "2026-12-09T09:00:00-05:00", "departed_at": departed, "checkin_method": "manual", "location": null,
            "outcome": "invoiced", "no_sale_reason": null, "notes": null }],
        "sales": [{ "id": sale_id, "invoice": format!("W1-{sale_id}"), "visit_id": visit_id, "customer_key": "local:store-1",
            "created_at": created_at, "observations": null, "status": "completed",
            "subtotal": PRICE, "discount": 0, "tax": 0, "total": PRICE,
            "items": [{ "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": 1, "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": PRICE }],
            "payments": [{ "method": "cash", "amount": PRICE }] }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": PRICE }
    });
    if let Some(results) = results {
        file["deliveryResults"] = results;
    }
    file
}

// ───────────────────────── H-06 · visitas duplicadas ─────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn h06_la_misma_visita_en_dos_jornadas_es_una_sola_fila_y_las_ventas_entran(pool: PgPool) {
    let variant = seed(&pool, 10).await;
    // Dos eventos del mismo día = dos jornadas (otro export_id y otro visit_id con el sello de cierre),
    // pero es la MISMA llegada a la tienda (misma hora). La segunda ya trae la salida.
    let a = workday("exp-a", "shift-a", "visit-shift-a-1", "sale-shift-a-1", "2026-12-09T09:10:00-05:00", None, None);
    let b = workday("exp-b", "shift-b", "visit-shift-b-1", "sale-shift-b-2", "2026-12-09T09:30:00-05:00", Some("2026-12-09T09:45:00-05:00"), None);
    assert_eq!(import_workday_sales(&pool, a.clone()).await.unwrap().imported.len(), 1);
    assert_eq!(import_workday_sales(&pool, b).await.unwrap().imported.len(), 1);

    assert_eq!(count(&pool, "workday_visits").await, 1, "una sola visita");
    let departed: Option<chrono::DateTime<Utc>> = sqlx::query_scalar("SELECT departed_at FROM workday_visits").fetch_one(&pool).await.unwrap();
    assert!(departed.is_some(), "la salida de la copia nueva completa la visita conservada");
    // Nunca se pierden ventas por deduplicar visitas.
    assert_eq!((count(&pool, "sales").await, stock_of(&pool, variant).await), (2, 8));

    // Reenviar una jornada o mandar el `visit_id` estable otra vez no agrega nada.
    assert!(import_workday_sales(&pool, a).await.unwrap().replayed);
    let c = workday("exp-c", "shift-c", "visit-shift-a-1", "sale-shift-c-3", "2026-12-09T10:00:00-05:00", None, None);
    assert_eq!(import_workday_sales(&pool, c).await.unwrap().imported.len(), 1);
    assert_eq!(count(&pool, "workday_visits").await, 1);
    assert_eq!(count(&pool, "sales").await, 3);

    // Otra llegada (otra hora) sí es otra visita.
    let mut d = workday("exp-d", "shift-d", "visit-shift-d-1", "sale-shift-d-4", "2026-12-09T15:10:00-05:00", None, None);
    d["visits"][0]["arrived_at"] = json!("2026-12-09T15:00:00-05:00");
    import_workday_sales(&pool, d).await.unwrap();
    assert_eq!(count(&pool, "workday_visits").await, 2);

    // La base lo impide aunque algo intente saltarse el importador.
    let duplicate = sqlx::query(
        "INSERT INTO workday_visits (device_id, visit_id, export_id, worker_id, customer_id, customer_name, arrived_at, outcome)
         SELECT device_id, 'otra-id', export_id, worker_id, customer_id, customer_name, arrived_at, outcome
           FROM workday_visits ORDER BY arrived_at LIMIT 1",
    )
    .execute(&pool)
    .await;
    assert!(duplicate.is_err(), "UNIQUE sobre la identidad de la visita");
}

// ───────────────────────── H-05 · resultados de entrega rechazados ─────────────────────────

const R1: &str = "11111111-1111-4111-8111-111111111111";
const R2: &str = "22222222-2222-4222-8222-222222222222";

fn result(id: &str, sale: &str, status: &str) -> Value {
    json!({ "id": id, "saleId": sale, "status": status, "at": "2026-12-22T10:30:00-05:00" })
}

async fn plain_sale(pool: &PgPool) -> i32 {
    sqlx::query_scalar("INSERT INTO sales (subtotal, total) VALUES (1000, 1000) RETURNING id").fetch_one(pool).await.unwrap()
}

async fn agenda_of(pool: &PgPool, worker: &str) -> Value {
    let outputs = agenda_publish::outputs(pool, Utc::now().naive_local()).await.unwrap();
    let output = outputs.iter().find(|o| o.target == format!("agenda:{worker}")).expect("agenda del trabajador");
    serde_json::from_slice(&output.bytes).unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn h05_un_resultado_rechazado_deja_rastro_se_resuelve_y_el_celular_se_entera(pool: PgPool) {
    seed(&pool, 10).await;
    let sold = plain_sale(&pool).await;
    let cancelled = plain_sale(&pool).await;
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 't', void_reason = 'prueba' WHERE id = $1")
        .bind(cancelled)
        .execute(&pool)
        .await
        .unwrap();
    let list = json!([
        result(R1, &sold.to_string(), "delivered"),         // se guarda
        result(R2, &cancelled.to_string(), "delivered"),    // venta anulada: se rechaza
        result("no-uuid", &sold.to_string(), "delivered"),  // sin id válido: se rechaza
    ]);
    let file = workday("exp-1", "shift-1", "visit-shift-1-1", "sale-shift-1-1", "2026-12-09T09:10:00-05:00", None, Some(list));
    let report = import_workday_sales(&pool, file.clone()).await.unwrap();
    // El reporte de la jornada ahora dice qué pasó con los resultados.
    assert_eq!((report.delivery_results.received, report.delivery_results.stored, report.delivery_results.rejected.len()), (3, 1, 2));
    assert_eq!(count(&pool, "delivery_results").await, 1);

    // Antes de H-05 esto no dejaba nada: ahora hay una fila por rechazo, con lo que se pudo leer.
    let open = rejections::list(&pool, false).await.unwrap();
    assert_eq!(open.len(), 2, "{open:?}");
    let by_key = |key: &str| open.iter().find(|r| r.result_key == key).unwrap_or_else(|| panic!("falta {key}"));
    let anulada = by_key(R2);
    assert_eq!((anulada.sale_id, anulada.status.as_deref()), (Some(cancelled), Some("delivered")));
    assert!(anulada.reason.contains("no existe o está anulada"), "{}", anulada.reason);
    assert_eq!(anulada.worker_id, "w1");
    assert!(anulada.result_at.is_some());
    assert!(by_key("no-uuid").reason.contains("UUID"), "sin id válido queda con lo que traía");
    assert_eq!(rejections::open_count(&pool).await.unwrap(), 2);

    // Idempotencia: reenviar la jornada, o el mismo resultado en otra, no duplica el rechazo.
    assert!(import_workday_sales(&pool, file).await.unwrap().replayed);
    let again = workday(
        "exp-2", "shift-2", "visit-shift-2-1", "sale-shift-2-2", "2026-12-09T09:40:00-05:00", None,
        Some(json!([result(R2, &cancelled.to_string(), "delivered")])),
    );
    import_workday_sales(&pool, again).await.unwrap();
    assert_eq!(count(&pool, "delivery_result_rejections").await, 2);

    // El celular se entera por la agenda (aditivo): solo lo que traía id válido.
    let agenda = agenda_of(&pool, "w1").await;
    let states = agenda["deliveryResultStates"].as_array().expect("deliveryResultStates");
    assert_eq!(states.len(), 1, "{states:?}");
    assert_eq!(states[0]["resultId"], R2);
    assert_eq!(states[0]["status"], "rejected");
    assert_eq!(states[0]["saleId"], cancelled);
    assert!(states[0]["note"].as_str().unwrap().contains("anulada"));

    // El administrador lo da por resuelto (nota obligatoria) y el celular lo ve como `resolved`.
    assert!(rejections::resolve(&pool, anulada.id, "   ").await.is_err());
    let resolved = rejections::resolve(&pool, anulada.id, "Se habló con el entregador: la venta se anuló a propósito").await.unwrap();
    assert!(resolved.resolved_at.is_some());
    assert!(rejections::resolve(&pool, anulada.id, "otra vez").await.is_err(), "ya no está pendiente");
    assert_eq!(rejections::list(&pool, false).await.unwrap().len(), 1);
    assert_eq!(rejections::list(&pool, true).await.unwrap().len(), 2);
    let states = agenda_of(&pool, "w1").await["deliveryResultStates"].clone();
    assert_eq!(states[0]["status"], "resolved");
    assert!(states[0]["note"].as_str().unwrap().contains("a propósito"));
    let audited: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'resolve_delivery_result_rejection'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(audited, 1, "queda en la auditoría");
}

#[sqlx::test(migrations = "./migrations")]
async fn h05_un_resultado_que_se_guarda_despues_deja_de_estar_pendiente(pool: PgPool) {
    seed(&pool, 10).await;
    // La venta aún no existe en el PC (p. ej. todavía no se importó): se rechaza…
    let future_id = 777_001;
    let first = workday(
        "exp-1", "shift-1", "visit-shift-1-1", "sale-shift-1-1", "2026-12-09T09:10:00-05:00", None,
        Some(json!([result(R1, &future_id.to_string(), "delivered")])),
    );
    import_workday_sales(&pool, first).await.unwrap();
    assert_eq!(rejections::open_count(&pool).await.unwrap(), 1);
    // …y cuando la venta aparece y el celular lo reenvía, se guarda y el rechazo se cierra solo.
    sqlx::query("INSERT INTO sales (id, subtotal, total) VALUES ($1, 1000, 1000)").bind(future_id).execute(&pool).await.unwrap();
    let second = workday(
        "exp-2", "shift-2", "visit-shift-2-1", "sale-shift-2-2", "2026-12-09T09:40:00-05:00", None,
        Some(json!([result(R1, &future_id.to_string(), "delivered")])),
    );
    import_workday_sales(&pool, second).await.unwrap();
    assert_eq!(count(&pool, "delivery_results").await, 1);
    assert_eq!(rejections::open_count(&pool).await.unwrap(), 0);
    let all = rejections::list(&pool, true).await.unwrap();
    assert_eq!(all[0].resolution_note.as_deref(), Some("El resultado se guardó después"));
}

#[sqlx::test(migrations = "./migrations")]
async fn h05_una_jornada_vieja_sin_resultados_deja_la_agenda_igual(pool: PgPool) {
    seed(&pool, 10).await;
    import_workday_sales(&pool, workday("exp-1", "shift-1", "visit-shift-1-1", "sale-shift-1-1", "2026-12-09T09:10:00-05:00", None, None))
        .await
        .unwrap();
    assert_eq!(count(&pool, "delivery_result_rejections").await, 0);
    let agenda = agenda_of(&pool, "w1").await;
    assert!(agenda.get("deliveryResultStates").is_none(), "sin rechazos el campo no se escribe: {agenda}");
    // Una jornada con resultados todos válidos tampoco lo agrega.
    let sold = plain_sale(&pool).await;
    let ok = workday(
        "exp-2", "shift-2", "visit-shift-2-1", "sale-shift-2-2", "2026-12-09T09:40:00-05:00", None,
        Some(json!([result(R1, &sold.to_string(), "delivered")])),
    );
    let report = import_workday_sales(&pool, ok).await.unwrap();
    assert_eq!((report.delivery_results.stored, report.delivery_results.rejected.len()), (1, 0));
    assert!(agenda_of(&pool, "w1").await.get("deliveryResultStates").is_none());
}

// ───────────────────────── H-07 · republicar el inventario ─────────────────────────

fn sale_dto(variant_id: i32, quantity: i32) -> CreateSaleDto {
    CreateSaleDto {
        customer_id: None,
        items: vec![CreateSaleItemDto { variant_id, quantity, discount: None }],
        payments: vec![CreateSalePaymentDto { method: PaymentMethod::Cash, amount: PRICE * i64::from(quantity) }],
        discount: None,
        cash_received: None,
        notes: None,
        courtesy_reason: None,
        created_by: Some("viaje".into()),
        idempotency_key: None,
    }
}

fn return_dto(sale_id: i32, sale_item_id: i32) -> CreateReturnDto {
    CreateReturnDto {
        idempotency_key: Uuid::new_v4(),
        sale_id,
        route_id: None,
        deliverer_id: None,
        deliverer_name: None,
        return_date: NaiveDate::from_ymd_opt(2026, 12, 22).unwrap(),
        reason_code: ReturnReason::Damaged,
        reason_note: None,
        items: vec![ReturnItemDto { sale_item_id, quantity: 1, quantity_milli: None, destination: ReturnDestination::Restock }],
        created_by: Some("viaje".into()),
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn h07_cada_camino_que_mueve_existencias_pide_publicar_el_inventario(pool: PgPool) {
    let variant = seed(&pool, 20).await;
    assert!(stock_requests(&pool).is_empty());

    // Venta del PC.
    let sale = sales_service::create_sale(&pool, sale_dto(variant, 3)).await.unwrap();
    assert_eq!(stock_requests(&pool), vec!["venta"]);
    // Una venta que falla (sin stock suficiente) no cambió nada: no pide publicar.
    assert!(sales_service::create_sale(&pool, sale_dto(variant, 500)).await.is_err());
    assert_eq!(stock_requests(&pool), vec!["venta"]);

    // Devolución (repone stock) y su anulación.
    let returned = returns_service::create_return(&pool, return_dto(sale.sale.id, sale.items[0].id)).await.unwrap();
    assert_eq!(stock_requests(&pool).last(), Some(&"devolución"));
    returns_service::void_return(&pool, returned.header.id, VoidReturnDto { reason: "error de captura".into(), performed_by: None })
        .await
        .unwrap();
    assert_eq!(stock_requests(&pool).last(), Some(&"anulación de devolución"));

    // Anulación de la venta (devuelve el stock).
    sales_service::void_sale(
        &pool,
        sale.sale.id,
        VoidSaleDto { target_status: SaleStatus::Cancelled, reason: "cliente se arrepintió".into(), performed_by: None },
    )
    .await
    .unwrap();
    assert_eq!(stock_requests(&pool).last(), Some(&"anulación de venta"));
    let after_void = stock_requests(&pool).len();

    // Conteo físico: con diferencias pide publicar; sin diferencias no.
    let stocktake = stocktake_service::start_stocktake(&pool, CreateStocktakeDto { category_id: None, notes: None, created_by: None })
        .await
        .unwrap()
        .id;
    let system = stock_of(&pool, variant).await;
    stocktake_service::set_count(&pool, stocktake, variant, Some(system)).await.unwrap();
    stocktake_service::apply_stocktake(&pool, stocktake, None).await.unwrap();
    assert_eq!(stock_requests(&pool).len(), after_void, "un conteo sin diferencias no mueve stock");
    let stocktake = stocktake_service::start_stocktake(&pool, CreateStocktakeDto { category_id: None, notes: None, created_by: None })
        .await
        .unwrap()
        .id;
    stocktake_service::set_count(&pool, stocktake, variant, Some(system - 4)).await.unwrap();
    stocktake_service::apply_stocktake(&pool, stocktake, None).await.unwrap();
    assert_eq!(stock_requests(&pool).last(), Some(&"conteo físico"));
    assert_eq!(stock_of(&pool, variant).await, system - 4);

    // Importación de una jornada del celular: baja existencias; repetirla no vuelve a pedir.
    let before = stock_requests(&pool).len();
    let file = workday("exp-1", "shift-1", "visit-shift-1-1", "sale-shift-1-1", "2026-12-09T09:10:00-05:00", None, None);
    assert_eq!(import_workday_sales(&pool, file.clone()).await.unwrap().imported.len(), 1);
    assert_eq!(stock_requests(&pool).len(), before + 1);
    assert_eq!(stock_requests(&pool).last(), Some(&"importación de jornada"));
    assert!(import_workday_sales(&pool, file).await.unwrap().replayed);
    assert_eq!(stock_requests(&pool).len(), before + 1, "un reenvío no cambió nada");
}
