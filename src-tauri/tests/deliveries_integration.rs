//! Entregadores, rutas por día de la semana y día de entrega de las ventas.

use std::borrow::Cow;

use chrono::NaiveDate;
use pos_lib::modules::deliveries::service::{self, SaveDriverDto, SaveRouteDto};
use sqlx::{migrate::Migrator, PgPool};

static ALL: Migrator = sqlx::migrate!("./migrations");

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

fn driver(name: &str) -> SaveDriverDto {
    SaveDriverDto {
        id: None,
        name: name.into(),
        phone: Some("3001112233".into()),
        vehicle: None,
        notes: None,
        is_active: true,
    }
}

fn route(weekday: i16, name: &str, driver_id: Option<i32>) -> SaveRouteDto {
    SaveRouteDto { id: None, weekday, name: name.into(), driver_id, is_active: true }
}

async fn sale(pool: &PgPool, total: i64, customer: Option<i32>) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, $2, $2) RETURNING id",
    )
    .bind(customer)
    .bind(total)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn customer(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name) VALUES ($1) RETURNING id")
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn message(error: impl ToString) -> String {
    error.to_string()
}

/// 060 → 061: lo que ya había queda igual; solo aparecen tablas y dos columnas NULL.
#[sqlx::test(migrations = false)]
async fn migration_061_is_additive_and_keeps_existing_data(pool: PgPool) {
    let up_to_060 = Migrator {
        migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 60).cloned().collect()),
        ..Migrator::DEFAULT
    };
    up_to_060.run(&pool).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO customers (name) VALUES ('Tienda Uno');
         INSERT INTO sales (customer_id, subtotal, tax, total, created_by)
             SELECT id, 5000, 0, 5000, 'ana' FROM customers;",
    )
    .execute(&pool)
    .await
    .unwrap();
    let before: Vec<serde_json::Value> =
        sqlx::query_scalar("SELECT to_jsonb(t) FROM sales t ORDER BY id").fetch_all(&pool).await.unwrap();

    ALL.run(&pool).await.unwrap();

    let after: Vec<serde_json::Value> =
        sqlx::query_scalar("SELECT to_jsonb(t) FROM sales t ORDER BY id").fetch_all(&pool).await.unwrap();
    assert_eq!(before.len(), after.len());
    for (old, new) in before.iter().zip(&after) {
        for (column, value) in old.as_object().unwrap() {
            assert_eq!(new.get(column), Some(value), "sales.{column}");
        }
        assert!(new["delivery_date"].is_null());
        assert!(new["delivery_route_id"].is_null());
    }
    let tables: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM delivery_drivers", // existe y está vacía
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(tables, 0);
    // Vuelve a abrir la app: no aplica nada más.
    ALL.run(&pool).await.unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn drivers_are_validated_and_names_are_unique(pool: PgPool) {
    let saved = service::save_driver(&pool, driver("  Luis Pérez ")).await.unwrap();
    assert_eq!(saved.name, "Luis Pérez");
    assert!(message(service::save_driver(&pool, driver("   ")).await.unwrap_err()).contains("obligatorio"));
    assert!(message(service::save_driver(&pool, driver("luis pérez")).await.unwrap_err()).contains("Ya existe"));
    let mut edit = driver("Luis P.");
    edit.id = Some(saved.id);
    edit.vehicle = Some("Moto".into());
    let edited = service::save_driver(&pool, edit).await.unwrap();
    assert_eq!(edited.vehicle.as_deref(), Some("Moto"));
    let mut ghost = driver("Nadie");
    ghost.id = Some(9999);
    assert!(message(service::save_driver(&pool, ghost).await.unwrap_err()).contains("no existe"));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_driver_with_active_routes_cannot_be_deactivated_until_reassigned(pool: PgPool) {
    let a = service::save_driver(&pool, driver("Ana")).await.unwrap();
    let b = service::save_driver(&pool, driver("Beto")).await.unwrap();
    let r = service::save_route(&pool, route(1, "Norte", Some(a.id))).await.unwrap();

    let mut off = driver("Ana");
    off.id = Some(a.id);
    off.is_active = false;
    assert!(message(service::save_driver(&pool, off).await.unwrap_err()).contains("Reasigna"));

    service::set_route_driver(&pool, r, Some(b.id)).await.unwrap();
    let routes = service::list_routes(&pool).await.unwrap();
    assert_eq!(routes[0].driver_name.as_deref(), Some("Beto"));

    let mut off = driver("Ana");
    off.id = Some(a.id);
    off.is_active = false;
    service::save_driver(&pool, off).await.unwrap();
    // Ya inactiva: no se le puede asignar una ruta.
    assert!(service::set_route_driver(&pool, r, Some(a.id)).await.is_err());
    // El cambio quedó en la auditoría.
    let events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'delivery_route.reassign_driver'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(events, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn routes_validate_day_name_and_keep_stops_in_order(pool: PgPool) {
    assert!(service::save_route(&pool, route(0, "X", None)).await.is_err());
    assert!(service::save_route(&pool, route(8, "X", None)).await.is_err());
    assert!(service::save_route(&pool, route(2, " ", None)).await.is_err());
    let r = service::save_route(&pool, route(2, "Centro", None)).await.unwrap();
    assert!(service::save_route(&pool, route(2, "centro", None)).await.is_err());
    // El mismo nombre en otro día sí se puede.
    service::save_route(&pool, route(3, "Centro", None)).await.unwrap();

    let (a, b, c) = (
        customer(&pool, "A").await,
        customer(&pool, "B").await,
        customer(&pool, "C").await,
    );
    service::set_route_stops(&pool, r, vec![c, a, b]).await.unwrap();
    let names: Vec<String> = service::list_routes(&pool).await.unwrap()[0]
        .stops
        .iter()
        .map(|s| s.name.clone())
        .collect();
    assert_eq!(names, ["C", "A", "B"]);
    // Reordenar y quitar.
    service::set_route_stops(&pool, r, vec![b, c]).await.unwrap();
    assert_eq!(service::list_routes(&pool).await.unwrap()[0].stops.len(), 2);
    // Repetida, inexistente o inactiva.
    assert!(service::set_route_stops(&pool, r, vec![a, a]).await.is_err());
    assert!(service::set_route_stops(&pool, r, vec![9999]).await.is_err());
    sqlx::query("UPDATE customers SET is_active = FALSE WHERE id = $1").bind(a).execute(&pool).await.unwrap();
    assert!(service::set_route_stops(&pool, r, vec![a]).await.is_err());
    // Lo anterior no se perdió por los intentos fallidos.
    assert_eq!(service::list_routes(&pool).await.unwrap()[0].stops.len(), 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn sale_delivery_checks_weekday_and_never_changes_amounts(pool: PgPool) {
    let d = service::save_driver(&pool, driver("Luis")).await.unwrap();
    let monday_route = service::save_route(&pool, route(1, "Norte", Some(d.id))).await.unwrap();
    let cust = customer(&pool, "Tienda").await;
    let id = sale(&pool, 12_345, Some(cust)).await;

    // 2026-12-21 es lunes.
    assert!(message(service::set_sale_delivery(&pool, id, Some(day("2026-12-22")), Some(monday_route)).await.unwrap_err())
        .contains("lunes"));
    assert!(service::set_sale_delivery(&pool, id, None, Some(monday_route)).await.is_err());
    service::set_sale_delivery(&pool, id, Some(day("2026-12-21")), Some(monday_route)).await.unwrap();
    // Reasignar el día (sin ruta) y volver a quitar.
    service::set_sale_delivery(&pool, id, Some(day("2026-12-23")), None).await.unwrap();
    let (date, route_id, total): (Option<NaiveDate>, Option<i32>, i64) =
        sqlx::query_as("SELECT delivery_date, delivery_route_id, total FROM sales WHERE id = $1")
            .bind(id).fetch_one(&pool).await.unwrap();
    assert_eq!((date, route_id, total), (Some(day("2026-12-23")), None, 12_345));
    service::set_sale_delivery(&pool, id, None, None).await.unwrap();

    assert!(service::set_sale_delivery(&pool, 9999, Some(day("2026-12-21")), None).await.is_err());
    // Ruta inactiva.
    let mut off = route(1, "Norte", Some(d.id));
    off.id = Some(monday_route);
    off.is_active = false;
    service::save_route(&pool, off).await.unwrap();
    assert!(service::set_sale_delivery(&pool, id, Some(day("2026-12-21")), Some(monday_route)).await.is_err());
    // Una venta anulada no se programa.
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), void_reason = 'x', voided_by = 'a' WHERE id = $1")
        .bind(id).execute(&pool).await.unwrap();
    assert!(message(service::set_sale_delivery(&pool, id, Some(day("2026-12-21")), None).await.unwrap_err())
        .contains("anulada"));
}

#[sqlx::test(migrations = "./migrations")]
async fn weekly_view_groups_by_day_route_and_driver_and_skips_voided(pool: PgPool) {
    let d = service::save_driver(&pool, driver("Luis")).await.unwrap();
    let r1 = service::save_route(&pool, route(1, "Norte", Some(d.id))).await.unwrap();
    let r3 = service::save_route(&pool, route(3, "Centro", None)).await.unwrap();
    let cust = customer(&pool, "Tienda Z").await;
    service::set_route_stops(&pool, r1, vec![cust]).await.unwrap();

    let s1 = sale(&pool, 1000, Some(cust)).await;
    let s2 = sale(&pool, 2500, None).await;
    let s3 = sale(&pool, 400, None).await;
    let s4 = sale(&pool, 9999, None).await;
    let outside = sale(&pool, 77, None).await;
    service::set_sale_delivery(&pool, s1, Some(day("2026-12-21")), Some(r1)).await.unwrap();
    service::set_sale_delivery(&pool, s2, Some(day("2026-12-21")), Some(r1)).await.unwrap();
    service::set_sale_delivery(&pool, s3, Some(day("2026-12-23")), None).await.unwrap();
    service::set_sale_delivery(&pool, s4, Some(day("2026-12-23")), Some(r3)).await.unwrap();
    service::set_sale_delivery(&pool, outside, Some(day("2026-12-28")), None).await.unwrap();
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), void_reason = 'x', voided_by = 'a' WHERE id = $1")
        .bind(s4).execute(&pool).await.unwrap();

    // Cualquier día de la semana devuelve la misma semana.
    let plan = service::weekly_deliveries(&pool, day("2026-12-26")).await.unwrap();
    assert_eq!(plan.week_start, day("2026-12-21"));
    assert_eq!((plan.sales_count, plan.total), (3, 3900));
    let monday = &plan.days[0];
    assert_eq!((monday.sales_count, monday.total), (2, 3500));
    assert_eq!(monday.routes[0].driver_name.as_deref(), Some("Luis"));
    assert_eq!(monday.routes[0].stops, 1);
    let wednesday = &plan.days[2];
    assert_eq!(wednesday.routes.len(), 2); // «Centro» sin ventas válidas y «Sin ruta»
    assert_eq!(wednesday.routes[0].sales_count, 0);
    assert_eq!(wednesday.routes[1].route_id, None);
    assert_eq!(wednesday.total, 400);
    // La semana siguiente trae solo la venta de fuera.
    let next = service::weekly_deliveries(&pool, day("2026-12-28")).await.unwrap();
    assert_eq!((next.sales_count, next.total), (1, 77));

    // Una ruta con ventas no se borra; sin ventas sí.
    assert!(service::delete_route(&pool, r1).await.is_err());
    // Tampoco si solo la tiene una venta anulada: el historial se conserva.
    assert!(service::delete_route(&pool, r3).await.is_err());
    let empty = service::save_route(&pool, route(5, "Vacía", None)).await.unwrap();
    service::delete_route(&pool, empty).await.unwrap();

    let unscheduled = service::list_sales_for_delivery(&pool, true).await.unwrap();
    assert!(unscheduled.iter().all(|s| s.delivery_date.is_none()));
}

#[sqlx::test(migrations = "./migrations")]
async fn the_load_list_adds_up_what_each_day_still_has_to_deliver(pool: PgPool) {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(&pool).await.unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas') RETURNING id")
        .bind(category).fetch_one(&pool).await.unwrap();
    let variant: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, stock, allow_negative)
         VALUES ($1, '{\"sabor\":\"Fresa\"}'::jsonb, 1000, -2, TRUE) RETURNING id",
    )
    .bind(product).fetch_one(&pool).await.unwrap();
    let today = day("2026-12-21");
    let mut ids = Vec::new();
    // Hoy 3, hoy 4 (ya entregada), ayer 5 sin marcar (atrasada), mañana 7.
    for (date, quantity) in [(today, 3), (today, 4), (day("2026-12-20"), 5), (day("2026-12-22"), 7)] {
        let id = sale(&pool, 1000, None).await;
        sqlx::query("UPDATE sales SET delivery_date = $2 WHERE id = $1").bind(id).bind(date).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO sale_items (sale_id, variant_id, quantity, quantity_milli, unit_price, subtotal)
             VALUES ($1, $2, $3, $3 * 1000, 1000, $3 * 1000)",
        )
        .bind(id).bind(variant).bind(quantity).execute(&pool).await.unwrap();
        ids.push(id);
    }
    sqlx::query("INSERT INTO delivery_results (id, device_id, export_id, worker_id, worker_name, sale_id, status, at) VALUES (gen_random_uuid(), 'movil-w1', 'e1', 'w1', 'Ana', $1, 'delivered', NOW())")
        .bind(ids[1]).execute(&pool).await.unwrap();

    let morning = today.and_hms_opt(8, 0, 0).unwrap();
    let list = service::delivery_load(&pool, today, morning).await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!((list[0].quantity_milli, list[0].orders, list[0].short), (8_000, 2, true));
    assert_eq!(list[0].variant.as_deref(), Some("Fresa"));
    // De noche lo atrasado pasa a la carga de mañana.
    let night = today.and_hms_opt(20, 0, 0).unwrap();
    assert_eq!(service::delivery_load(&pool, today, night).await.unwrap()[0].quantity_milli, 3_000);
    assert_eq!(service::delivery_load(&pool, day("2026-12-22"), night).await.unwrap()[0].quantity_milli, 12_000);
}
