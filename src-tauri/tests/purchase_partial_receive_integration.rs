//! ADM-12: recepción parcial de compras (el proveedor entrega por partes).

use pos_lib::modules::suppliers::{
    purchase_lists::{self, AddItemsDto},
    receive::{self, ReceiveLineDto, ReceiveListDto},
    receive_partial::{self, PartialReceiveDto},
};
use sqlx::PgPool;

async fn variant(pool: &PgPool, name: &str, stock: i32, cost: i64) -> i32 {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id").bind(format!("c-{name}")).fetch_one(pool).await.unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(category).bind(name).fetch_one(pool).await.unwrap();
    sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) VALUES ($1, '{}'::jsonb, 200000, $2, $3, 1) RETURNING id")
        .bind(product)
        .bind(cost)
        .bind(stock)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Lista con dos productos pedidos: A × 10 y B × 6. Devuelve (lista, item A, item B, variante A, variante B).
async fn setup(pool: &PgPool) -> (i32, i32, i32, i32, i32) {
    let a = variant(pool, "Arroz", 2, 100_000).await;
    let b = variant(pool, "Aceite", 0, 0).await;
    let list: i32 = sqlx::query_scalar("INSERT INTO purchase_lists (title) VALUES ('Pedido grande') RETURNING id").fetch_one(pool).await.unwrap();
    purchase_lists::add_purchase_items(pool, list, AddItemsDto { variant_ids: vec![a, b], updated_by: None }).await.unwrap();
    sqlx::query("UPDATE purchase_list_items SET quantity = 10 WHERE list_id = $1 AND variant_id = $2").bind(list).bind(a).execute(pool).await.unwrap();
    sqlx::query("UPDATE purchase_list_items SET quantity = 6 WHERE list_id = $1 AND variant_id = $2").bind(list).bind(b).execute(pool).await.unwrap();
    let ia: i32 = sqlx::query_scalar("SELECT id FROM purchase_list_items WHERE list_id = $1 AND variant_id = $2").bind(list).bind(a).fetch_one(pool).await.unwrap();
    let ib: i32 = sqlx::query_scalar("SELECT id FROM purchase_list_items WHERE list_id = $1 AND variant_id = $2").bind(list).bind(b).fetch_one(pool).await.unwrap();
    (list, ia, ib, a, b)
}

fn dto(lines: &[(i32, i32, Option<i64>)], close: bool) -> PartialReceiveDto {
    PartialReceiveDto {
        lines: lines.iter().map(|&(item_id, quantity, unit_cost)| ReceiveLineDto { item_id, quantity, unit_cost }).collect(),
        close,
        updated_by: Some("andres".into()),
    }
}

async fn stock(pool: &PgPool, variant: i32) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1").bind(variant).fetch_one(pool).await.unwrap()
}

