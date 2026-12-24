//! R2: qué comprar.

use pos_lib::modules::reports::reorder::{reorder_report, Urgency};
use sqlx::PgPool;

async fn category(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id").bind(name).fetch_one(pool).await.unwrap()
}

async fn supplier(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO suppliers (name) VALUES ($1) RETURNING id").bind(name).fetch_one(pool).await.unwrap()
}

async fn variant(pool: &PgPool, cat: i32, name: &str, stock: i32, stock_min: i32, cost: i64) -> i32 {
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(cat).bind(name).fetch_one(pool).await.unwrap();
    sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) VALUES ($1, '{}'::jsonb, 9000, $2, $3, $4) RETURNING id")
        .bind(product)
        .bind(cost)
        .bind(stock)
        .bind(stock_min)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn link(pool: &PgPool, supplier: i32, variant: i32) {
    sqlx::query("INSERT INTO supplier_variants (supplier_id, variant_id) VALUES ($1, $2)").bind(supplier).bind(variant).execute(pool).await.unwrap();
}

/// Vende `units` de una variante hace `days_ago` días, en una venta completada.
async fn sell(pool: &PgPool, variant: i32, units: i32, days_ago: i32, courtesy: bool) -> i32 {
    let sale: i32 = sqlx::query_scalar(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics, courtesy_reason)
         VALUES (1000, 0, 0, $1, 'completed', 't', NOW() - make_interval(days => $2), TRUE, $3) RETURNING id",
    )
    .bind(if courtesy { 0i64 } else { 1000 })
    .bind(days_ago)
    .bind(courtesy.then_some("regalo"))
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal) VALUES ($1, $2, $3, 100, 50, 0, 0, 1000) RETURNING id",
    )
    .bind(sale)
    .bind(variant)
    .bind(units)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn suggests_per_supplier_with_incoming_returns_and_lead_time(pool: PgPool) {
    let cat = category(&pool, "Dulces").await;
    let ana = supplier(&pool, "Distribuidora Ana").await;
    let luis = supplier(&pool, "Mayorista Luis").await;

    // A: 28 en 28 días (1/día), stock 5, proveedor Ana → sugiere 19 con plazo 7 (rojo).
    let a = variant(&pool, cat, "Chocolate", 5, 0, 500).await;
    sell(&pool, a, 28, 10, false).await;
    link(&pool, ana, a).await;
    // B: igual venta pero ya hay 10 pedidos en camino → 9. Mismo proveedor.
    let b = variant(&pool, cat, "Gomitas", 5, 0, 0).await;
    sell(&pool, b, 28, 10, false).await;
    link(&pool, ana, b).await;
    let list: i32 = sqlx::query_scalar("INSERT INTO purchase_lists (title, status, ordered_at) VALUES ('Pedido', 'ordered', NOW()) RETURNING id").fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO purchase_list_items (list_id, variant_id, quantity) VALUES ($1, $2, 12)").bind(list).bind(b).execute(&pool).await.unwrap();
    sqlx::query("UPDATE purchase_list_items SET received_quantity = 2 WHERE list_id = $1").bind(list).execute(&pool).await.unwrap();
    // C: 14 vendidas y 4 devueltas al stock → netas 10 (sin la devolución serían 12 sugeridas, con ella 9); proveedor Luis.
    let c = variant(&pool, cat, "Galletas", 0, 0, 200).await;
    link(&pool, luis, c).await;
    let item = sell(&pool, c, 14, 5, false).await;
    let sale: i32 = sqlx::query_scalar("SELECT sale_id FROM sale_items WHERE id = $1").bind(item).fetch_one(&pool).await.unwrap();
    let ret: i64 = sqlx::query_scalar(
        "INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code, total_value, total_tax, total_units, created_by) VALUES (gen_random_uuid(), $1, CURRENT_DATE, 'damaged', 100, 0, 7, 't') RETURNING id",
    )
    .bind(sale)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sale_return_items (return_id, sale_item_id, variant_id, quantity, destination, value, tax) VALUES ($1, $2, $3, 4, 'restock', 10, 0)")
        .bind(ret)
        .bind(item)
        .bind(c)
        .execute(&pool)
        .await
        .unwrap();
    // Una devolución a merma no repone stock: no resta de la venta (otra venta suya del mismo producto).
    // D: no se vendió en la ventana, E: cortesía, F: inactivo, G: stock suficiente.
    variant(&pool, cat, "Parado", 1, 0, 100).await;
    let e = variant(&pool, cat, "Regalo", 0, 0, 100).await;
    sell(&pool, e, 50, 3, true).await;
    let f = variant(&pool, cat, "Descontinuado", 0, 0, 100).await;
    sell(&pool, f, 50, 3, false).await;
    sqlx::query("UPDATE product_variants SET is_active = FALSE WHERE id = $1").bind(f).execute(&pool).await.unwrap();
    let g = variant(&pool, cat, "Abundante", 500, 0, 100).await;
    sell(&pool, g, 28, 8, false).await;
    link(&pool, luis, g).await;
    // Ventas fuera de la ventana de 28 días no cuentan.
    let h = variant(&pool, cat, "Viejo", 0, 0, 100).await;
    sell(&pool, h, 90, 40, false).await;

    let report = reorder_report(&pool, 28, 14, None, None).await.unwrap();
    let ana_order = report.suppliers.iter().find(|s| s.supplier_id == Some(ana)).unwrap();
    assert_eq!(ana_order.lead_days, 7);
    let line = |v: i32| ana_order.lines.iter().find(|l| l.variant_id == v);
    assert_eq!(line(a).unwrap().suggested_qty, 19);
    assert_eq!(line(a).unwrap().urgency, Urgency::Red);
    assert_eq!(line(a).unwrap().estimated_cost, 19 * 500);
    // 12 pedidos − 2 recibidos = 10 en camino → 9.
    assert_eq!(line(b).unwrap().suggested_qty, 9);
    assert!(line(b).unwrap().cost_missing);
    assert_eq!(ana_order.estimated_cost, 19 * 500, "lo que no tiene costo no suma");
    assert_eq!(ana_order.urgent, 2);

    let luis_order = report.suppliers.iter().find(|s| s.supplier_id == Some(luis)).unwrap();
    assert_eq!(luis_order.lines.len(), 1, "Abundante no necesita pedido");
    assert_eq!((luis_order.lines[0].variant_id, luis_order.lines[0].suggested_qty, luis_order.lines[0].sold_milli), (c, 9, 10_000));
    assert!(report.suppliers.iter().all(|s| s.lines.iter().all(|l| l.variant_id != e && l.variant_id != f && l.variant_id != g && l.variant_id != h)));
    // El reporte solo trae lo que hay que pedir y el resumen cuadra.
    assert_eq!(report.products, 3);
    assert_eq!(report.stockout_before_arrival, 3);
    assert_eq!(report.estimated_cost, 19 * 500 + 9 * 200);

    // Filtros: proveedor sin pedidos, y ventana más corta.
    assert_eq!(reorder_report(&pool, 28, 14, Some(luis), None).await.unwrap().products, 1);
    let short = reorder_report(&pool, 14, 14, Some(ana), None).await.unwrap();
    assert_eq!(short.suppliers[0].lines.iter().find(|l| l.variant_id == a).unwrap().daily_milli, 2_000);

    // Plazo real: dos entregas de Ana de 4 y 6 días → mediana 5 → sugerido baja en 2.
    for days in [4, 6] {
        let done: i32 = sqlx::query_scalar("INSERT INTO purchase_lists (title, status, ordered_at, received_at) VALUES ('x', 'received', NOW() - make_interval(days => $1), NOW()) RETURNING id").bind(days).fetch_one(&pool).await.unwrap();
        sqlx::query("INSERT INTO purchase_list_items (list_id, variant_id, supplier_id, quantity) VALUES ($1, $2, $3, 1)").bind(done).bind(g).bind(ana).execute(&pool).await.unwrap();
    }
    let report = reorder_report(&pool, 28, 14, None, None).await.unwrap();
    let ana_order = report.suppliers.iter().find(|s| s.supplier_id == Some(ana)).unwrap();
    assert_eq!(ana_order.lead_days, 5);
    assert_eq!(ana_order.lines.iter().find(|l| l.variant_id == a).unwrap().suggested_qty, 17);
}
