//! D9 / R6 — contrato cruzado PC↔celular del entregador (`deliveryDetail`) y del rol por día
//! (`rolePerDay`). Las capacidades están APAGADAS en producción; aquí se encienden solo en
//! `PublishOpts` para generar los archivos reales que el celular lee en sus pruebas.
//!
//! * Con `CROSS_FIXTURES_OUT=<carpeta>` se (re)escriben `agenda-deliveryDetail-*.json`,
//!   `agenda-rolePerDay-on.json` y `workday-partial-*.json` (ids y fechas deterministas).
//! * Sin esa variable, la prueba compara contra los archivos guardados en
//!   `tests/data/cross/pc-a-movil/`: si el contrato cambia, falla y obliga a regenerarlos
//!   (y a avisar al celular).

use std::path::PathBuf;

use chrono::NaiveDate;
use pos_lib::modules::agenda::{day_roles, publish, results, service};
use pos_lib::modules::deliveries::service as deliveries;
use pos_lib::modules::field_team::service::{self as field, SaveFieldWorkerDto};
use serde_json::{json, Value};
use sqlx::PgPool;

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

fn data_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/cross/pc-a-movil")
}

/// Guarda (con `CROSS_FIXTURES_OUT`) o compara contra lo guardado.
fn fixture(name: &str, value: &Value) {
    let text = serde_json::to_string_pretty(value).unwrap() + "\n";
    if let Some(out) = std::env::var_os("CROSS_FIXTURES_OUT").map(PathBuf::from) {
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join(name), text).unwrap();
        return;
    }
    let path = data_dir().join(name);
    let saved = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e} (regenera con CROSS_FIXTURES_OUT)", path.display()));
    let saved: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(&saved, value, "{name} cambió: regenera los archivos y avisa al celular");
}

fn freeze(mut agenda: Value) -> Value {
    agenda["updatedAt"] = json!("2026-12-23T08:00:00Z");
    agenda
}

struct World {
    ids: Vec<(i32, i32)>,
    lines: Vec<Vec<i32>>,
}

/// (cliente, ruta, fecha, renglones[(variante, cantidad, milésimas)])
type PlannedSale<'a> = (i32, i32, &'a str, Vec<(usize, i32, Option<i64>)>);

/// Mismo mundo que ve el celular: hoy martes 2026-12-22 (con 3 entregas), mañana y una lejana.
async fn world(pool: &PgPool) -> (World, Vec<i32>) {
    field::save_worker(pool, SaveFieldWorkerDto { id: "w1".into(), name: "Beto".into(), role: "Entregador".into(), is_active: true }).await.unwrap();
    let c1: i32 = sqlx::query_scalar("INSERT INTO customers (name, phone, address, latitude, longitude) VALUES ('Tienda La Esperanza', '3000000001', 'Calle 1 # 2-01, Centro, Zona Demo', 4.60971, -74.08175) RETURNING id").fetch_one(pool).await.unwrap();
    let c2: i32 = sqlx::query_scalar("INSERT INTO customers (name, phone, address) VALUES ('Tienda Sin Mapa', '12', 'Carrera 9 # 4-20, Zona Demo') RETURNING id").fetch_one(pool).await.unwrap();
    let c3: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Tienda Sin Datos') RETURNING id").fetch_one(pool).await.unwrap();
    let driver = deliveries::save_driver(pool, deliveries::SaveDriverDto { id: None, name: "Luis".into(), phone: None, vehicle: None, notes: None, is_active: true }).await.unwrap();
    service::link_driver(pool, driver.id, Some("w1".into())).await.unwrap();
    let cat: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('abarrotes') RETURNING id").fetch_one(pool).await.unwrap();
    let mut variants = Vec::new();
    for (name, attr, barcode) in [("Arroz", "caja x24", "7700000000001"), ("Aceite", "1 L", "7700000000002"), ("Gaseosa", "", "7700000000003")] {
        let p: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(cat).bind(name).fetch_one(pool).await.unwrap();
        let attrs = if attr.is_empty() { json!({}) } else { json!({ "presentacion": attr }) };
        let v: i32 = sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, barcode, price, stock) VALUES ($1, $2, $3, 5000, 100) RETURNING id")
            .bind(p).bind(attrs).bind(barcode).fetch_one(pool).await.unwrap();
        variants.push(v);
    }
    let mut route_for = Vec::new();
    for (weekday, name) in [(2, "Martes"), (3, "Miércoles"), (6, "Sábado")] {
        let r = deliveries::save_route(pool, deliveries::SaveRouteDto { id: None, weekday, name: name.into(), driver_id: Some(driver.id), is_active: true }).await.unwrap();
        route_for.push(r);
    }
    deliveries::set_route_stops(pool, route_for[0], vec![c1, c2, c3]).await.unwrap();
    // (cliente, ruta, fecha, renglones[(variante, cantidad, milésimas)])
    let plan: Vec<PlannedSale> = vec![
        (c1, route_for[0], "2026-12-22", vec![(0, 3, None), (1, 3, Some(2500))]), // hoy, con fracción
        (c2, route_for[0], "2026-12-22", vec![(2, 12, None)]),                    // hoy, sin teléfono válido ni mapa
        (c3, route_for[0], "2026-12-22", vec![(0, 1, None)]),                     // hoy, sin ningún dato
        (c1, route_for[1], "2026-12-23", vec![(2, 6, None)]),                     // mañana
        (c2, route_for[2], "2026-12-26", vec![(0, 2, None)]),                     // lejana: sin renglones
    ];
    let mut ids = Vec::new();
    let mut lines = Vec::new();
    for (customer, route, date, items) in plan {
        let sale: i32 = sqlx::query_scalar("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, 90000, 90000) RETURNING id").bind(customer).fetch_one(pool).await.unwrap();
        let mut line_ids = Vec::new();
        for (v, qty, milli) in items {
            let id: i32 = sqlx::query_scalar("INSERT INTO sale_items (sale_id, variant_id, quantity, quantity_milli, unit_price, subtotal) VALUES ($1, $2, $3, $4, 5000, 5000) RETURNING id")
                .bind(sale).bind(variants[v]).bind(qty).bind(milli).fetch_one(pool).await.unwrap();
            line_ids.push(id);
        }
        deliveries::set_sale_delivery(pool, sale, Some(day(date)), Some(route)).await.unwrap();
        ids.push((sale, route));
        lines.push(line_ids);
    }
    // Un pedido de 61 renglones (> 60): el celular debe avisar y no permitir parcial.
    let big: i32 = sqlx::query_scalar("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, 90000, 90000) RETURNING id").bind(c1).fetch_one(pool).await.unwrap();
    sqlx::query("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, subtotal) SELECT $1, $2, 1, 5000, 5000 FROM generate_series(1, 61)").bind(big).bind(variants[2]).execute(pool).await.unwrap();
    deliveries::set_sale_delivery(pool, big, Some(day("2026-12-22")), Some(route_for[0])).await.unwrap();
    let mut all = ids.iter().map(|(s, _)| *s).collect::<Vec<_>>();
    all.push(big);
    (World { ids, lines }, all)
}

