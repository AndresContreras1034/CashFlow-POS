//! ADM-14: clientes nuevos, duplicados y fusión que conserva ventas, fiados y ruta.

use chrono::NaiveDate;
use pos_lib::modules::customers::duplicates::{
    find_duplicate_groups, list_new_customers, merge_customers, MergeDto,
};
use pos_lib::modules::fiados::service::{self, CreateFiadoDto};
use sqlx::PgPool;

async fn customer(pool: &PgPool, name: &str, phone: Option<&str>, address: Option<&str>) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name, phone, address) VALUES ($1, $2, $3) RETURNING id")
        .bind(name).bind(phone).bind(address).fetch_one(pool).await.unwrap()
}

async fn worker(pool: &PgPool, id: &str) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ($1, $1)").bind(id).execute(pool).await.unwrap();
}

fn dto(keep: i32, drop: i32) -> MergeDto {
    MergeDto { keep_id: keep, drop_id: drop, performed_by: Some("andres".into()) }
}

#[sqlx::test(migrations = "./migrations")]
async fn finds_new_customers_and_duplicate_groups(pool: PgPool) {
    let a = customer(&pool, "Tienda Sol", Some("3001234567"), Some("Calle 1, Girardot")).await;
    let b = customer(&pool, "Sol Minimercado", Some("+57 300 123 4567"), None).await;
    let c = customer(&pool, "Tienda  SOL", None, Some("Carrera 4, Girardot")).await;
    let _other = customer(&pool, "Tienda Sol", None, Some("Calle 9, Melgar")).await;
    let old = customer(&pool, "Vieja", Some("3115550000"), None).await;
    sqlx::query("UPDATE customers SET created_at = NOW() - INTERVAL '30 days' WHERE id = $1").bind(old).execute(&pool).await.unwrap();
    let old_dup = customer(&pool, "Vieja bis", Some("3115550000"), None).await;
    sqlx::query("UPDATE customers SET created_at = NOW() - INTERVAL '30 days' WHERE id = $1").bind(old_dup).execute(&pool).await.unwrap();

    let week = list_new_customers(&pool, 7).await.unwrap();
    assert_eq!(week.len(), 4, "los de 30 días no son «de la semana»");
    let all = find_duplicate_groups(&pool, None).await.unwrap();
    let groups: Vec<_> = all.groups.iter().map(|g| g.members.clone()).collect();
    assert_eq!(groups, vec![vec![a, b, c], vec![old, old_dup]]);
    // Solo lo que hay que revisar esta semana: el grupo viejo se queda fuera.
    let recent = find_duplicate_groups(&pool, Some(7)).await.unwrap();
    assert_eq!(recent.groups.len(), 1);
    assert_eq!(recent.groups[0].members, vec![a, b, c]);
    assert_eq!(recent.customers.len(), 3);
}

