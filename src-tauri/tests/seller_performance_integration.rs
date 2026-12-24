//! R3: rendimiento por vendedor; debe cuadrar con lo que usa la nómina.

use chrono::NaiveDate;
use pos_lib::modules::payroll::service::devoluciones_del_periodo;
use pos_lib::modules::reports::sellers::seller_performance;
use sqlx::PgPool;

fn d(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

async fn import(pool: &PgPool, device: &str, export: &str, worker: &str) {
    sqlx::query("INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256) VALUES ($1, $2, $2, $3, 'movil', $2)")
        .bind(device)
        .bind(export)
        .bind(worker)
        .execute(pool)
        .await
        .unwrap();
}

/// Venta completada de `total` con `paid` cobrado al vender; si `import_as` trae (dispositivo, jornada) se atribuye.
async fn sale(pool: &PgPool, day: &str, total: i64, discount: i64, paid: i64, import_as: Option<(&str, &str)>) -> i32 {
    let id: i32 = sqlx::query_scalar(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics)
         VALUES ($1, 0, $2, $1, 'completed', 't', ($3::DATE + TIME '12:00') AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1), TRUE) RETURNING id",
    )
    .bind(total)
    .bind(discount)
    .bind(day)
    .fetch_one(pool)
    .await
    .unwrap();
    if paid > 0 {
        sqlx::query("INSERT INTO sale_payments (sale_id, method, amount) VALUES ($1, 'cash', $2)").bind(id).bind(paid).execute(pool).await.unwrap();
    }
    if let Some((device, export)) = import_as {
        sqlx::query("INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice) VALUES ($1, $2, $3, $4, $2)")
            .bind(device)
            .bind(format!("s{id}"))
            .bind(export)
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    }
    id
}