fn now() -> chrono::NaiveDateTime {
    day("2026-12-23").and_hms_opt(8, 0, 0).unwrap().checked_sub_signed(chrono::Duration::days(1)).unwrap()
}

async fn agenda(pool: &PgPool, opts: &publish::PublishOpts) -> Value {
    let outs = publish::outputs_full(pool, now(), false, opts).await.unwrap();
    freeze(serde_json::from_slice(&outs.iter().find(|o| o.target == "agenda:w1").unwrap().bytes).unwrap())
}

#[sqlx::test(migrations = "./migrations")]
async fn the_agenda_the_phone_reads_with_and_without_delivery_detail(pool: PgPool) {
    let (w, _) = world(&pool).await;
    let off = agenda(&pool, &publish::PublishOpts::default()).await;
    let on = agenda(&pool, &publish::PublishOpts { delivery_detail: true, role_per_day: false }).await;
    // Apagado = el archivo de siempre: ni un campo nuevo.
    let text = off.to_string();
    for key in ["deliveryDetail", "phone", "address", "latitude", "items", "lineId", "dayRoles", "rolePerDay"] {
        assert!(!text.contains(key), "{key} no debe viajar apagado");
    }
    assert_eq!(on["capabilities"]["deliveryDetail"], 1);
    // Encendido solo suma campos a las entregas y a `capabilities`: lo demás es idéntico.
    let mut stripped = on.clone();
    stripped["capabilities"].as_object_mut().unwrap().remove("deliveryDetail");
    for entries in stripped["weeks"].as_object_mut().unwrap().values_mut() {
        for entry in entries.as_array_mut().unwrap() {
            for key in ["phone", "address", "latitude", "longitude", "items", "itemsTruncated"] {
                entry.as_object_mut().unwrap().remove(key);
            }
        }
    }
    assert_eq!(stripped, off);
    // Toda la semana lleva renglones (el PC casi siempre está apagado); el pedido de 61 renglones trae 60 y el aviso.
    assert!(on["weeks"]["3"][0]["items"].is_array());
    assert!(on["weeks"]["6"][0]["items"].is_array());
    let big = on["weeks"]["2"].as_array().unwrap().iter().find(|e| e["itemsTruncated"] == true).expect("pedido enorme");
    assert_eq!(big["items"].as_array().unwrap().len(), 60);
    assert_eq!(w.ids.len(), 5);
    fixture("agenda-deliveryDetail-off.json", &off);
    fixture("agenda-deliveryDetail-on.json", &on);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_agenda_the_phone_reads_with_role_per_day(pool: PgPool) {
    let _ = world(&pool).await;
    day_roles::set_day_role(&pool, "w1", 1, Some("seller"), |_| 0).await.unwrap();
    day_roles::set_day_role(&pool, "w1", 3, Some("both"), |_| 0).await.unwrap();
    day_roles::set_day_role(&pool, "w1", 6, Some("deliverer"), |_| 0).await.unwrap();
    let on = agenda(&pool, &publish::PublishOpts { delivery_detail: false, role_per_day: true }).await;
    assert_eq!(on["dayRoles"], json!({ "1": "seller", "3": "both", "6": "deliverer" }));
    assert_eq!(on["role"], "seller", "hay días de vendedor: el celular viejo conserva «Nueva venta»");
    assert_eq!(on["capabilities"]["rolePerDay"], 1);
    fixture("agenda-rolePerDay-on.json", &on);
    // Sin filas y encendido: sin `dayRoles` (el celular usa `role`).
    sqlx::query("DELETE FROM worker_day_roles").execute(&pool).await.unwrap();
    let bare = agenda(&pool, &publish::PublishOpts { delivery_detail: false, role_per_day: true }).await;
    assert!(bare.get("dayRoles").is_none());
}

/// Lo que el celular manda al cerrar la jornada (entrega parcial) y cómo lo recibe el PC.
#[sqlx::test(migrations = "./migrations")]
async fn the_partial_results_the_phone_sends_are_stored_or_rejected_with_a_reason(pool: PgPool) {
    let (w, _) = world(&pool).await;
    let (sale, _) = w.ids[0];
    let lines = &w.lines[0];
    let at = "2026-12-22T15:02:11Z";
    let ok = json!({ "id": "0d7c1f2e-0000-4000-8000-00000000abcd", "saleId": sale.to_string(), "status": "delivered", "partial": true,
        "items": [ { "lineId": lines[0].to_string(), "delivered": 2 }, { "lineId": lines[1].to_string(), "delivered": 0, "deliveredMilli": 1500 } ],
        "note": "Faltó: 1 Arroz (caja x24); 1 Aceite (1 L)", "at": at, "collected": 12000 });
    let too_many = json!({ "id": "0d7c1f2e-0000-4000-8000-00000000abc1", "saleId": sale.to_string(), "status": "delivered", "partial": true,
        "items": [ { "lineId": lines[0].to_string(), "delivered": 4 } ], "at": at });
    let foreign = json!({ "id": "0d7c1f2e-0000-4000-8000-00000000abc2", "saleId": sale.to_string(), "status": "delivered", "partial": true,
        "items": [ { "lineId": "999999", "delivered": 0 } ], "at": at });
    let complete = json!({ "id": "0d7c1f2e-0000-4000-8000-00000000abc3", "saleId": sale.to_string(), "status": "delivered", "partial": true,
        "items": [ { "lineId": lines[0].to_string(), "delivered": 3 }, { "lineId": lines[1].to_string(), "delivered": 3, "deliveredMilli": 2500 } ], "at": at });
    let not_delivered = json!({ "id": "0d7c1f2e-0000-4000-8000-00000000abc4", "saleId": sale.to_string(), "status": "not_delivered", "reason": "closed",
        "partial": true, "items": [ { "lineId": lines[0].to_string(), "delivered": 1 } ], "at": at });
    let file = json!({ "deliveryResults": [ok, too_many, foreign, complete, not_delivered] });
    fixture("workday-partial-results.json", &file);

    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_items").fetch_one(&pool).await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    let outcome = results::import_from_payload(&mut tx, "movil-w1", "exp-1", "w1", "Beto", &file).await;
    tx.commit().await.unwrap();
    assert_eq!((outcome.received, outcome.stored), (5, 2), "{:?}", outcome.rejected);
    let reasons: Vec<&str> = outcome.rejected.iter().map(|(_, r)| r.as_str()).collect();
    assert!(reasons[0].contains("más de lo pedido"), "{reasons:?}");
    assert!(reasons[1].contains("no existe"), "{reasons:?}");
    assert!(reasons[2].contains("sin faltantes"), "{reasons:?}");
    let flags: Vec<(String, bool)> = sqlx::query_as("SELECT id::text, partial FROM delivery_results ORDER BY id").fetch_all(&pool).await.unwrap();
    assert_eq!(flags, vec![("0d7c1f2e-0000-4000-8000-00000000abc4".to_string(), false), ("0d7c1f2e-0000-4000-8000-00000000abcd".to_string(), true)]);
    let after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_items").fetch_one(&pool).await.unwrap();
    assert_eq!(before, after);
}