#[sqlx::test(migrations = "./migrations")]
async fn merging_moves_sales_fiados_route_and_agenda_and_keeps_everything(pool: PgPool) {
    worker(&pool, "ana").await;
    worker(&pool, "luis").await;
    let keep = customer(&pool, "Tienda Sol", None, Some("Calle 1, Girardot")).await;
    let dup = customer(&pool, "Tienda Sol (calle)", Some("3001234567"), Some("Otra dirección")).await;
    for customer_id in [keep, dup, dup] {
        sqlx::query("INSERT INTO sales (customer_id, subtotal, total) VALUES ($1, 1000, 1000)").bind(customer_id).execute(&pool).await.unwrap();
    }
    let day = NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
    let today = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
    for (customer_id, amount) in [(keep, 5_000), (dup, 7_000)] {
        service::create(&pool, CreateFiadoDto { customer_id, amount, credit_date: day, due_date: None, worker_id: None, note: None, performed_by: None }, today).await.unwrap();
    }
    // Ruta: el conservado ya es de ana; el duplicado, de luis (se descarta). Agenda y entregas con repetidos.
    sqlx::query("INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, 'ana'), ($2, 'luis')").bind(keep).bind(dup).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO worker_agenda_items (id, worker_id, weekday, kind, store_id, position) VALUES (gen_random_uuid(), 'ana', 1, 'visit', $1, 1), (gen_random_uuid(), 'ana', 1, 'visit', $2, 2), (gen_random_uuid(), 'ana', 2, 'visit', $2, 1)")
        .bind(keep).bind(dup).execute(&pool).await.unwrap();
    let route: i32 = sqlx::query_scalar("INSERT INTO delivery_routes (weekday, name) VALUES (1, 'Norte') RETURNING id").fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO delivery_route_stops (route_id, customer_id, position) VALUES ($1, $2, 1), ($1, $3, 2)").bind(route).bind(keep).bind(dup).execute(&pool).await.unwrap();

    let totals_before: (i64, i64) = (
        sqlx::query_scalar("SELECT COUNT(*) FROM sales").fetch_one(&pool).await.unwrap(),
        sqlx::query_scalar("SELECT COALESCE(SUM(total), 0)::bigint FROM fiados").fetch_one(&pool).await.unwrap(),
    );
    let result = merge_customers(&pool, dto(keep, dup)).await.unwrap();
    assert_eq!((result.moved.sales, result.moved.fiados), (2, 1));
    assert_eq!(result.moved.route_assignment, 0, "el conservado ya tenía trabajador");
    assert_eq!(result.moved.delivery_stops, 0, "la parada repetida se descarta");
    assert_eq!(result.moved.agenda_items, 1, "lunes repetido se descarta; el martes pasa");
    assert_eq!(result.filled, vec!["phone"], "el teléfono que faltaba se toma del duplicado");

    // Nada se pierde: mismas ventas y mismo total de fiados, todo en el conservado.
    let totals_after: (i64, i64) = (
        sqlx::query_scalar("SELECT COUNT(*) FROM sales WHERE customer_id = $1").bind(keep).fetch_one(&pool).await.unwrap(),
        sqlx::query_scalar("SELECT COALESCE(SUM(total), 0)::bigint FROM fiados WHERE customer_id = $1").bind(keep).fetch_one(&pool).await.unwrap(),
    );
    assert_eq!(totals_after, (totals_before.0, totals_before.1));
    let left_behind: i64 = sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM sales WHERE customer_id = $1) + (SELECT COUNT(*) FROM fiados WHERE customer_id = $1) + (SELECT COUNT(*) FROM route_assignments WHERE customer_id = $1) + (SELECT COUNT(*) FROM worker_agenda_items WHERE store_id = $1)::bigint + (SELECT COUNT(*) FROM delivery_route_stops WHERE customer_id = $1)")
        .bind(dup).fetch_one(&pool).await.unwrap();
    assert_eq!(left_behind, 0);
    let (active, notes, phone): (bool, Option<String>, Option<String>) =
        sqlx::query_as("SELECT is_active, notes, phone FROM customers WHERE id = $1").bind(dup).fetch_one(&pool).await.unwrap();
    assert!(!active && notes.unwrap().contains(&format!("Fusionado en el cliente #{keep}")));
    assert_eq!(phone.as_deref(), Some("3001234567"));
    let kept_phone: Option<String> = sqlx::query_scalar("SELECT phone FROM customers WHERE id = $1").bind(keep).fetch_one(&pool).await.unwrap();
    assert_eq!(kept_phone.as_deref(), Some("3001234567"));
    let remembered: i32 = sqlx::query_scalar("SELECT kept_id FROM customer_merges WHERE dropped_id = $1").bind(dup).fetch_one(&pool).await.unwrap();
    assert_eq!(remembered, keep);
    let audited: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'merge_customers'").fetch_one(&pool).await.unwrap();
    assert_eq!(audited, 1);

    // Ya no sale como duplicado y no se puede fusionar dos veces.
    assert!(find_duplicate_groups(&pool, None).await.unwrap().groups.is_empty());
    assert!(merge_customers(&pool, dto(keep, dup)).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn route_and_guards(pool: PgPool) {
    worker(&pool, "luis").await;
    let keep = customer(&pool, "A", None, None).await;
    let dup = customer(&pool, "A bis", None, None).await;
    sqlx::query("INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, 'luis')").bind(dup).execute(&pool).await.unwrap();
    // El conservado no tenía trabajador: hereda el del duplicado.
    let result = merge_customers(&pool, dto(keep, dup)).await.unwrap();
    assert_eq!(result.moved.route_assignment, 1);
    let owner: String = sqlx::query_scalar("SELECT worker_id FROM route_assignments WHERE customer_id = $1").bind(keep).fetch_one(&pool).await.unwrap();
    assert_eq!(owner, "luis");
    // Guardas: mismo cliente, inexistente, conservar un inactivo.
    assert!(merge_customers(&pool, dto(keep, keep)).await.is_err());
    assert!(merge_customers(&pool, dto(keep, 99_999)).await.is_err());
    assert!(merge_customers(&pool, dto(dup, keep)).await.is_err(), "el conservado no puede estar inactivo");
}

#[sqlx::test(migrations = "./migrations")]
async fn chained_merges_keep_pointing_to_the_survivor(pool: PgPool) {
    let a = customer(&pool, "A", None, None).await;
    let b = customer(&pool, "B", None, None).await;
    let c = customer(&pool, "C", None, None).await;
    merge_customers(&pool, dto(b, a)).await.unwrap();
    merge_customers(&pool, dto(c, b)).await.unwrap();
    let kept: Vec<(i32, i32)> = sqlx::query_as("SELECT dropped_id, kept_id FROM customer_merges ORDER BY dropped_id").fetch_all(&pool).await.unwrap();
    assert_eq!(kept, vec![(a, c), (b, c)]);
}

/// Si alguien agrega otra tabla que apunte a `customers`, esta prueba obliga a decidir qué hace la fusión con ella.
#[sqlx::test(migrations = "./migrations")]
async fn every_foreign_key_to_customers_is_known_to_the_merge(pool: PgPool) {
    let found: Vec<String> = sqlx::query_scalar(
        "SELECT conrelid::regclass::text || '.' || a.attname
           FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
          WHERE c.contype = 'f' AND c.confrelid = 'customers'::regclass
          ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let handled = [
        "customer_merges.dropped_id", "customer_merges.kept_id", // la propia fusión
        "delivery_route_stops.customer_id", "fiados.customer_id", "route_assignments.customer_id",
        "sales.customer_id", "worker_agenda_items.store_id", "workday_customers.customer_id", "workday_visits.customer_id",
    ];
    let unknown: Vec<&String> = found.iter().filter(|f| !handled.contains(&f.as_str())).collect();
    assert!(unknown.is_empty(), "tablas nuevas que apuntan a customers y la fusión no mueve: {unknown:?}");
}

/// Un celular que todavía manda la tienda vieja («TDA:<id>») llega al cliente que se conservó.
#[sqlx::test(migrations = "./migrations")]
async fn a_phone_still_sending_the_dropped_store_reaches_the_survivor(pool: PgPool) {
    use pos_lib::modules::sales::workday_import::import_workday_sales;
    use serde_json::json;
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id").fetch_one(&pool).await.unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas') RETURNING id").bind(category).fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO product_variants (product_id, attributes, barcode, price, stock) VALUES ($1, '{}'::jsonb, '7700000000043', 1000, 10)")
        .bind(product).execute(&pool).await.unwrap();
    let keep = customer(&pool, "Tienda Sol", None, None).await;
    let dup = customer(&pool, "Tienda Sol bis", None, None).await;
    merge_customers(&pool, dto(keep, dup)).await.unwrap();
    let key = format!("TDA:{dup}");
    let file = json!({
        "schema_version": 1, "export_id": "exp-1", "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés" }, "route": null,
        "shift": { "id": "s1", "opened_at": "2026-12-09T09:00:00-05:00", "closed_at": "2026-12-09T17:00:00-05:00",
                   "timezone": "America/Bogota", "start_location": null, "end_location": null, "breaks": [] },
        "cash": null, "customers_registered": [],
        "visits": [{ "id": "v1", "sequence": 1, "planned_stop": null, "customer_key": key, "customer_name": "Tienda Sol bis",
            "arrived_at": "2026-12-09T09:00:00-05:00", "departed_at": null, "checkin_method": "manual", "location": null,
            "outcome": "invoiced", "no_sale_reason": null, "notes": null }],
        "sales": [{ "id": "sale-1", "invoice": "W1-1", "visit_id": "v1", "customer_key": key,
            "created_at": "2026-12-09T09:10:00-05:00", "observations": null, "status": "completed",
            "subtotal": 1000, "discount": 0, "tax": 0, "total": 1000,
            "items": [{ "barcode": "7700000000043", "name": "Gomitas", "quantity": 1, "unit_price": 1000, "discount": 0, "tax": 0, "subtotal": 1000 }],
            "payments": [{ "method": "cash", "amount": 1000 }] }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": 1000 }
    });
    import_workday_sales(&pool, file).await.unwrap();
    let owner: i32 = sqlx::query_scalar("SELECT customer_id FROM sales ORDER BY id DESC LIMIT 1").fetch_one(&pool).await.unwrap();
    assert_eq!(owner, keep, "la venta no puede quedar en el duplicado inactivo");
    let visit: Option<i32> = sqlx::query_scalar("SELECT customer_id FROM workday_visits").fetch_one(&pool).await.unwrap();
    assert_eq!(visit, Some(keep));
}