async fn ret(pool: &PgPool, sale: i32, day: &str, value: i64) {
    let variant: i32 = match sqlx::query_scalar("SELECT id FROM product_variants LIMIT 1").fetch_optional(pool).await.unwrap() {
        Some(id) => id,
        None => {
            let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id").fetch_one(pool).await.unwrap();
            let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'p') RETURNING id").bind(category).fetch_one(pool).await.unwrap();
            sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) VALUES ($1, '{}'::jsonb, 9000, 100, 5, 0) RETURNING id").bind(product).fetch_one(pool).await.unwrap()
        }
    };
    let item: i32 = sqlx::query_scalar("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal) VALUES ($1, $2, 1, $3, 50, 0, 0, $3) RETURNING id")
        .bind(sale)
        .bind(variant)
        .bind(value)
        .fetch_one(pool)
        .await
        .unwrap();
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code, total_value, total_tax, total_units, created_by, created_at)
         VALUES (gen_random_uuid(), $1, $2::DATE, 'damaged', $3, 0, 1, 't', ($2::DATE + TIME '15:00') AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1)) RETURNING id",
    )
    .bind(sale)
    .bind(day)
    .bind(value)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sale_return_items (return_id, sale_item_id, variant_id, quantity, destination, value, tax) VALUES ($1, $2, $3, 1, 'restock', $4, 0)")
        .bind(id)
        .bind(item)
        .bind(variant)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn sellers_are_attributed_once_and_match_payroll(pool: PgPool) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('ana', 'Ana'), ('beto', 'Beto')").execute(&pool).await.unwrap();
    import(&pool, "dev1", "e1", "ana").await;
    import(&pool, "dev1", "e2", "beto").await;
    // 2025-03-03 es lunes, 2025-03-04 martes.
    let a1 = sale(&pool, "2025-03-03", 10_000, 500, 10_000, Some(("dev1", "e1"))).await;
    let a2 = sale(&pool, "2025-03-04", 6_000, 0, 2_000, Some(("dev1", "e1"))).await; // fiado 4.000
    let b1 = sale(&pool, "2025-03-04", 8_000, 1_000, 8_000, Some(("dev1", "e2"))).await;
    let pc = sale(&pool, "2025-03-04", 3_000, 0, 3_000, None).await;
    // La misma venta traída por una segunda jornada de Ana no se cuenta doble.
    import(&pool, "dev1", "e1b", "ana").await;
    sqlx::query("INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice) VALUES ('dev1', 'dup', 'e1b', $1, 'dup')").bind(a1).execute(&pool).await.unwrap();
    // Fuera de rango, anulada y cortesía: no cuentan.
    sale(&pool, "2025-04-20", 99_000, 0, 99_000, Some(("dev1", "e1"))).await;
    let voided = sale(&pool, "2025-03-04", 77_000, 0, 77_000, Some(("dev1", "e1"))).await;
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 't', void_reason = 'x' WHERE id = $1").bind(voided).execute(&pool).await.unwrap();
    // Devoluciones: 1.500 de la venta de Ana y una de la venta del PC (no tiene vendedor).
    ret(&pool, a2, "2025-03-05", 1_500).await;
    ret(&pool, pc, "2025-03-05", 300).await;
    // Visitas de Ana: 3 (1 con factura). Cierre de caja de Beto: faltaron 200.
    for (visit, outcome) in [("v1", "invoiced"), ("v2", "no_sale"), ("v3", "closed")] {
        sqlx::query("INSERT INTO workday_visits (device_id, visit_id, export_id, worker_id, customer_name, arrived_at, outcome) VALUES ('dev1', $1, 'e1', 'ana', $1, '2025-03-04T15:00:00Z', $2)")
            .bind(visit)
            .bind(outcome)
            .execute(&pool)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO workday_cash (device_id, shift_id, export_id, worker_id, workday, opening_amount, closing_expected, closing_counted) VALUES ('dev1', 'sh1', 'e2', 'beto', '2025-03-04', 0, 8000, 7800)").execute(&pool).await.unwrap();
    let _ = b1;

    let report = seller_performance(&pool, d("2025-03-01"), d("2025-03-31"), None).await.unwrap();
    let names: Vec<&str> = report.sellers.iter().map(|s| s.worker_name.as_str()).collect();
    assert_eq!(names, vec!["Ana", "Beto", "Sin vendedor (PC)"]);
    let ana = &report.sellers[0];
    assert_eq!((ana.sales, ana.tickets, ana.average_ticket), (16_000, 2, 8_000));
    assert_eq!((ana.returns, ana.net_sales, ana.return_rate_bps), (1_500, 14_500, Some(938)));
    assert_eq!((ana.credit, ana.credit_bps), (4_000, Some(2_500)));
    assert_eq!((ana.discounts, ana.discount_bps), (500, Some(303)));
    assert_eq!((ana.visits, ana.visits_invoiced, ana.effectiveness_bps), (3, 1, Some(3_333)));
    assert_eq!(ana.days_with_sales, 2);
    assert_eq!(ana.sales_by_weekday, [10_000, 6_000, 0, 0, 0, 0, 0]);
    let beto = &report.sellers[1];
    assert_eq!((beto.sales, beto.discounts, beto.cash_difference, beto.cash_shifts), (8_000, 1_000, -200, 1));
    assert_eq!(beto.visits, 0);
    assert_eq!(beto.effectiveness_bps, None);
    let none = &report.sellers[2];
    assert_eq!((none.worker_id.as_str(), none.sales, none.tickets, none.returns), ("", 3_000, 1, 300));

    // Cuadre con la nómina: sus devoluciones del período son las mismas.
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(devoluciones_del_periodo(&mut conn, "ana", d("2025-03-01"), d("2025-03-31")).await.unwrap(), ana.returns);
    assert_eq!(devoluciones_del_periodo(&mut conn, "beto", d("2025-03-01"), d("2025-03-31")).await.unwrap(), beto.returns);
    drop(conn);

    // Filtro por vendedor y por «sin vendedor».
    let only_ana = seller_performance(&pool, d("2025-03-01"), d("2025-03-31"), Some("ana")).await.unwrap();
    assert_eq!(only_ana.sellers.len(), 1);
    assert_eq!(only_ana.sellers[0].sales, 16_000);
    let only_pc = seller_performance(&pool, d("2025-03-01"), d("2025-03-31"), Some("")).await.unwrap();
    assert_eq!(only_pc.sellers.iter().map(|s| s.sales).collect::<Vec<_>>(), vec![3_000]);

    // Rangos inválidos.
    assert!(seller_performance(&pool, d("2025-03-31"), d("2025-03-01"), None).await.is_err());
    // Un solo día: el borde de la zona horaria no mueve ventas de día.
    let one_day = seller_performance(&pool, d("2025-03-03"), d("2025-03-03"), None).await.unwrap();
    assert_eq!(one_day.sellers.iter().map(|s| s.sales).sum::<i64>(), 10_000);
}

