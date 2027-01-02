//! Simulación a volumen del ciclo de rutas: 350 productos, 60 tiendas, un vendedor que también
//! entrega, una semana de ventas (300), la agenda que recibe el celular, lo que marca al entregar y
//! el reenvío de los mismos archivos.

use chrono::{Datelike, Duration, Local, Utc};
use pos_lib::modules::{
    agenda::{publish, service as agenda},
    deliveries::service as deliveries,
    sales::workday_import::import_workday_sales,
};
use serde_json::{json, Value};
use sqlx::PgPool;

const PRODUCTS: i64 = 350;
const STORES: i32 = 60;
const DAYS: i64 = 6;
const SALES_PER_DAY: i64 = 50;
const STOCK: i64 = 10_000;
const PRICE: i64 = 250_000;

fn stamp(at: chrono::DateTime<Utc>) -> String {
    at.with_timezone(&chrono::FixedOffset::west_opt(5 * 3600).unwrap())
        .format("%Y-%m-%dT%H:%M:%S-05:00")
        .to_string()
}

fn workday(name: &str, at: chrono::DateTime<Utc>, sales: Vec<Value>, results: Vec<Value>) -> Value {
    let total: i64 = sales.iter().map(|s| s["total"].as_i64().unwrap()).sum();
    let mut day = json!({
        "schema_version": 1,
        "export_id": format!("exp-{name}"),
        "exported_at": stamp(at),
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": { "id": name, "opened_at": stamp(at - Duration::hours(8)), "closed_at": stamp(at),
                   "timezone": "America/Bogota", "start_location": null, "end_location": null, "breaks": [] },
        "cash": null,
        "customers_registered": [],
        "visits": [],
        "summary": { "visits_count": 0, "sales_count": sales.len(), "sales_total": total },
        "sales": sales,
    });
    if !results.is_empty() {
        day["deliveryResults"] = json!(results);
    }
    day
}

async fn seed(pool: &PgPool) -> Vec<i32> {
    sqlx::query("INSERT INTO field_workers (id, name, role) VALUES ('w1', 'Andrés Rojas', 'Vendedor y repartidor')")
        .execute(pool)
        .await
        .unwrap();
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    for index in 0..PRODUCTS {
        let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category)
            .bind(format!("Dulce surtido número {index}"))
            .fetch_one(pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
             VALUES ($1, '{}'::jsonb, $2, $3, $4)",
        )
        .bind(product)
        .bind(format!("77{index:011}"))
        .bind(PRICE)
        .bind(i32::try_from(STOCK).unwrap())
        .execute(pool)
        .await
        .unwrap();
    }
    let mut stores = Vec::new();
    for index in 0..STORES {
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO customers (name, address, phone) VALUES ($1, $2, '3001234567') RETURNING id",
        )
        .bind(format!("Tienda número {index} de la señora María"))
        .bind(format!("Carrera {index} # 10-20, Barrio Centro, Soacha"))
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, 'w1')")
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
        stores.push(id);
    }
    stores
}

/// Las agendas que el PC publicaría ahora.
async fn published(pool: &PgPool) -> (Value, usize) {
    let out = publish::outputs(pool, Local::now().naive_local()).await.unwrap();
    assert_eq!(out.len(), 1);
    (serde_json::from_slice(&out[0].bytes).unwrap(), out[0].bytes.len())
}

fn delivery_entries(agenda: &Value) -> Vec<&Value> {
    agenda["weeks"]
        .as_object()
        .unwrap()
        .values()
        .flat_map(|day| day.as_array().unwrap())
        .filter(|entry| entry["kind"] == "delivery")
        .collect()
}

fn entry_sale(entry: &Value) -> Option<i32> {
    entry["saleId"].as_str().and_then(|s| s.parse().ok()).or_else(|| entry["saleId"].as_i64().and_then(|n| i32::try_from(n).ok()))
}