async fn status(pool: &PgPool, list: i32) -> String {
    sqlx::query_scalar("SELECT status FROM purchase_lists WHERE id = $1").bind(list).fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_supplier_that_delivers_in_parts_keeps_the_list_open_until_everything_arrives(pool: PgPool) {
    let (list, ia, ib, a, b) = setup(&pool).await;

    // 1.ª entrega: llegan 4 de A (a 150.000) y nada de B.
    let first = receive_partial::receive_partial(&pool, list, dto(&[(ia, 4, Some(150_000))], false)).await.unwrap();
    assert!(!first.closed);
    assert_eq!((first.units, first.total_cost), (4, 600_000));
    assert_eq!(stock(&pool, a).await, 6);
    assert_eq!(stock(&pool, b).await, 0);
    // Costo promedio ponderado: (2 × 100.000 + 4 × 150.000) / 6 = 133.333 → 133.300 con la moneda de 0 decimales.
    let cost: i64 = sqlx::query_scalar("SELECT cost FROM product_variants WHERE id = $1").bind(a).fetch_one(&pool).await.unwrap();
    assert_eq!(cost, 133_300, "redondeado a la precisión de la moneda, igual que la recepción de siempre");
    assert_eq!(status(&pool, list).await, "ordered");
    assert_eq!(first.pending.iter().map(|p| (p.item_id, p.pending)).collect::<Vec<_>>(), vec![(ia, 6), (ib, 6)]);

    // 2.ª entrega: el resto de A y la mitad de B.
    let second = receive_partial::receive_partial(&pool, list, dto(&[(ia, 6, None), (ib, 3, Some(40_000))], false)).await.unwrap();
    assert!(!second.closed);
    assert_eq!((stock(&pool, a).await, stock(&pool, b).await), (12, 3));
    assert_eq!(second.pending.iter().map(|p| (p.item_id, p.pending)).collect::<Vec<_>>(), vec![(ib, 3)]);
    assert_eq!(status(&pool, list).await, "ordered");

    // 3.ª entrega completa lo que faltaba: la lista queda recibida sola.
    let third = receive_partial::receive_partial(&pool, list, dto(&[(ib, 3, None)], false)).await.unwrap();
    assert!(third.closed);
    assert!(third.pending.is_empty());
    assert_eq!(status(&pool, list).await, "received");
    assert_eq!(stock(&pool, b).await, 6);

    // Acumulado por renglón, entregas anotadas y movimientos de inventario exactos.
    let received: Vec<(i32, Option<i32>)> = sqlx::query_as("SELECT id, received_quantity FROM purchase_list_items WHERE list_id = $1 ORDER BY id").bind(list).fetch_all(&pool).await.unwrap();
    assert_eq!(received, vec![(ia, Some(10)), (ib, Some(6))]);
    let receipts = receive_partial::list_receipts(&pool, list).await.unwrap();
    assert_eq!(receipts.iter().map(|r| (r.units, r.total_cost, r.closed_list)).collect::<Vec<_>>(), vec![(4, 600_000, false), (9, 120_000, false), (3, 0, true)]);
    let moved: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(quantity), 0)::bigint FROM inventory_movements WHERE movement_type = 'purchase'").fetch_one(&pool).await.unwrap();
    assert_eq!(moved, 16);
    // Ya no se puede recibir más.
    assert!(receive_partial::receive_partial(&pool, list, dto(&[(ia, 1, None)], false)).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn over_delivery_and_bad_lines_change_nothing(pool: PgPool) {
    let (list, ia, ib, a, _b) = setup(&pool).await;
    receive_partial::receive_partial(&pool, list, dto(&[(ia, 8, None)], false)).await.unwrap();
    let before = stock(&pool, a).await;
    // Pendiente de A: 2. Pedir 3 falla y NO mueve nada, tampoco lo bueno de la misma entrega.
    let err = receive_partial::receive_partial(&pool, list, dto(&[(ia, 3, None), (ib, 1, None)], false)).await.unwrap_err().to_string();
    assert!(err.contains("más unidades de las pendientes (2)"), "{err}");
    assert_eq!(stock(&pool, a).await, before);
    let receipts = receive_partial::list_receipts(&pool, list).await.unwrap();
    assert_eq!(receipts.len(), 1);
    assert!(receive_partial::receive_partial(&pool, list, dto(&[(999_999, 1, None)], false)).await.is_err());
    assert!(receive_partial::receive_partial(&pool, list, dto(&[], false)).await.is_err());
    assert!(receive_partial::receive_partial(&pool, list, dto(&[(ia, 0, None)], false)).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn closing_by_hand_leaves_what_never_arrived_noted_and_the_list_received(pool: PgPool) {
    let (list, ia, _ib, a, b) = setup(&pool).await;
    let closed = receive_partial::receive_partial(&pool, list, dto(&[(ia, 5, None)], true)).await.unwrap();
    assert!(closed.closed);
    assert!(closed.pending.is_empty());
    assert_eq!(status(&pool, list).await, "received");
    assert_eq!((stock(&pool, a).await, stock(&pool, b).await), (7, 0));
    let item_b: Option<i32> = sqlx::query_scalar("SELECT received_quantity FROM purchase_list_items WHERE list_id = $1 AND variant_id = $2").bind(list).bind(b).fetch_one(&pool).await.unwrap();
    assert_eq!(item_b, None, "lo que nunca llegó queda sin recepción");
    let audited: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'purchase_list_receive_partial'").fetch_one(&pool).await.unwrap();
    assert_eq!(audited, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_one_shot_receive_still_works_and_is_refused_after_partial_deliveries(pool: PgPool) {
    // Sin entregas parciales: igual que siempre.
    let (list, ia, ib, a, _) = setup(&pool).await;
    let result = receive::receive_purchase_list(
        &pool,
        list,
        ReceiveListDto {
            lines: vec![ReceiveLineDto { item_id: ia, quantity: 10, unit_cost: None }, ReceiveLineDto { item_id: ib, quantity: 0, unit_cost: None }],
            updated_by: None,
        },
    )
    .await
    .unwrap();
    assert_eq!((result.received_lines, result.skipped_lines), (1, 1));
    assert_eq!(stock(&pool, a).await, 12);

    // Con una entrega parcial ya registrada, la recepción de una sola vez se rechaza (evita contar dos veces).
    let (list2, ia2, ib2, _, _) = setup_second(&pool).await;
    receive_partial::receive_partial(&pool, list2, dto(&[(ia2, 1, None)], false)).await.unwrap();
    let refused = receive::receive_purchase_list(
        &pool,
        list2,
        ReceiveListDto {
            lines: vec![ReceiveLineDto { item_id: ia2, quantity: 1, unit_cost: None }, ReceiveLineDto { item_id: ib2, quantity: 1, unit_cost: None }],
            updated_by: None,
        },
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(refused.contains("entregas parciales"), "{refused}");
}

async fn setup_second(pool: &PgPool) -> (i32, i32, i32, i32, i32) {
    let a = variant(pool, "Sal", 0, 0).await;
    let b = variant(pool, "Azúcar", 0, 0).await;
    let list: i32 = sqlx::query_scalar("INSERT INTO purchase_lists (title) VALUES ('Otra') RETURNING id").fetch_one(pool).await.unwrap();
    purchase_lists::add_purchase_items(pool, list, AddItemsDto { variant_ids: vec![a, b], updated_by: None }).await.unwrap();
    let ia: i32 = sqlx::query_scalar("SELECT id FROM purchase_list_items WHERE list_id = $1 AND variant_id = $2").bind(list).bind(a).fetch_one(pool).await.unwrap();
    let ib: i32 = sqlx::query_scalar("SELECT id FROM purchase_list_items WHERE list_id = $1 AND variant_id = $2").bind(list).bind(b).fetch_one(pool).await.unwrap();
    (list, ia, ib, a, b)
}

#[sqlx::test(migrations = "./migrations")]
async fn closing_with_nothing_more_arriving_marks_the_list_received(pool: PgPool) {
    let (list, ia, ib, a, _b) = setup(&pool).await;
    receive_partial::receive_partial(&pool, list, dto(&[(ia, 4, None)], false)).await.unwrap();
    let before = stock(&pool, a).await;
    let done = receive_partial::receive_partial(&pool, list, dto(&[(ia, 0, None), (ib, 0, None)], true)).await.unwrap();
    assert!(done.closed);
    assert_eq!(status(&pool, list).await, "received");
    assert_eq!(stock(&pool, a).await, before);
    assert_eq!(receive_partial::list_receipts(&pool, list).await.unwrap().len(), 1);
}
