//! QOE-10 (PC): detalle de entrega en la agenda (`deliveryDetail`) y entrega parcial (solo registro).

use chrono::NaiveDate;
use pos_lib::modules::agenda::{publish, results, service};
use pos_lib::modules::deliveries::service as deliveries;
use pos_lib::modules::field_team::service::{self as field, SaveFieldWorkerDto};
use serde_json::{json, Value};
use sqlx::PgPool;

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

struct World {
    route: i32,
    near_store: i32,
    far_store: i32,
    variant: i32,
}

async fn world(pool: &PgPool) -> World {
    field::save_worker(pool, SaveFieldWorkerDto { id: "beto".into(), name: "Beto".into(), role: "Entregador".into(), is_active: true }).await.unwrap();
    let near_store: i32 = sqlx::query_scalar(
        "INSERT INTO customers (name, phone, address, latitude, longitude)
         VALUES ('Tienda Cerca', '3000000001', 'Calle 1 # 2-01, Centro, Zona Demo', 4.60971, -74.08175) RETURNING id",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    // Teléfono demasiado corto y sin coordenadas (la base no admite una sola): se publica solo la dirección.
    let far_store: i32 = sqlx::query_scalar(
        "INSERT INTO customers (name, phone, address) VALUES ('Tienda Lejos', '12', 'Carrera 9') RETURNING id",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    let driver = deliveries::save_driver(
        pool,
        deliveries::SaveDriverDto { id: None, name: "Luis".into(), phone: None, vehicle: None, notes: None, is_active: true },
    )
    .await
    .unwrap();
    // Una ruta por día: martes 22 (hoy), miércoles 23 (mañana) y sábado 26 (lejos).
    let route = deliveries::save_route(pool, deliveries::SaveRouteDto { id: None, weekday: 2, name: "Norte".into(), driver_id: Some(driver.id), is_active: true })
        .await
        .unwrap();
    deliveries::set_route_stops(pool, route, vec![near_store, far_store]).await.unwrap();
    service::link_driver(pool, driver.id, Some("beto".into())).await.unwrap();
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('abarrotes') RETURNING id").fetch_one(pool).await.unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Arroz') RETURNING id").bind(category).fetch_one(pool).await.unwrap();
    let variant: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, cost, stock)
         VALUES ($1, '{\"presentacion\": \"caja x24\"}'::jsonb, '7700000000099', 5000, 3000, 100) RETURNING id",
    )
    .bind(product)
    .fetch_one(pool)
    .await
    .unwrap();
    World { route, near_store, far_store, variant }
}

async fn delivery_sale(pool: &PgPool, w: &World, store: i32, date: &str, lines: &[(i32, Option<i64>)]) -> i32 {
    let sale: i32 = sqlx::query_scalar("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, 9000, 9000) RETURNING id")
        .bind(store)
        .fetch_one(pool)
        .await
        .unwrap();
    for (quantity, milli) in lines {
        sqlx::query("INSERT INTO sale_items (sale_id, variant_id, quantity, quantity_milli, unit_price, subtotal) VALUES ($1, $2, $3, $4, 3000, 3000)")
            .bind(sale)
            .bind(w.variant)
            .bind(quantity)
            .bind(milli)
            .execute(pool)
            .await
            .unwrap();
    }
    deliveries::set_sale_delivery(pool, sale, Some(day(date)), Some(w.route)).await.unwrap();
    sale
}

fn now() -> chrono::NaiveDateTime {
    day("2026-12-22").and_hms_opt(8, 0, 0).unwrap()
}

async fn beto(pool: &PgPool, detail: bool) -> (Vec<u8>, Value) {
    let outs = publish::outputs_opts(pool, now(), false, detail).await.unwrap();
    let out = outs.into_iter().find(|o| o.target == "agenda:beto").unwrap();
    let doc = serde_json::from_slice(&out.bytes).unwrap();
    (out.bytes, doc)
}