#[sqlx::test(migrations = "./migrations")]
async fn a_month_sized_route_cycle_keeps_every_figure(pool: PgPool) {
    let stores = seed(&pool).await;
    // Seis rutas (una por día) con diez tiendas cada una, en orden inverso al de creación.
    let today = Local::now().date_naive();
    let today_weekday = i16::try_from(today.weekday().number_from_monday()).unwrap();
    for (index, chunk) in stores.chunks(10).enumerate() {
        let weekday = (today_weekday - 1 + i16::try_from(index).unwrap()) % 7 + 1;
        let route = deliveries::save_route(&pool, deliveries::SaveRouteDto {
            id: None, weekday, name: format!("Ruta {index}"), driver_id: None, is_active: true,
        })
        .await
        .unwrap();
        let mut order = chunk.to_vec();
        order.reverse();
        deliveries::set_route_stops(&pool, route, order).await.unwrap();
        deliveries::set_route_worker(&pool, route, "w1").await.unwrap();
    }

    // 6 jornadas de 50 ventas, 3 renglones cada una.
    let mut sold = vec![0i64; usize::try_from(PRODUCTS).unwrap()];
    let mut files = Vec::new();
    for day in 0..DAYS {
        let at = Utc::now() - Duration::days(DAYS - 1 - day) - Duration::minutes(5);
        let mut sales = Vec::new();
        for n in 0..SALES_PER_DAY {
            let serial = day * SALES_PER_DAY + n;
            let items: Vec<Value> = (0..3)
                .map(|line| {
                    let product = (serial * 7 + line * 101) % PRODUCTS;
                    let quantity = 1 + (serial + line) % 4;
                    sold[usize::try_from(product).unwrap()] += quantity;
                    json!({ "barcode": format!("77{product:011}"), "name": format!("Dulce surtido número {product}"),
                            "quantity": quantity, "unit_price": PRICE, "discount": 0, "tax": 0,
                            "subtotal": quantity * PRICE })
                })
                .collect();
            let total: i64 = items.iter().map(|i| i["subtotal"].as_i64().unwrap()).sum();
            let store = stores[usize::try_from(serial).unwrap() % stores.len()];
            sales.push(json!({
                "id": format!("sale-{serial}"), "local_id": serial + 1, "invoice": format!("W1-{serial}"),
                "visit_id": null, "customer_key": format!("TDA:{store}"),
                "created_at": stamp(at - Duration::minutes(SALES_PER_DAY - n)),
                "observations": null, "status": "completed", "subtotal": total, "discount": 0, "tax": 0,
                "total": total, "items": items, "payments": [{ "method": "cash", "amount": total }],
            }));
        }
        files.push(workday(&format!("shift-{day}"), at, sales, Vec::new()));
    }

    let started = std::time::Instant::now();
    for file in &files {
        let report = import_workday_sales(&pool, file.clone()).await.unwrap();
        assert_eq!(report.rejected, vec![], "{}", report.export_id);
        assert_eq!(report.imported.len(), 50);
    }
    println!("TIEMPO importar 300 ventas: {:?}", started.elapsed());

    for (product, quantity) in sold.iter().enumerate() {
        let stock: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1")
            .bind(format!("77{product:011}"))
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(i64::from(stock), STOCK - quantity, "producto {product}");
    }

    // Toda venta queda programada, en la ruta de su tienda, en su día y dentro de la semana que sigue.
    let unscheduled: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales WHERE delivery_date IS NULL")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(unscheduled, 0, "ventas sin entrega programada");
    let wrong: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sales s JOIN delivery_routes r ON r.id = s.delivery_route_id
          WHERE EXTRACT(ISODOW FROM s.delivery_date)::INT <> r.weekday
             OR s.delivery_date < (NOW() AT TIME ZONE 'America/Bogota')::DATE
             OR s.delivery_date > (NOW() AT TIME ZONE 'America/Bogota')::DATE + 7
             OR NOT EXISTS (SELECT 1 FROM delivery_route_stops st WHERE st.route_id = r.id AND st.customer_id = s.customer_id)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(wrong, 0, "entregas mal programadas");

    // Desde las 6 p. m. lo de hoy ya no alcanza y pasa a la otra semana: se devuelve para simular el día.
    if chrono::Timelike::hour(&Local::now()) >= 18 {
        sqlx::query("UPDATE sales SET delivery_date = delivery_date - 7 WHERE delivery_date = $1")
            .bind(today + Duration::days(7))
            .execute(&pool)
            .await
            .unwrap();
    }

    let started = std::time::Instant::now();
    let (agenda_now, size) = published(&pool).await;
    let entries = delivery_entries(&agenda_now);
    println!("TIEMPO publicar: {:?}; entregas {}; {size} bytes", started.elapsed(), entries.len());
    println!(
        "DETALLE con pedido {}, recortadas {}",
        entries.iter().filter(|e| e["items"].as_array().is_some_and(|i| !i.is_empty())).count(),
        entries.iter().filter(|e| e["itemsTruncated"] == true).count()
    );
    let in_window: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sales WHERE delivery_date BETWEEN $1 AND $2",
    )
    .bind(today)
    .bind(today + Duration::days(6))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(entries.len(), usize::try_from(in_window).unwrap());
    assert!(size < 512 * 1024, "el celular rechaza más de 512 KB");

    // Dentro de cada día van en el orden de la ruta.
    for (weekday, day) in agenda_now["weeks"].as_object().unwrap() {
        let positions: Vec<i32> = {
            let mut out = Vec::new();
            for entry in day.as_array().unwrap().iter().filter(|e| e["kind"] == "delivery") {
                let sale = entry["saleId"].as_str().and_then(|s| s.parse::<i32>().ok())
                    .or_else(|| entry["saleId"].as_i64().and_then(|n| i32::try_from(n).ok()))
                    .unwrap();
                out.push(sqlx::query_scalar(
                    "SELECT st.position FROM sales s JOIN delivery_route_stops st
                       ON st.route_id = s.delivery_route_id AND st.customer_id = s.customer_id WHERE s.id = $1",
                )
                .bind(sale)
                .fetch_one(&pool)
                .await
                .unwrap());
            }
            out
        };
        assert!(positions.windows(2).all(|w| w[0] <= w[1]), "día {weekday} fuera de orden: {positions:?}");
    }

    // Hoy: entrega la mitad y marca la otra como no entregada.
    let due: Vec<i32> = sqlx::query_scalar("SELECT id FROM sales WHERE delivery_date = $1 ORDER BY id")
        .bind(today)
        .fetch_all(&pool)
        .await
        .unwrap();
    println!("HOY por entregar: {}", due.len());
    assert!(!due.is_empty());
    let results: Vec<Value> = due
        .iter()
        .enumerate()
        .map(|(index, sale)| {
            let mut result = json!({ "id": uuid::Uuid::new_v4(), "saleId": sale.to_string(), "at": stamp(Utc::now()),
                                     "status": if index % 2 == 0 { "delivered" } else { "not_delivered" } });
            if index % 2 == 1 {
                result["reason"] = json!("closed");
            }
            result
        })
        .collect();
    let marks = workday("shift-entregas", Utc::now(), Vec::new(), results);
    let report = import_workday_sales(&pool, marks.clone()).await.unwrap();
    assert_eq!(report.rejected, vec![]);

    let delivered = due.len().div_ceil(2);
    let moved: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales WHERE id = ANY($1) AND delivery_date = $2")
        .bind(&due)
        .bind(today + Duration::days(7))
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(usize::try_from(moved).unwrap(), due.len() - delivered, "lo no entregado pasa a la otra semana");
    let (after, _) = published(&pool).await;
    let still_today = delivery_entries(&after)
        .iter()
        .filter(|e| {
            let id = e["saleId"].as_str().and_then(|s| s.parse::<i32>().ok()).or_else(|| e["saleId"].as_i64().and_then(|n| i32::try_from(n).ok()));
            id.is_some_and(|id| due.contains(&id))
        })
        .count();
    assert_eq!(still_today, 0, "ni lo entregado ni lo movido sigue en esta semana");

    // Volver a cargar todos los archivos no cambia nada.
    let snapshot = "SELECT md5(string_agg(id::text || ':' || COALESCE(delivery_date::text, '-'), ',' ORDER BY id))
                           || (SELECT SUM(stock)::text FROM product_variants) || (SELECT COUNT(*)::text FROM delivery_results)
                      FROM sales";
    let before: String = sqlx::query_scalar(snapshot).fetch_one(&pool).await.unwrap();
    for file in files.iter().chain([&marks]) {
        import_workday_sales(&pool, file.clone()).await.unwrap();
    }
    let again: String = sqlx::query_scalar(snapshot).fetch_one(&pool).await.unwrap();
    assert_eq!(before, again);

    // Lo que nadie marcó y se venció sigue saliendo, señalado como atrasado.
    let overdue: Vec<i32> = sqlx::query_scalar(
        "UPDATE sales SET delivery_date = $1 WHERE id IN
           (SELECT id FROM sales WHERE delivery_date > $2 AND delivery_date < $3 ORDER BY id LIMIT 5) RETURNING id",
    )
    .bind(today - Duration::days(1))
    .bind(today)
    .bind(today + Duration::days(7))
    .fetch_all(&pool)
    .await
    .unwrap();
    let (late, _) = published(&pool).await;
    let shown: Vec<&Value> = delivery_entries(&late)
        .into_iter()
        .filter(|e| entry_sale(e).is_some_and(|id| overdue.contains(&id)))
        .collect();
    assert_eq!(shown.len(), overdue.len());
    assert!(shown.iter().all(|e| e["saleRef"].as_str().is_some_and(|r| r.contains("atrasada"))), "{shown:?}");

    // Cobrar al entregar: sale «por cobrar» con su fiado, y cada abono lo baja.
    let mut day = workday("al-entregar", Utc::now(), vec![json!({
        "id": "sale-cae", "local_id": 900, "invoice": "W1-900", "visit_id": null,
        "customer_key": format!("TDA:{}", stores[10]), "created_at": stamp(Utc::now() - Duration::minutes(2)),
        "observations": null, "status": "completed", "subtotal": PRICE, "discount": 0, "tax": 0, "total": PRICE,
        "items": [{ "barcode": format!("77{:011}", 1), "name": "Dulce surtido número 1", "quantity": 1,
                    "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": PRICE }],
        "payments": [],
    })], Vec::new());
    day["creditSales"] = json!([{ "id": "c-cae", "saleId": "sale-cae", "storeName": "Tienda número 10",
        "date": today.to_string(), "amount": PRICE, "onDelivery": true }]);
    assert_eq!(import_workday_sales(&pool, day).await.unwrap().credit.credits.stored, 1);
    let sale: i32 = sqlx::query_scalar("SELECT MAX(id) FROM sales").fetch_one(&pool).await.unwrap();
    let entry_of = |agenda: &Value| delivery_entries(agenda).into_iter().find(|e| entry_sale(e) == Some(sale)).cloned().unwrap();
    let first = entry_of(&published(&pool).await.0);
    assert_eq!((first["amountDue"].as_i64(), first["creditId"].as_str()), (Some(PRICE), Some("c-cae")), "{first}");

    let mut paid = workday("abono", Utc::now(), Vec::new(), Vec::new());
    paid["creditPayments"] = json!([{ "id": uuid::Uuid::new_v4(), "creditId": "c-cae", "amount": PRICE - 50_000,
        "method": "cash", "paidAt": stamp(Utc::now()) }]);
    assert_eq!(import_workday_sales(&pool, paid).await.unwrap().credit.payments.stored, 1);
    assert_eq!(entry_of(&published(&pool).await.0)["amountDue"].as_i64(), Some(50_000));
    agenda::week_results(&pool, today).await.unwrap();
}