/// Volumen: 157.000 ventas en 3 años, 40.000 atribuidas a 5 vendedores, 30.000 visitas. A mano.
#[sqlx::test(migrations = "./migrations")]
#[ignore = "volumen: correr a mano con --ignored --nocapture"]
async fn volume_sellers(pool: PgPool) {
    sqlx::query("INSERT INTO field_workers (id, name) SELECT 'w' || g, 'Vendedor ' || g FROM generate_series(1, 5) g").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256) SELECT 'dev', 'e' || g, 'e' || g, 'w' || (1 + g % 5), 'movil', 'e' || g FROM generate_series(1, 400) g").execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics)
         SELECT 5000, 0, g % 7 * 10, 5000, 'completed', 't', NOW() - make_interval(mins => g * 10), TRUE FROM generate_series(1, 157000) g",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sale_payments (sale_id, method, amount) SELECT id, 'cash', 4000 FROM sales").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice) SELECT 'dev', 's' || id, 'e' || (1 + id % 400), id, 's' || id FROM sales WHERE id % 4 = 0").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code, total_value, total_tax, total_units, created_by) SELECT gen_random_uuid(), id, CURRENT_DATE, 'damaged', 500, 0, 1, 't' FROM sales WHERE id % 40 = 0").execute(&pool).await.unwrap();
    sqlx::query("ANALYZE").execute(&pool).await.unwrap();
    let to = chrono::Utc::now().date_naive();
    let t = std::time::Instant::now();
    seller_performance(&pool, to - chrono::Duration::days(1095), to, None).await.unwrap();
    println!("vendedores 3 años (1.ª lectura, recalcula todo): {} ms", t.elapsed().as_millis());
    // Qué comprar con 157.000 ventas y 3.000 variantes (R2).
    sqlx::query("INSERT INTO categories (name) VALUES ('cat')").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO products (category_id, name) SELECT (SELECT MIN(id) FROM categories), 'p' || g FROM generate_series(1, 3000) g").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) SELECT id, '{}'::jsonb, 9000, 500, id % 40, 0 FROM products").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal) SELECT s.id, (SELECT MIN(id) FROM product_variants) + s.id % 3000, 1, 5000, 500, 0, 0, 5000 FROM sales s").execute(&pool).await.unwrap();
    sqlx::query("ANALYZE").execute(&pool).await.unwrap();
    for window in [14, 28, 56] {
        let t = std::time::Instant::now();
        let report = pos_lib::modules::reports::reorder::reorder_report(&pool, window, 14, None, None).await.unwrap();
        println!("qué comprar ventana {window}: {} ms · {} productos", t.elapsed().as_millis(), report.products);
    }
    // Reportes sobre el resumen: la 1.ª lectura recalcula los días sucios (tras insertar renglones), la 2.ª es la de uso diario.
    let to = chrono::Utc::now().date_naive();
    let from = to - chrono::Duration::days(1095);
    for pass in ["1.ª", "2.ª"] {
        let t = std::time::Instant::now();
        pos_lib::modules::reports::profitability::profitability(&pool, from, to, None).await.unwrap();
        println!("rentabilidad 3 años ({pass}): {} ms", t.elapsed().as_millis());
        let t = std::time::Instant::now();
        pos_lib::modules::reports::payment_mix::payment_mix(&pool, from, to, None).await.unwrap();
        println!("mezcla de pago 3 años ({pass}): {} ms", t.elapsed().as_millis());
        let t = std::time::Instant::now();
        pos_lib::modules::reports::returns_report::returns_report(&pool, from, to, None).await.unwrap();
        println!("devoluciones 3 años ({pass}): {} ms", t.elapsed().as_millis());
        let t = std::time::Instant::now();
        pos_lib::modules::reports::discounts::discounts_report(&pool, from, to).await.unwrap();
        println!("descuentos 3 años ({pass}): {} ms", t.elapsed().as_millis());
    }
    for (label, days) in [("30 días", 30), ("12 meses", 365), ("3 años", 1095)] {
        let to = chrono::Utc::now().date_naive();
        let t = std::time::Instant::now();
        let report = seller_performance(&pool, to - chrono::Duration::days(days), to, None).await.unwrap();
        println!("vendedores {label}: {} ms · {} filas", t.elapsed().as_millis(), report.sellers.len());
    }
}
