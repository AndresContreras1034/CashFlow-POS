//! Agenda semanal por trabajador, su publicación y los resultados de entrega.

use std::borrow::Cow;

use chrono::NaiveDate;
use ed25519_dalek::{Signer, SigningKey};
use pos_lib::modules::agenda::{plan::AgendaItemInput, publish, results, service};
use pos_lib::modules::deliveries::service as deliveries;
use pos_lib::modules::field_team::service::{self as field, SaveFieldWorkerDto};
use pos_lib::modules::sales::{
    workday_devices::{self, PairDeviceDto},
    workday_import::import_workday_sales,
};
use serde_json::{json, Value};
use sqlx::{migrate::Migrator, PgPool};

static ALL: Migrator = sqlx::migrate!("./migrations");

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

async fn worker(pool: &PgPool, id: &str) {
    field::save_worker(
        pool,
        SaveFieldWorkerDto { id: id.into(), name: format!("Trabajador {id}"), role: "Vendedor de ruta".into(), is_active: true },
    )
    .await
    .unwrap();
}

async fn customer(pool: &PgPool, name: &str, owner: Option<&str>) -> i32 {
    let id: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ($1) RETURNING id")
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap();
    if let Some(owner) = owner {
        field::assign_store(pool, id, Some(owner.into())).await.unwrap();
    }
    id
}

async fn sale(pool: &PgPool, total: i64, customer: Option<i32>) -> i32 {
    sqlx::query_scalar("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, $2, $2) RETURNING id")
        .bind(customer)
        .bind(total)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn visit(store: i32) -> AgendaItemInput {
    AgendaItemInput { id: None, kind: "visit".into(), store_id: Some(store), text: None, active: true }
}

fn task(text: &str) -> AgendaItemInput {
    AgendaItemInput { id: None, kind: "task".into(), store_id: None, text: Some(text.into()), active: true }
}

async fn snapshot(pool: &PgPool, table: &str) -> String {
    sqlx::query_scalar(&format!(
        "SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text, '[]') FROM {table} t"
    ))
    .fetch_one(pool)
    .await
    .unwrap()
}

// ───────────────────────── Migración ─────────────────────────

#[sqlx::test(migrations = false)]
async fn migration_068_is_additive_and_keeps_existing_data(pool: PgPool) {
    let before = Migrator {
        migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 64).cloned().collect()),
        ..Migrator::DEFAULT
    };
    before.run(&pool).await.unwrap();
    worker(&pool, "w1").await;
    let store = customer(&pool, "Tienda vieja", Some("w1")).await;
    let sale_id = sale(&pool, 12_345, Some(store)).await;
    let tables = ["sales", "customers", "field_workers", "route_assignments"];
    let mut old = Vec::new();
    for t in tables {
        old.push(snapshot(&pool, t).await);
    }
    ALL.run(&pool).await.unwrap();
    for (t, before) in tables.iter().zip(old) {
        assert_eq!(snapshot(&pool, t).await, before, "{t} cambió");
    }
    for t in ["worker_agenda_items", "agenda_driver_links", "delivery_results"] {
        let n: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {t}")).fetch_one(&pool).await.unwrap();
        assert_eq!(n, 0);
    }
    let total: i64 = sqlx::query_scalar("SELECT total FROM sales WHERE id = $1").bind(sale_id).fetch_one(&pool).await.unwrap();
    assert_eq!(total, 12_345);
}

