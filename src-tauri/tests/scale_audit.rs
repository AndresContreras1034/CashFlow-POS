//! AUDITORÍA DE ESCALA (a mano): `node scripts/probar-bd.mjs --test scale_audit -- --ignored --nocapture`
//!
//! Siembra un negocio de 3 años (157.000 ventas, 3.000 productos, 3.000 clientes/tiendas, ~1 M de movimientos,
//! 40.000 fiados, 300.000 eventos de auditoría…) y mide, por pantalla, lo que se ejecuta al abrirla o al escribir.
//! Imprime filas `| pantalla | consulta | 1.ª ms | 2.ª ms |`; la 2.ª es la de uso diario (caché caliente).
//! Nunca corre en la suite normal (`#[ignore]`).

use std::time::Instant;

use serde_json::json;
use sqlx::PgPool;

async fn seed(pool: &PgPool) {
    let t = Instant::now();
    let run = |sql: &'static str| async move { sqlx::query(sql).execute(pool).await.unwrap() };
    run("INSERT INTO categories (name) SELECT 'Categoría ' || g FROM generate_series(1, 30) g").await;
    run("INSERT INTO products (category_id, name) SELECT (SELECT MIN(id) FROM categories) + g % 30, 'Producto ' || g || ' ' || substr(md5(g::text), 1, 8) FROM generate_series(1, 3000) g").await;
    run("INSERT INTO product_variants (product_id, attributes, barcode, sku, price, cost, stock, stock_min)
         SELECT id, '{}'::jsonb, '77' || lpad(id::text, 11, '0'), 'SKU' || id, 9000 + id % 50 * 100, 5000 + id % 30 * 50, 20 + id % 80, 10 FROM products").await;
    run("INSERT INTO customers (name, document_type, document_number, phone, address, email)
         SELECT 'Tienda ' || g || ' ' || substr(md5(g::text), 1, 6), 'NIT', (900000000 + g)::text, '300' || lpad(g::text, 7, '0'), 'Calle ' || g || ' # ' || g % 90, 'tienda' || g || '@correo.co' FROM generate_series(1, 3000) g").await;
    run("INSERT INTO field_workers (id, name) SELECT 'w' || g, 'Vendedor ' || g FROM generate_series(1, 5) g").await;
    run("INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256)
         SELECT 'dev', 'e' || g, 'e' || g, 'w' || (1 + g % 5), 'movil', 'e' || g FROM generate_series(1, 400) g").await;
    run("INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics, customer_id, voided_at, voided_by, void_reason)
         SELECT 18000, 0, g % 7 * 10, 18000, CASE WHEN g % 100 = 0 THEN 'cancelled'::sale_status ELSE 'completed'::sale_status END, 't',
                NOW() - make_interval(mins => g * 10), TRUE, CASE WHEN g % 5 < 3 THEN (SELECT MIN(id) FROM customers) + g % 3000 END,
                CASE WHEN g % 100 = 0 THEN NOW() - make_interval(mins => g * 10) END, CASE WHEN g % 100 = 0 THEN 'a' END, CASE WHEN g % 100 = 0 THEN 'x' END
           FROM generate_series(1, 157000) g").await;
    let first_variant: i32 = sqlx::query_scalar("SELECT MIN(id) FROM product_variants").fetch_one(pool).await.unwrap();
    sqlx::query("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal)
                 SELECT s.id, $1 + (s.id * k) % 3000, 1, 9000, 5000, 0, 0, 9000 FROM sales s CROSS JOIN generate_series(1, 2) k")
        .bind(first_variant)
        .execute(pool)
        .await
        .unwrap();
    run("INSERT INTO sale_payments (sale_id, method, amount) SELECT id, CASE WHEN id % 3 = 0 THEN 'card'::payment_method WHEN id % 7 = 0 THEN 'transfer'::payment_method ELSE 'cash'::payment_method END, 15000 FROM sales").await;
    run("INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice)
         SELECT 'dev', 's' || id, 'e' || (1 + id % 400), id, 's' || id FROM sales WHERE id % 4 = 0").await;
    run("INSERT INTO inventory_movements (variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, sale_id, created_by, created_at)
         SELECT i.variant_id, 'sale', 1, 50, 49, 5000, i.sale_id, 't', s.created_at FROM sale_items i JOIN sales s ON s.id = i.sale_id").await;
    run("INSERT INTO inventory_movements (variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, created_by, created_at)
         SELECT v.id, 'purchase', 50, 0, 50, 5000, 't', NOW() - make_interval(days => g) FROM product_variants v CROSS JOIN generate_series(1, 20) g").await;
    run("INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code, total_value, total_tax, total_units, created_by)
         SELECT gen_random_uuid(), id, CURRENT_DATE, 'damaged', 500, 0, 1, 't' FROM sales WHERE id % 40 = 0").await;
    run("INSERT INTO fiados (origin, store_name, customer_id, credit_date, due_date, total, created_by)
         SELECT 'pc', 'Tienda', (SELECT MIN(id) FROM customers) + g % 3000, CURRENT_DATE - (g % 900), CURRENT_DATE - (g % 900) + 15, 50000 + g % 20 * 1000, 't' FROM generate_series(1, 40000) g").await;
    run("INSERT INTO fiado_payments (fiado_id, origin, amount, paid_at) SELECT id, 'pc', 30000, NOW() FROM fiados WHERE id % 3 = 0").await;
    run("INSERT INTO audit_events (category, module, action, outcome, actor, entity_type, entity_id, summary, created_at)
         SELECT 'business', (ARRAY['sales','inventory','cash','customers','suppliers'])[1 + g % 5]::audit_module, 'create', 'success', 'admin', 'sale', g::text,
                'Evento ' || g || ' ' || md5(g::text), NOW() - make_interval(mins => g * 3) FROM generate_series(1, 300000) g").await;
    run("INSERT INTO suppliers (name) SELECT 'Proveedor ' || g FROM generate_series(1, 100) g").await;
    run("INSERT INTO supplier_purchases (supplier_id, invoice_number, purchased_on, payment_status, total, idempotency_key)
         SELECT (SELECT MIN(id) FROM suppliers) + g % 100, 'F' || g, CURRENT_DATE - (g % 1000), 'paid', 500000, gen_random_uuid() FROM generate_series(1, 5000) g").await;
    run("INSERT INTO supplier_purchase_items (purchase_id, variant_id, product_name, quantity, unit_cost, line_total, cost_before, cost_after)
         SELECT p.id, (SELECT MIN(id) FROM product_variants) + (p.id * 7 + k * 13) % 3000, 'x', 10, 5000, 50000, 5000, 5000 FROM supplier_purchases p CROSS JOIN generate_series(1, 6) k").await;
    run("INSERT INTO cash_sessions (opening_amount, expected_amount, counted_amount, difference, status, opened_by, closed_by, opened_at, closed_at)
         SELECT 100000, 2000000, 2000000, 0, 'closed', 'a', 'a', NOW() - make_interval(days => g), NOW() - make_interval(days => g) + interval '10 hours' FROM generate_series(1, 1000) g").await;
    run("ANALYZE").await;
    println!("sembrado en {} s", t.elapsed().as_secs());
}

/// Mide dos veces y devuelve (1.ª, 2.ª) en ms; imprime la fila de la tabla.
macro_rules! measure {
    ($screen:expr, $what:expr, $body:expr) => {{
        let t1 = Instant::now();
        let _ = $body.await.unwrap();
        let first = t1.elapsed().as_millis();
        let t2 = Instant::now();
        let _ = $body.await.unwrap();
        let second = t2.elapsed().as_millis();
        println!("| {} | {} | {} | {} |", $screen, $what, first, second);
    }};
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "volumen: correr a mano con --ignored --nocapture"]
async fn scale_audit(pool: PgPool) {
    use pos_lib::modules::{audit, customers, debts, fiados, inventory, returns, sales};
    seed(&pool).await;
    println!("| pantalla | consulta | 1.ª ms | 2.ª ms |");
    println!("|---|---|---|---|");
    let today = chrono::Utc::now().date_naive();
    let f = |v: serde_json::Value| v;

    // ── Ventas / historial ────────────────────────────────────────────────
    measure!("Ventas", "abrir (página 1, 20/pág)", sales::service::list_sales(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Ventas", "página 50", sales::service::list_sales(&pool, serde_json::from_value(f(json!({"page": 50}))).unwrap()));
    measure!("Ventas", "rango de 30 días", sales::service::list_sales(&pool, serde_json::from_value(f(json!({"date_from": (today - chrono::Duration::days(30)).to_string(), "date_to": today.to_string()}))).unwrap()));
    measure!("Ventas", "por cliente", sales::service::list_sales(&pool, serde_json::from_value(f(json!({"customer_id": 100}))).unwrap()));
    measure!("Ventas", "por método (card)", sales::service::list_sales(&pool, serde_json::from_value(f(json!({"payment_method": "card"}))).unwrap()));
    measure!("Ventas", "buscar por número", sales::service::list_sales(&pool, serde_json::from_value(f(json!({"sale_id": 90000}))).unwrap()));
    measure!("Ventas", "marca «con devolución»", sales::service::list_sales(&pool, serde_json::from_value(f(json!({"mark": "returns"}))).unwrap()));
    measure!("Ventas", "detalle de una venta", sales::service::get_sale(&pool, 90000));

    // ── Inventario ────────────────────────────────────────────────────────
    measure!("Inventario", "abrir (productos, 20/pág)", inventory::service::list_products(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Inventario", "buscar «Producto 12»", inventory::service::list_products(&pool, serde_json::from_value(f(json!({"search": "Producto 12"}))).unwrap()));
    measure!("Inventario", "buscar por código", inventory::service::list_products(&pool, serde_json::from_value(f(json!({"search": "7700000001500"}))).unwrap()));
    measure!("Inventario", "filtro categoría", inventory::service::list_products(&pool, serde_json::from_value(f(json!({"category_id": 5}))).unwrap()));
    measure!("Inventario", "stock bajo", inventory::service::list_products(&pool, serde_json::from_value(f(json!({"stock_status": "low"}))).unwrap()));
    measure!("Inventario", "buscar variantes (venta/compra)", inventory::service::search_variants(&pool, "Producto 1"));
    measure!("Inventario", "escanear código de barras", inventory::service::find_by_barcode(&pool, "7700000001500"));
    measure!("Inventario", "kardex de una variante", inventory::service::get_kardex(&pool, serde_json::from_value(f(json!({"variant_id": 1500}))).unwrap()));
    measure!("Inventario", "kardex general (página 1)", inventory::service::get_kardex(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Inventario", "kardex con fechas", inventory::service::get_kardex(&pool, serde_json::from_value(f(json!({"date_from": (today - chrono::Duration::days(30)).to_string(), "date_to": today.to_string()}))).unwrap()));
    measure!("Inventario", "alertas de stock bajo", inventory::service::get_low_stock(&pool));
    measure!("Inventario", "valor del inventario", inventory::service::get_inventory_value(&pool));

    // ── Clientes / Fiados ─────────────────────────────────────────────────
    measure!("Clientes", "abrir (20/pág)", customers::service::list_customers(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Clientes", "buscar «Tienda 12»", customers::service::list_customers(&pool, serde_json::from_value(f(json!({"search": "Tienda 12"}))).unwrap()));
    measure!("Clientes", "ficha de un cliente", customers::service::get_customer(&pool, 100));
    measure!("Fiados", "abrir (todos)", fiados::service::list(&pool, serde_json::from_value(f(json!({"today": today.to_string()}))).unwrap()));
    measure!("Fiados", "solo vencidos", fiados::service::list(&pool, serde_json::from_value(f(json!({"today": today.to_string(), "status": "overdue"}))).unwrap()));
    measure!("Fiados", "buscar tienda", fiados::service::list(&pool, serde_json::from_value(f(json!({"today": today.to_string(), "search": "Tienda 12"}))).unwrap()));
    measure!("Fiados", "totales", fiados::service::totals(&pool, today));

    // ── Cuentas por pagar / deudas, devoluciones, auditoría ──────────────
    measure!("Deudas", "abrir", debts::service::list_debts(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Deudas", "resumen", debts::service::get_summary(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Devoluciones", "abrir", returns::service::list_returns(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Auditoría", "abrir (50/pág)", audit::service::list_events(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Auditoría", "filtro módulo", audit::service::list_events(&pool, serde_json::from_value(f(json!({"module": "sales"}))).unwrap()));
    measure!("Auditoría", "buscar texto", audit::service::list_events(&pool, serde_json::from_value(f(json!({"search": "Evento 12345"}))).unwrap()));
    // ── Panel y reportes (los del dueño al abrir «Reportes») ──────────────
    let rf = |days: i64| -> pos_lib::modules::reports::dto::ReportFilter {
        serde_json::from_value(json!({"date_from": (today - chrono::Duration::days(days)).to_string(), "date_to": today.to_string()})).unwrap()
    };
    use pos_lib::modules::reports::service as rs;
    for (label, days) in [("30 días", 30), ("2 años", 730)] {
        measure!("Panel", format!("KPIs {label}"), rs::get_dashboard_kpis(&pool, rf(days)));
        measure!("Panel", format!("serie de ventas {label}"), rs::get_sales_series(&pool, rf(days)));
        measure!("Panel", format!("mapa de calor {label}"), rs::get_sales_heatmap(&pool, rf(days)));
        measure!("Panel", format!("top productos {label}"), rs::get_top_products(&pool, rf(days)));
        measure!("Panel", format!("por categoría {label}"), rs::get_sales_by_category(&pool, rf(days)));
        measure!("Panel", format!("por método de pago {label}"), rs::get_sales_by_payment_method(&pool, rf(days)));
        measure!("Panel", format!("top clientes {label}"), rs::get_top_customers(&pool, rf(days)));
        measure!("Panel", format!("clientes nuevos vs. fieles {label}"), rs::get_customer_sales_split(&pool, rf(days)));
        measure!("Panel", format!("productos sin movimiento {label}"), rs::get_stale_products(&pool, rf(days)));
        measure!("Panel", format!("rotación {label}"), rs::get_inventory_turnover(&pool, rf(days)));
        measure!("Panel", format!("alertas de stock {label}"), rs::get_stock_alerts(&pool, rf(days)));
    }
    measure!("Panel", "valorización del inventario", rs::get_inventory_valuation(&pool, rf(30)));
    measure!("Panel", "cuentas por pagar: resumen", rs::get_payables_summary(&pool, rf(30)));
    measure!("Panel", "cuentas por pagar: antigüedad", rs::get_payables_aging(&pool, rf(30)));
    measure!("Panel", "próximos vencimientos", rs::get_upcoming_dues(&pool, rf(30)));
    measure!("Reportes", "cuentas por cobrar (antigüedad)", pos_lib::modules::reports::receivables::aging(&pool, None, false, 0));
    measure!("Reportes", "capital dormido", pos_lib::modules::reports::dormant::dormant_capital(&pool, None, 0, 90));
    measure!("Reportes", "qué comprar (ventana 28)", pos_lib::modules::reports::reorder::reorder_report(&pool, 28, 14, None, None));

    // ── Compras y proveedores ─────────────────────────────────────────────
    use pos_lib::modules::suppliers as sup;
    measure!("Proveedores", "abrir (20/pág)", sup::service::list_suppliers(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Proveedores", "ficha", sup::service::get_supplier(&pool, 5));
    measure!("Compras", "historial (20/pág)", sup::supplier_purchases::list_supplier_purchases(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Compras", "historial de un proveedor", sup::supplier_purchases::list_supplier_purchases(&pool, serde_json::from_value(f(json!({"supplier_id": 5}))).unwrap()));
    measure!("Compras", "buscar producto al escribir", sup::supplier_purchases::search_purchase_variants(&pool, serde_json::from_value(f(json!({"query": "Producto 12"}))).unwrap()));
    measure!("Compras", "catálogo de un proveedor", sup::supplier_purchases::list_supplier_purchase_catalog(&pool, 5));
    measure!("Compras", "qué reponer (todo el catálogo)", sup::restock::get_restock_overview(&pool, serde_json::from_value(f(json!({}))).unwrap()));
    measure!("Compras", "faltantes", sup::shortages::get_shortages(&pool, None, None));
    measure!("Compras", "cuentas por pagar de un proveedor", sup::payables::get_supplier_payables(&pool, 5));

    // ── Equipo, jornadas, nómina ──────────────────────────────────────────
    use pos_lib::modules::{field_team as ft, payroll as pr};
    measure!("Equipo", "trabajadores", ft::service::list_workers(&pool));
    measure!("Equipo", "tiendas de ruta (3.000)", ft::service::list_route_stores(&pool));
    measure!("Equipo", "tablero de jornadas (30 días)", ft::service::workday_board(&pool, today - chrono::Duration::days(30), today));
    measure!("Equipo", "tablero resumido (30 días)", ft::service::workday_board_summary(&pool, today - chrono::Duration::days(30), today));
    measure!("Equipo", "ventas por trabajador (12 meses)", ft::service::worker_sales(&pool, 12));
    measure!("Importación", "ventas pendientes", pos_lib::modules::sales::workday_import::list_pending_sales(&pool));
    measure!("Importación", "caja de jornadas (30 días)", pos_lib::modules::sales::workday_import::list_workday_cash(&pool, today - chrono::Duration::days(30), today));
    measure!("Nómina", "vista previa semanal", pr::service::preview(&pool, pr::calc::PeriodKind::Weekly, today));
    measure!("Nómina", "liquidaciones", pr::service::list_settlements(&pool, 50));
}

/// Jornada de campo con `n` ventas (3 renglones cada una), con códigos de barras reales del sembrado.
fn big_workday(export_id: &str, n: usize, first_barcode: i64) -> serde_json::Value {
    let sales: Vec<serde_json::Value> = (1..=n)
        .map(|i| {
            let items: Vec<serde_json::Value> = (0..3)
                .map(|k| {
                    let barcode = format!("77{:011}", first_barcode + ((i * 3 + k) % 3000) as i64);
                    json!({ "barcode": barcode, "name": "x", "quantity": 1, "unit_price": 9000, "discount": 0, "tax": 0, "subtotal": 9000 })
                })
                .collect();
            json!({
                "id": format!("{export_id}-s{i}"), "local_id": i, "invoice": format!("F-{export_id}-{i}"), "visit_id": null, "customer_key": null,
                "created_at": "2026-12-23T10:00:00-05:00", "observations": null, "status": "completed",
                "subtotal": 27000, "discount": 0, "tax": 0, "total": 27000, "items": items,
                "payments": [{ "method": "cash", "amount": 27000 }]
            })
        })
        .collect();
    json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-23T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés" }, "route": null,
        "shift": { "id": format!("shift-{export_id}"), "opened_at": "2026-12-23T09:00:00-05:00",
                   "closed_at": "2026-12-23T17:00:00-05:00", "timezone": "America/Bogota",
                   "start_location": null, "end_location": null, "breaks": [] },
        "cash": null, "customers_registered": [], "visits": [], "sales": sales
    })
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "volumen: correr a mano con --ignored --nocapture"]
async fn scale_audit_import(pool: PgPool) {
    use pos_lib::modules::sales::workday_import as wi;
    seed(&pool).await;
    sqlx::query("INSERT INTO workday_devices (device_id, name) VALUES ('movil-w1', 'Celular')").execute(&pool).await.ok();
    let first: i64 = sqlx::query_scalar("SELECT MIN(id)::BIGINT FROM product_variants").fetch_one(&pool).await.unwrap();
    println!("| pantalla | consulta | 1.ª ms | 2.ª ms |");
    println!("|---|---|---|---|");
    let file = big_workday("big-1", 1000, first);
    let t = Instant::now();
    let result = wi::import_workday_sales(&pool, file.clone()).await.unwrap();
    println!("| Importación | jornada de 1.000 ventas (3 renglones c/u), con 157.000 ventas ya guardadas | {} | - |", t.elapsed().as_millis());
    let _ = result;
    let t = Instant::now();
    wi::import_workday_sales(&pool, file).await.unwrap();
    println!("| Importación | el mismo archivo otra vez (idempotente) | {} | - |", t.elapsed().as_millis());
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM imported_workday_sales WHERE source_export_id = 'big-1'").fetch_one(&pool).await.unwrap();
    println!("ventas importadas: {n}");
    let today = chrono::Utc::now().date_naive();
    measure!("Importación", "archivo de inventario para el celular", wi::inventory_snapshot(&pool));
    measure!("Inventario", "exportar inventario a CSV (filas)", pos_lib::modules::inventory::repository::get_export_rows(&pool));
    measure!("Importación", "ventas pendientes", wi::list_pending_sales(&pool));
    measure!("Importación", "caja de jornadas", wi::list_workday_cash(&pool, today - chrono::Duration::days(30), today));
    measure!("Respaldo", "estado del respaldo", pos_lib::modules::backup::status::get(&pool));
}

/// Referencia: la misma jornada de 1.000 ventas sobre una base casi vacía (separa el costo propio de la importación del costo por tamaño).
#[sqlx::test(migrations = "./migrations")]
#[ignore = "volumen: correr a mano con --ignored --nocapture"]
async fn scale_audit_import_base_vacia(pool: PgPool) {
    use pos_lib::modules::sales::workday_import as wi;
    sqlx::query("INSERT INTO categories (name) VALUES ('c')").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO products (category_id, name) SELECT (SELECT MIN(id) FROM categories), 'Producto ' || g FROM generate_series(1, 3000) g").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO product_variants (product_id, attributes, barcode, price, cost, stock, stock_min) SELECT id, '{}'::jsonb, '77' || lpad(id::text, 11, '0'), 9000, 5000, 100000, 0 FROM products").execute(&pool).await.unwrap();
    let first: i64 = sqlx::query_scalar("SELECT MIN(id)::BIGINT FROM product_variants").fetch_one(&pool).await.unwrap();
    let t = Instant::now();
    wi::import_workday_sales(&pool, big_workday("big-0", 1000, first)).await.unwrap();
    println!("| Importación | jornada de 1.000 ventas en base VACÍA | {} | - |", t.elapsed().as_millis());
}
