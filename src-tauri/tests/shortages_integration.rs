//! Faltantes (`get_shortages`) contra una base real.

use pos_lib::modules::suppliers::shortages::{
    get_shortages, register_order, OrderLineDto, RegisterOrderDto,
};
use sqlx::PgPool;

/// Una variante con su producto; devuelve el id de la variante.
async fn variant(
    pool: &PgPool,
    category_id: i32,
    name: &str,
    stock: i32,
    variant_active: bool,
    product_active: bool,
) -> i32 {
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name, is_active) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(category_id)
    .bind(name)
    .bind(product_active)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, cost, stock, allow_negative, is_active)
         VALUES ($1, '{}'::jsonb, 1000, 600, $2, TRUE, $3) RETURNING id",
    )
    .bind(product_id)
    .bind(stock)
    .bind(variant_active)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn only_active_products_with_negative_stock_are_shortages(pool: PgPool) {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
    let owed_most = variant(&pool, category_id, "Debe mucho", -8, true, true).await;
    let owed_little = variant(&pool, category_id, "Debe poco", -2, true, true).await;
    variant(&pool, category_id, "En cero", 0, true, true).await;
    variant(&pool, category_id, "Con existencias", 5, true, true).await;
    variant(&pool, category_id, "Variante inactiva", -4, false, true).await;
    variant(&pool, category_id, "Producto inactivo", -4, true, false).await;

    let overview = get_shortages(&pool, None, None).await.unwrap();
    let ids: Vec<i32> = overview.items.iter().map(|item| item.variant_id).collect();
    assert_eq!(ids, [owed_most, owed_little]);
    assert_eq!(overview.summary.products, 2);
    assert_eq!(overview.summary.owed_units, 10);
    assert_eq!(overview.summary.to_order_units, 10);
    assert_eq!(overview.summary.estimated_cost, 6_000);

    // «Pedido hecho» cuenta como pedido y no toca el stock.
    register_order(
        &pool,
        RegisterOrderDto {
            title: None,
            notes: None,
            items: vec![OrderLineDto {
                variant_id: owed_most,
                quantity: 8,
            }],
            created_by: Some("prueba".into()),
        },
    )
    .await
    .unwrap();
    let after = get_shortages(&pool, None, None).await.unwrap();
    assert_eq!(
        (
            after.items[0].stock,
            after.items[0].on_order,
            after.items[0].recommended
        ),
        (-8, 8, 0)
    );
}