#[sqlx::test(migrations = "./migrations")]
async fn off_the_agenda_is_byte_identical_and_declares_nothing(pool: PgPool) {
    let w = world(&pool).await;
    delivery_sale(&pool, &w, w.near_store, "2026-12-22", &[(3, None)]).await;
    let (plain, doc) = beto(&pool, false).await;
    let default_path = publish::outputs(&pool, now()).await.unwrap().into_iter().find(|o| o.target == "agenda:beto").unwrap();
    // `updatedAt` usa el reloj real: dos publicaciones seguidas pueden diferir en ese campo (flaky bajo carga).
    let strip = |bytes: &[u8]| {
        let mut doc: serde_json::Value = serde_json::from_slice(bytes).unwrap();
        doc.as_object_mut().unwrap().remove("updatedAt");
        // El rol por día ya viaja encendido en `outputs`; aquí solo se compara lo del detalle de entrega.
        if let Some(caps) = doc.get_mut("capabilities").and_then(|c| c.as_object_mut()) {
            caps.remove("rolePerDay");
        }
        doc
    };
    let (detailed, _) = beto(&pool, true).await;
    assert_eq!(strip(&default_path.bytes), strip(&detailed), "`outputs` publica hoy con el detalle encendido");
    let text = String::from_utf8(plain).unwrap();
    for key in ["deliveryDetail", "\"phone\"", "\"address\"", "\"latitude\"", "\"items\"", "lineId"] {
        assert!(!text.contains(key), "{key}");
    }
    assert!(doc["capabilities"].get("deliveryDetail").is_none());
}

#[sqlx::test(migrations = "./migrations")]
async fn on_it_publishes_items_contact_and_map_only_where_valid(pool: PgPool) {
    let w = world(&pool).await;
    // Hoy: un renglón entero y uno fraccionario (2,5 → quantity 3).
    let today = delivery_sale(&pool, &w, w.near_store, "2026-12-22", &[(3, None), (3, Some(2500))]).await;
    // Mañana (miércoles) en otra ruta del mismo entregador, y una lejana (sábado).
    let route_wed = deliveries::save_route(&pool, deliveries::SaveRouteDto { id: None, weekday: 3, name: "Centro".into(), driver_id: Some(1), is_active: true }).await.unwrap();
    let route_sat = deliveries::save_route(&pool, deliveries::SaveRouteDto { id: None, weekday: 6, name: "Sur".into(), driver_id: Some(1), is_active: true }).await.unwrap();
    let w_wed = World { route: route_wed, ..w };
    let tomorrow = delivery_sale(&pool, &w_wed, w_wed.near_store, "2026-12-23", &[(2, None)]).await;
    let w_sat = World { route: route_sat, ..w_wed };
    let later = delivery_sale(&pool, &w_sat, w_sat.far_store, "2026-12-26", &[(1, None)]).await;

    let (bytes, doc) = beto(&pool, true).await;
    assert_eq!(doc["capabilities"]["deliveryDetail"], 1);
    let mon_tue = &doc["weeks"]["2"][0];
    assert_eq!(mon_tue["saleId"], today.to_string());
    assert_eq!(mon_tue["phone"], "3000000001");
    assert_eq!(mon_tue["address"], "Calle 1 # 2-01, Centro, Zona Demo");
    assert_eq!((mon_tue["latitude"].as_f64(), mon_tue["longitude"].as_f64()), (Some(4.60971), Some(-74.08175)));
    let items = mon_tue["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["name"], "Arroz (caja x24)");
    assert_eq!(items[0]["quantity"], 3);
    assert!(items[0].get("quantityMilli").is_none());
    assert_eq!((items[1]["quantity"].clone(), items[1]["quantityMilli"].clone()), (json!(3), json!(2500)));
    assert!(items[0]["lineId"].as_str().unwrap().parse::<i32>().is_ok());
    assert!(items[0]["productId"].as_str().is_some());
    // Mañana también lleva renglones.
    assert_eq!(doc["weeks"]["3"][0]["saleId"], tomorrow.to_string());
    assert_eq!(doc["weeks"]["3"][0]["items"].as_array().unwrap().len(), 1);
    // Lejos: también con renglones; teléfono corto y sin coordenadas se omiten.
    let far = &doc["weeks"]["6"][0];
    assert_eq!(far["saleId"], later.to_string());
    assert!(far["items"].is_array());
    for key in ["phone", "latitude", "longitude"] {
        assert!(far.get(key).is_none(), "{key}");
    }
    assert_eq!(far["address"], "Carrera 9");
    // Nada de precios ni costos en el archivo.
    let text = String::from_utf8(bytes).unwrap().to_lowercase();
    for forbidden in ["price", "unitprice", "cost", "stock", "5000", "3000\n"] {
        assert!(!text.contains(forbidden), "{forbidden}");
    }
}

/// Un solo viaje de consulta por publicación y archivo estable: sin cambios, mismos bytes y misma huella.
#[sqlx::test(migrations = "./migrations")]
async fn the_detail_is_stable_and_part_of_the_hash(pool: PgPool) {
    let w = world(&pool).await;
    let sale = delivery_sale(&pool, &w, w.near_store, "2026-12-22", &[(3, None)]).await;
    let a = publish::outputs_opts(&pool, now(), false, true).await.unwrap();
    let b = publish::outputs_opts(&pool, now(), false, true).await.unwrap();
    assert_eq!(a.iter().map(|o| &o.hash).collect::<Vec<_>>(), b.iter().map(|o| &o.hash).collect::<Vec<_>>());
    sqlx::query("UPDATE sale_items SET quantity = 4 WHERE sale_id = $1").bind(sale).execute(&pool).await.unwrap();
    let c = publish::outputs_opts(&pool, now(), false, true).await.unwrap();
    assert_ne!(a.iter().find(|o| o.target == "agenda:beto").unwrap().hash, c.iter().find(|o| o.target == "agenda:beto").unwrap().hash);
}

/// Pedidos enormes: el archivo no pasa de 400 KB, nunca se pierde una entrega y el detalle se
/// quita primero de las paradas más lejanas de la ruta.
#[sqlx::test(migrations = "./migrations")]
async fn a_huge_agenda_drops_detail_not_deliveries(pool: PgPool) {
    let w = world(&pool).await;
    for _ in 0..140 {
        let sale: i32 = sqlx::query_scalar("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, 9000, 9000) RETURNING id")
            .bind(w.near_store)
            .fetch_one(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, subtotal)
             SELECT $1, $2, 1, 3000, 3000 FROM generate_series(1, 60)",
        )
        .bind(sale)
        .bind(w.variant)
        .execute(&pool)
        .await
        .unwrap();
        deliveries::set_sale_delivery(&pool, sale, Some(day("2026-12-22")), Some(w.route)).await.unwrap();
    }
    let (bytes, doc) = beto(&pool, true).await;
    assert!(bytes.len() <= 400_000, "{} bytes", bytes.len());
    let monday = doc["weeks"]["2"].as_array().unwrap();
    assert_eq!(monday.len(), 140, "ninguna entrega se pierde");
    assert!(monday[0].get("items").is_some(), "la primera parada conserva su detalle");
    assert!(monday[139].get("items").is_none(), "la última lo pierde primero");
}