// ───────────────────────── Agenda ─────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn a_client_can_be_split_across_days_and_the_order_is_kept(pool: PgPool) {
    worker(&pool, "ana").await;
    let a = customer(&pool, "Tienda A", Some("ana")).await;
    let b = customer(&pool, "Tienda B", Some("ana")).await;
    service::save_day(&pool, "ana", 1, vec![visit(b), task("cobrar factura a X"), visit(a)]).await.unwrap();
    service::save_day(&pool, "ana", 3, vec![visit(a)]).await.unwrap();

    let view = service::get_agenda(&pool, Some("ana".into()), None, day("2026-12-21")).await.unwrap();
    assert_eq!(view.role, "seller");
    assert!(view.publishable);
    let monday: Vec<_> = view.days[0].items.iter().map(|i| (i.kind.as_str(), i.store_id, i.text.clone())).collect();
    assert_eq!(monday, [("visit", Some(b), None), ("task", None, Some("cobrar factura a X".into())), ("visit", Some(a), None)]);
    assert_eq!(view.days[2].items.len(), 1);
    assert!(view.days[1].items.is_empty());
    assert_eq!(view.assignable_stores.len(), 2);

    // Reordenar: se guarda el nuevo orden y se conservan los ids.
    let ids: Vec<_> = view.days[0].items.iter().map(|i| i.id).collect();
    let reordered: Vec<AgendaItemInput> = [2usize, 0, 1]
        .iter()
        .map(|&i| {
            let it = &view.days[0].items[i];
            AgendaItemInput { id: Some(it.id), kind: it.kind.clone(), store_id: it.store_id, text: it.text.clone(), active: true }
        })
        .collect();
    service::save_day(&pool, "ana", 1, reordered).await.unwrap();
    let again = service::get_agenda(&pool, Some("ana".into()), None, day("2026-12-21")).await.unwrap();
    assert_eq!(again.days[0].items.iter().map(|i| i.id).collect::<Vec<_>>(), [ids[2], ids[0], ids[1]]);
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_days_are_rejected_without_losing_the_previous_one(pool: PgPool) {
    worker(&pool, "ana").await;
    worker(&pool, "luis").await;
    let mine = customer(&pool, "Mía", Some("ana")).await;
    let other = customer(&pool, "De Luis", Some("luis")).await;
    let free = customer(&pool, "Sin asignar", None).await;
    service::save_day(&pool, "ana", 2, vec![visit(mine)]).await.unwrap();
    for bad in [vec![visit(other)], vec![visit(free)], vec![visit(mine), visit(mine)], vec![task(" ")], vec![visit(9999)]] {
        assert!(service::save_day(&pool, "ana", 2, bad).await.is_err());
    }
    assert!(service::save_day(&pool, "ana", 8, vec![]).await.is_err());
    assert!(service::save_day(&pool, "nadie", 2, vec![]).await.unwrap_err().to_string().contains("no existe"));
    let view = service::get_agenda(&pool, Some("ana".into()), None, day("2026-12-21")).await.unwrap();
    assert_eq!(view.days[1].items.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn copying_a_day_merges_or_replaces(pool: PgPool) {
    worker(&pool, "ana").await;
    let a = customer(&pool, "A", Some("ana")).await;
    let b = customer(&pool, "B", Some("ana")).await;
    service::save_day(&pool, "ana", 1, vec![visit(a), task("llevar muestras"), visit(b)]).await.unwrap();
    service::save_day(&pool, "ana", 4, vec![visit(b), task("otro")]).await.unwrap();

    // Sumar: B ya estaba en el jueves, no se repite.
    assert_eq!(service::copy_day(&pool, "ana", 1, 4, false).await.unwrap(), 4);
    let view = service::get_agenda(&pool, Some("ana".into()), None, day("2026-12-21")).await.unwrap();
    let thursday: Vec<_> = view.days[3].items.iter().map(|i| (i.store_id, i.text.clone())).collect();
    assert_eq!(thursday, [(Some(b), None), (None, Some("otro".into())), (Some(a), None), (None, Some("llevar muestras".into()))]);
    // El lunes sigue igual y con ids distintos a los del jueves.
    assert_eq!(view.days[0].items.len(), 3);
    assert!(view.days[0].items.iter().all(|m| view.days[3].items.iter().all(|t| t.id != m.id)));

    // Reemplazar.
    assert_eq!(service::copy_day(&pool, "ana", 1, 4, true).await.unwrap(), 3);
    let view = service::get_agenda(&pool, Some("ana".into()), None, day("2026-12-21")).await.unwrap();
    assert_eq!(view.days[3].items.len(), 3);
    assert!(service::copy_day(&pool, "ana", 1, 1, true).await.is_err());
}

// ───────────────────────── Publicación ─────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn the_published_agenda_has_the_exact_schema_and_no_sensitive_data(pool: PgPool) {
    worker(&pool, "ana").await;
    worker(&pool, "beto").await;
    let s1 = customer(&pool, "Tienda Uno", Some("ana")).await;
    let s2 = customer(&pool, "Tienda Dos", Some("ana")).await;
    let far = customer(&pool, "Tienda Lejos", None).await;
    service::save_day(&pool, "ana", 1, vec![visit(s1), task("llevar muestras")]).await.unwrap();
    service::save_day(&pool, "ana", 5, vec![visit(s1), visit(s2)]).await.unwrap();
    // Una tienda que dejó de ser de ana ya no se publica.
    field::assign_store(&pool, s2, Some("beto".into())).await.unwrap();

    // Entregador Luis, vinculado a beto: dos ventas en su ruta del martes 2026-12-22.
    let driver = deliveries::save_driver(
        &pool,
        deliveries::SaveDriverDto { id: None, name: "Luis".into(), phone: None, vehicle: None, notes: None, is_active: true },
    )
    .await
    .unwrap();
    let route = deliveries::save_route(&pool, deliveries::SaveRouteDto { id: None, weekday: 2, name: "Norte".into(), driver_id: Some(driver.id), is_active: true })
        .await
        .unwrap();
    deliveries::set_route_stops(&pool, route, vec![s2, far]).await.unwrap();
    let paid = sale(&pool, 10_000, Some(far)).await;
    let owed = sale(&pool, 25_000, Some(s2)).await;
    sqlx::query("INSERT INTO sale_payments (sale_id, method, amount) VALUES ($1, 'cash', 10000)").bind(paid).execute(&pool).await.unwrap();
    deliveries::set_sale_delivery(&pool, paid, Some(day("2026-12-22")), Some(route)).await.unwrap();
    deliveries::set_sale_delivery(&pool, owed, Some(day("2026-12-22")), Some(route)).await.unwrap();
    // Sin ruta: no es de ningún entregador.
    let loose = sale(&pool, 500, None).await;
    deliveries::set_sale_delivery(&pool, loose, Some(day("2026-12-22")), None).await.unwrap();
    service::link_driver(&pool, driver.id, Some("beto".into())).await.unwrap();
    assert!(service::link_driver(&pool, driver.id + 1, Some("beto".into())).await.is_err());

    let now = day("2026-12-22").and_hms_opt(8, 0, 0).unwrap();
    let outs = publish::outputs(&pool, now).await.unwrap();
    assert_eq!(outs.len(), 2);
    let ana = outs.iter().find(|o| o.relative_path == "configuracion/ana/agenda.json").unwrap();
    let doc: Value = serde_json::from_slice(&ana.bytes).unwrap();
    assert_eq!(doc["version"], 1);
    assert_eq!(doc["workerId"], "ana");
    assert_eq!(doc["role"], "seller");
    assert!(doc["updatedAt"].as_str().unwrap().ends_with('Z'));
    let keys: Vec<_> = doc["weeks"].as_object().unwrap().keys().cloned().collect();
    assert_eq!(keys, ["1", "2", "3", "4", "5", "6", "7"]);
    assert_eq!(doc["weeks"]["1"][0], json!({"id": doc["weeks"]["1"][0]["id"], "kind": "visit", "storeId": s1.to_string(), "storeName": "Tienda Uno", "position": 1}));
    assert_eq!(doc["weeks"]["1"][1]["text"], "llevar muestras");
    assert_eq!(doc["weeks"]["5"].as_array().unwrap().len(), 1); // s2 ya no es suya
    assert!(uuid::Uuid::parse_str(doc["weeks"]["1"][0]["id"].as_str().unwrap()).is_ok());

    let beto = outs.iter().find(|o| o.relative_path == "configuracion/beto/agenda.json").unwrap();
    let doc: Value = serde_json::from_slice(&beto.bytes).unwrap();
    assert_eq!(doc["role"], "deliverer");
    let tuesday = doc["weeks"]["2"].as_array().unwrap();
    assert_eq!(tuesday.len(), 2);
    // Orden de la ruta: Tienda Dos (parada 1) antes que Lejos (parada 2).
    assert_eq!(tuesday[0]["kind"], "delivery");
    assert_eq!(tuesday[0]["saleId"], owed.to_string());
    assert_eq!(tuesday[0]["saleRef"], format!("#{owed}"));
    assert_eq!(tuesday[0]["amountDue"], 25_000);
    assert_eq!(tuesday[0]["storeName"], "Tienda Dos");
    assert!(tuesday[1].get("amountDue").is_none(), "pagada por completo: nada por cobrar");
    assert_eq!(tuesday[1]["position"], 2);
    let text = String::from_utf8(beto.bytes.clone()).unwrap().to_lowercase();
    for forbidden in ["salary", "sueldo", "cost", "nómina", "payroll", "phone", "vehicle"] {
        assert!(!text.contains(forbidden), "{forbidden}");
    }

    // Idempotente: el mismo contenido da la misma huella aunque pase el tiempo.
    let later = publish::outputs(&pool, now.checked_add_signed(chrono::Duration::seconds(5)).unwrap()).await.unwrap();
    for o in &outs {
        assert_eq!(later.iter().find(|l| l.target == o.target).unwrap().hash, o.hash);
    }
    // Una entrega ya entregada sale del archivo.
    sqlx::query(
        "INSERT INTO delivery_results (id, device_id, export_id, worker_id, worker_name, sale_id, status, at)
         VALUES (gen_random_uuid(), 'd', 'e', 'beto', 'Beto', $1, 'delivered', NOW())",
    )
    .bind(owed)
    .execute(&pool)
    .await
    .unwrap();
    let after = publish::outputs(&pool, now).await.unwrap();
    let beto = after.iter().find(|o| o.target == "agenda:beto").unwrap();
    let doc: Value = serde_json::from_slice(&beto.bytes).unwrap();
    assert_eq!(doc["weeks"]["2"].as_array().unwrap().len(), 1);
}

/// Capacidades que el PC declara al celular (contrato de capacidades): van en la agenda de
/// TODOS los trabajadores, también los que no tienen tareas ni entregas.
#[sqlx::test(migrations = "./migrations")]
async fn every_published_agenda_declares_the_pc_capabilities(pool: PgPool) {
    worker(&pool, "sin_tareas").await;
    worker(&pool, "con_tareas").await;
    let store = customer(&pool, "Tienda Uno", Some("con_tareas")).await;
    service::save_day(&pool, "con_tareas", 1, vec![visit(store)]).await.unwrap();

    let now = day("2026-12-22").and_hms_opt(8, 0, 0).unwrap();
    let outs = publish::outputs(&pool, now).await.unwrap();
    assert_eq!(outs.len(), 2);
    for out in &outs {
        let doc: Value = serde_json::from_slice(&out.bytes).unwrap();
        assert_eq!(
            doc["capabilities"],
            json!({ "fiados": 1, "saleEdits": 1, "returnAttribution": 1, "regret": 1, "relayAutoLink": 1, "deliveryDetail": 1, "rolePerDay": 1 }),
            "{}",
            out.relative_path
        );
    }
}

// ───────────────────────── Resultados de entrega ─────────────────────────

fn workday(export_id: &str, results: Option<Value>) -> Value {
    let mut file = json!({
        "schema_version": 1,
        "export_id": export_id,
        "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-b" },
        "worker": { "id": "beto", "name": "Beto Mora" },
        "route": null,
        "shift": {
            "id": format!("shift-{export_id}"),
            "opened_at": "2026-12-22T09:00:00-05:00", "closed_at": "2026-12-22T17:00:00-05:00",
            "timezone": "America/Bogota", "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [],
        "visits": [],
        "sales": [],
        "summary": { "visits_count": 0, "sales_count": 0, "sales_total": 0 }
    });
    if let Some(results) = results {
        file["deliveryResults"] = results;
    }
    file
}

fn result(id: &str, sale: &str, status: &str) -> Value {
    json!({ "id": id, "saleId": sale, "status": status, "at": "2026-12-22T10:30:00-05:00" })
}

const R1: &str = "11111111-1111-4111-8111-111111111111";
const R2: &str = "22222222-2222-4222-8222-222222222222";

async fn stored(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM delivery_results").fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_workday_without_the_field_imports_as_always(pool: PgPool) {
    let report = import_workday_sales(&pool, workday("exp-1", None)).await.unwrap();
    assert!(!report.replayed);
    assert_eq!(stored(&pool).await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn results_are_stored_idempotent_and_never_touch_sales_or_stock(pool: PgPool) {
    let store = customer(&pool, "Tienda", None).await;
    let sold = sale(&pool, 77_000, Some(store)).await;
    let before: String = sqlx::query_scalar("SELECT to_jsonb(s)::text FROM sales s WHERE id = $1").bind(sold).fetch_one(&pool).await.unwrap();
    let movements: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM inventory_movements").fetch_one(&pool).await.unwrap();

    let mut ok = result(R1, &sold.to_string(), "delivered");
    ok["collected"] = json!(77_000);
    let mut no = result(R2, &sold.to_string(), "not_delivered");
    no["reason"] = json!("closed");
    no["note"] = json!("Estaba cerrado");
    no["collected"] = json!(5);
    no["at"] = json!("2026-12-22T09:00:00-05:00");
    import_workday_sales(&pool, workday("exp-1", Some(json!([ok.clone(), no])))).await.unwrap();
    assert_eq!(stored(&pool).await, 2);
    // El mismo resultado dentro de otro archivo no se duplica.
    import_workday_sales(&pool, workday("exp-2", Some(json!([ok])))).await.unwrap();
    assert_eq!(stored(&pool).await, 2);
    // Reimportar el mismo archivo es una repetición.
    let again = import_workday_sales(&pool, workday("exp-1", Some(json!([result(R1, &sold.to_string(), "delivered")])))).await;
    assert!(again.is_err() || again.unwrap().replayed); // contenido distinto con el mismo export_id se rechaza

    let collected: Option<i64> = sqlx::query_scalar("SELECT collected FROM delivery_results WHERE id = $1::uuid").bind(R2).fetch_one(&pool).await.unwrap();
    assert_eq!(collected, None, "no se cobra lo que no se entregó");
    let after: String = sqlx::query_scalar("SELECT to_jsonb(s)::text FROM sales s WHERE id = $1").bind(sold).fetch_one(&pool).await.unwrap();
    assert_eq!(before, after);
    let movements_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM inventory_movements").fetch_one(&pool).await.unwrap();
    assert_eq!(movements, movements_after);

    // «Entregas de la semana»: el último resultado por venta (el de las 10:30, entregada).
    deliveries::set_sale_delivery(&pool, sold, Some(day("2026-12-22")), None).await.unwrap();
    let week = service::week_results(&pool, day("2026-12-21")).await.unwrap();
    assert_eq!(week.len(), 1);
    assert_eq!((week[0].status.as_str(), week[0].collected, week[0].worker_name.as_str()), ("delivered", Some(77_000), "Beto Mora"));
    assert!(service::week_results(&pool, day("2026-12-28")).await.unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_results_do_not_block_the_workday(pool: PgPool) {
    let store = customer(&pool, "Tienda", None).await;
    let sold = sale(&pool, 1_000, Some(store)).await;
    let cancelled = sale(&pool, 1_000, None).await;
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 'test', void_reason = 'prueba' WHERE id = $1").bind(cancelled).execute(&pool).await.unwrap();
    let list = json!([
        result("no-uuid", &sold.to_string(), "delivered"),
        result(R1, "99999", "delivered"),
        result("33333333-3333-4333-8333-333333333333", &cancelled.to_string(), "delivered"),
        result("44444444-4444-4444-8444-444444444444", &sold.to_string(), "quizás"),
        "texto suelto",
        result(R2, &sold.to_string(), "delivered"),
    ]);
    let report = import_workday_sales(&pool, workday("exp-1", Some(list))).await.unwrap();
    assert!(report.rejected.is_empty());
    assert_eq!(stored(&pool).await, 1);
    // Un campo que no es lista tampoco bloquea.
    import_workday_sales(&pool, workday("exp-2", Some(json!("roto")))).await.unwrap();
    assert_eq!(stored(&pool).await, 1);

    // Directo: el resumen dice qué pasó con cada uno.
    let mut tx = pool.begin().await.unwrap();
    let list = json!({ "deliveryResults": [result(R2, &sold.to_string(), "delivered"), result("zz", "1", "delivered")] });
    let outcome = results::import_from_payload(&mut tx, "d", "e", "w", "W", &list).await;
    assert_eq!((outcome.received, outcome.stored, outcome.duplicates, outcome.rejected.len()), (2, 0, 1, 1));
    tx.commit().await.unwrap();
}

fn sign(seed: u8, payload: &Value) -> Value {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let text = payload.to_string();
    json!({
        "format": "cashflow-signed-workday", "format_version": 1, "algorithm": "ed25519",
        "public_key": hex::encode(key.verifying_key().to_bytes()),
        "signature": hex::encode(key.sign(text.as_bytes()).to_bytes()),
        "payload": text,
    })
}

#[sqlx::test(migrations = "./migrations")]
async fn results_travel_inside_the_signed_workday(pool: PgPool) {
    let store = customer(&pool, "Tienda", None).await;
    let sold = sale(&pool, 1_000, Some(store)).await;
    workday_devices::set_require_signature(&pool, true).await.unwrap();
    let public = hex::encode(SigningKey::from_bytes(&[9; 32]).verifying_key().to_bytes());
    workday_devices::pair_device(&pool, PairDeviceDto { device_id: "movil-b".into(), public_key: public, label: None }).await.unwrap();

    let file = workday("exp-1", Some(json!([result(R1, &sold.to_string(), "delivered")])));
    // Alterar el resultado después de firmar invalida todo el archivo.
    let mut tampered = sign(9, &file);
    let text = tampered["payload"].as_str().unwrap().replace("\"delivered\"", "\"not_delivered\"");
    tampered["payload"] = json!(text);
    assert!(import_workday_sales(&pool, tampered).await.is_err());
    assert_eq!(stored(&pool).await, 0);
    // Un archivo sin firma tampoco entra cuando la firma es obligatoria.
    assert!(import_workday_sales(&pool, file.clone()).await.is_err());
    assert_eq!(stored(&pool).await, 0);

    let report = import_workday_sales(&pool, sign(9, &file)).await.unwrap();
    assert!(report.signed);
    assert_eq!(stored(&pool).await, 1);
}