// ───────────────────────── Entrega parcial ─────────────────────────

async fn run(pool: &PgPool, results_list: Value) -> results::ResultsOutcome {
    let mut tx = pool.begin().await.unwrap();
    let outcome = results::import_from_payload(&mut tx, "movil-b", "exp-1", "beto", "Beto", &json!({ "deliveryResults": results_list })).await;
    tx.commit().await.unwrap();
    outcome
}

fn partial(id: &str, sale: i32, items: Value) -> Value {
    json!({ "id": id, "saleId": sale.to_string(), "status": "delivered", "partial": true, "items": items,
            "note": "Faltó: 1 Arroz", "at": "2026-12-22T10:30:00-05:00", "collected": 1000 })
}

const P1: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const P2: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

async fn lines(pool: &PgPool, sale: i32) -> Vec<i32> {
    sqlx::query_scalar("SELECT id FROM sale_items WHERE sale_id = $1 ORDER BY id").bind(sale).fetch_all(pool).await.unwrap()
}

async fn snapshot(pool: &PgPool, table: &str) -> String {
    sqlx::query_scalar(&format!("SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text, '[]') FROM {table} t"))
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_partial_delivery_is_only_recorded(pool: PgPool) {
    let w = world(&pool).await;
    let sale = delivery_sale(&pool, &w, w.near_store, "2026-12-22", &[(3, None), (3, Some(2500))]).await;
    let ids = lines(&pool, sale).await;
    let tables = ["sales", "sale_items", "sale_payments", "fiados", "product_variants", "inventory_movements", "customers"];
    let mut before = Vec::new();
    for t in tables {
        before.push(snapshot(&pool, t).await);
    }

    let list = json!([partial(P1, sale, json!([{ "lineId": ids[0].to_string(), "delivered": 2 }, { "lineId": ids[1], "delivered": 0, "deliveredMilli": 1500 }]))]);
    let outcome = run(&pool, list.clone()).await;
    assert_eq!((outcome.stored, outcome.rejected.len()), (1, 0), "{:?}", outcome.rejected);
    let (is_partial, record): (bool, Value) = sqlx::query_as("SELECT partial, partial_items FROM delivery_results WHERE id = $1::uuid").bind(P1).fetch_one(&pool).await.unwrap();
    assert!(is_partial);
    assert_eq!(record[0], json!({ "lineId": ids[0].to_string(), "name": "Arroz", "ordered_milli": 3000, "delivered_milli": 2000 }));
    assert_eq!(record[1]["ordered_milli"], 2500);
    assert_eq!(record[1]["delivered_milli"], 1500);
    let collected: Option<i64> = sqlx::query_scalar("SELECT collected FROM delivery_results WHERE id = $1::uuid").bind(P1).fetch_one(&pool).await.unwrap();
    assert_eq!(collected, Some(1000));

    // Ni ventas, ni stock, ni deuda, ni caja: nada más cambió.
    for (t, old) in tables.iter().zip(&before) {
        assert_eq!(&snapshot(&pool, t).await, old, "{t} cambió");
    }
    // Reenviar el mismo id no duplica; con otros renglones gana el primero.
    let again = run(&pool, json!([partial(P1, sale, json!([{ "lineId": ids[0].to_string(), "delivered": 0 }]))])).await;
    assert_eq!((again.stored, again.duplicates), (0, 1));
    let kept: Value = sqlx::query_scalar("SELECT partial_items FROM delivery_results WHERE id = $1::uuid").bind(P1).fetch_one(&pool).await.unwrap();
    assert_eq!(kept[0]["delivered_milli"], 2000);
    // Editar la venta después no cambia lo registrado.
    sqlx::query("UPDATE sale_items SET quantity = 9 WHERE id = $1").bind(ids[0]).execute(&pool).await.unwrap();
    let kept: Value = sqlx::query_scalar("SELECT partial_items FROM delivery_results WHERE id = $1::uuid").bind(P1).fetch_one(&pool).await.unwrap();
    assert_eq!(kept[0]["ordered_milli"], 3000);
}

#[sqlx::test(migrations = "./migrations")]
async fn bad_partials_are_rejected_one_by_one_with_a_reason(pool: PgPool) {
    let w = world(&pool).await;
    let sale = delivery_sale(&pool, &w, w.near_store, "2026-12-22", &[(3, None)]).await;
    let other = delivery_sale(&pool, &w, w.near_store, "2026-12-22", &[(1, None)]).await;
    let ids = lines(&pool, sale).await;
    let foreign = lines(&pool, other).await[0];
    let cases = [
        (json!([{ "lineId": ids[0].to_string(), "delivered": 4 }]), "más de lo pedido"),
        (json!([{ "lineId": foreign.to_string(), "delivered": 0 }]), "no existe"),
        (json!([{ "lineId": ids[0].to_string(), "delivered": 3 }]), "sin faltantes"),
        (json!([]), "sin renglones válidos"),
    ];
    let list: Vec<Value> = cases
        .iter()
        .enumerate()
        .map(|(i, (items, _))| partial(&format!("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb{i}"), sale, items.clone()))
        .collect();
    let outcome = run(&pool, Value::Array(list)).await;
    assert_eq!(outcome.stored, 0);
    assert_eq!(outcome.rejected.len(), 4);
    for ((_, expected), (_, reason)) in cases.iter().zip(&outcome.rejected) {
        assert!(reason.contains(expected), "{reason} ≠ {expected}");
    }
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM delivery_results").fetch_one(&pool).await.unwrap();
    assert_eq!(rows, 0);
    // La misma entrega bien hecha sí entra después de los rechazos.
    let ok = run(&pool, json!([partial(P2, sale, json!([{ "lineId": ids[0].to_string(), "delivered": 1 }]))])).await;
    assert_eq!(ok.stored, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn not_delivered_ignores_partial_and_plain_results_stay_as_before(pool: PgPool) {
    let w = world(&pool).await;
    let sale = delivery_sale(&pool, &w, w.near_store, "2026-12-22", &[(3, None)]).await;
    let ids = lines(&pool, sale).await;
    let mut not = partial(P1, sale, json!([{ "lineId": ids[0].to_string(), "delivered": 1 }]));
    not["status"] = json!("not_delivered");
    let plain = json!({ "id": P2, "saleId": sale.to_string(), "status": "delivered", "at": "2026-12-22T10:30:00-05:00" });
    let outcome = run(&pool, json!([not, plain])).await;
    assert_eq!(outcome.stored, 2);
    let flags: Vec<(bool, Option<Value>)> = sqlx::query_as("SELECT partial, partial_items FROM delivery_results ORDER BY id").fetch_all(&pool).await.unwrap();
    assert_eq!(flags, vec![(false, None), (false, None)]);
    // La pantalla de la semana lee el parcial sin cambios en lo demás.
    let week = service::week_results(&pool, day("2026-12-21")).await.unwrap();
    assert_eq!(week.len(), 1);
    assert!(!week[0].partial);
}

#[sqlx::test(migrations = "./migrations")]
async fn scheduling_by_route_picks_the_next_route_day_of_each_store(pool: PgPool) {
    let w = world(&pool).await; // ruta «Norte» de los martes con las dos tiendas
    let sale = |store: Option<i32>| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i32>("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, 9000, 9000) RETURNING id")
                .bind(store)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    let with_route = sale(Some(w.near_store)).await;
    let without_store = sale(None).await;
    assert_eq!(deliveries::schedule_by_route(&pool).await.unwrap(), 1);

    let (date, route, ahead): (NaiveDate, i32, i32) = sqlx::query_as(
        "SELECT delivery_date, delivery_route_id, delivery_date - (created_at AT TIME ZONE 'America/Bogota')::DATE FROM sales WHERE id = $1",
    )
    .bind(with_route)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(chrono::Datelike::weekday(&date), chrono::Weekday::Tue);
    assert_eq!(route, w.route);
    assert!((1..=7).contains(&ahead), "siempre después del día de la venta: {ahead}");
    let other: Option<NaiveDate> = sqlx::query_scalar("SELECT delivery_date FROM sales WHERE id = $1").bind(without_store).fetch_one(&pool).await.unwrap();
    assert_eq!(other, None);
    // Repetirlo no cambia nada.
    assert_eq!(deliveries::schedule_by_route(&pool).await.unwrap(), 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_day_rule_and_add_to_route_decide_the_delivery_day(pool: PgPool) {
    let w = world(&pool).await; // «Norte» (martes) con las dos tiendas
    let friday = deliveries::save_route(&pool, deliveries::SaveRouteDto { id: None, weekday: 5, name: "Viernes".into(), driver_id: None, is_active: true }).await.unwrap();
    let sale: i32 = sqlx::query_scalar("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, 9000, 9000) RETURNING id")
        .bind(w.near_store)
        .fetch_one(&pool)
        .await
        .unwrap();
    // Regla: lo de cualquier día se entrega el viernes. La tienda todavía no está en la ruta del viernes.
    for day in 1..=7 {
        deliveries::save_day_rule(&pool, day, Some(5)).await.unwrap();
    }
    assert_eq!(deliveries::schedule_by_route(&pool).await.unwrap(), 0);
    assert_eq!(deliveries::add_store_to_route(&pool, friday, sale).await.unwrap(), 1);
    let (date, route): (NaiveDate, i32) = sqlx::query_as("SELECT delivery_date, delivery_route_id FROM sales WHERE id = $1")
        .bind(sale)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!((chrono::Datelike::weekday(&date), route), (chrono::Weekday::Fri, friday));

    // Elegir al trabajador en la ruta usa su entregador; uno sin entregador lo crea y lo vincula.
    deliveries::set_route_worker(&pool, friday, "beto").await.unwrap();
    field::save_worker(&pool, SaveFieldWorkerDto { id: "ana".into(), name: "Ana".into(), role: "Vendedor".into(), is_active: true }).await.unwrap();
    deliveries::set_route_worker(&pool, friday, "ana").await.unwrap();
    let routes = deliveries::list_routes(&pool).await.unwrap();
    let saved = routes.iter().find(|r| r.id == friday).unwrap();
    assert_eq!(saved.driver_worker_id.as_deref(), Some("ana"));
    assert_eq!(saved.driver_name.as_deref(), Some("Ana"));
}
