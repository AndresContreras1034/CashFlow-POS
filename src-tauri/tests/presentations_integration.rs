//! Presentaciones de venta (migración 066): reglas de precio, validaciones,
//! y venta importada del celular (stock exacto, idempotencia, compatibilidad).

use pos_lib::modules::{
    presentations::{dto::PresentationInput, service},
    sales::workday_import::{import_workday_sales, inventory_snapshot},
};
use serde_json::{json, Value};
use sqlx::PgPool;

const VARIANT_CODE: &str = "7700000000043";
const UNIT_PRICE: i64 = 125_000; // 1.250,00 por unidad
const UNIT_COST: i64 = 80_000;

async fn seed(pool: &PgPool, stock: i32) -> i32 {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu') RETURNING id",
    )
    .bind(category_id)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, cost, stock)
         VALUES ($1, '{}'::jsonb, $2, $3, $4, $5) RETURNING id",
    )
    .bind(product_id)
    .bind(VARIANT_CODE)
    .bind(UNIT_PRICE)
    .bind(UNIT_COST)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn input(variant_id: i32, name: &str, kind: &str, units: i32, rule: &str) -> PresentationInput {
    PresentationInput {
        id: None,
        variant_id,
        name: name.to_string(),
        kind: kind.to_string(),
        units,
        barcode: None,
        price_rule: rule.to_string(),
        reference_id: None,
        adjust_bps: 0,
        rounding_step: 1,
        manual_price: None,
        // Los casos de 066 no piden código automático: se prueban aparte (074).
        for_purchase: true,
        for_sale: false,
        performed_by: None,
    }
}

async fn box_and_half(pool: &PgPool, variant_id: i32) -> (i32, i32) {
    let mut caja = input(variant_id, "Caja x12", "caja", 12, "unidad");
    caja.barcode = Some("CAJA-12".into());
    // Desde el paso 3 el snapshot solo ofrece al celular lo que se vende.
    caja.for_sale = true;
    let caja = service::save(pool, caja).await.unwrap();
    let mut media = input(variant_id, "Media caja", "media", 6, "caja");
    media.reference_id = Some(caja.id);
    media.barcode = Some("MEDIA-6".into());
    media.for_sale = true;
    let media = service::save(pool, media).await.unwrap();
    (caja.id, media.id)
}

async fn stock_of(pool: &PgPool, variant_id: i32) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(pool)
        .await
        .unwrap()
}

fn workday(export: &str, sale_id: &str, items: Vec<Value>, total: i64) -> Value {
    json!({
        "schema_version": 1,
        "export_id": export,
        "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": format!("shift-{export}"),
            "opened_at": "2026-12-09T09:00:00-05:00",
            "closed_at": "2026-12-09T09:01:00-05:00",
            "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [],
        "visits": [],
        "sales": [{
            "id": sale_id, "invoice": format!("W1-{sale_id}"), "visit_id": null,
            "customer_key": null,
            "created_at": "2026-12-09T09:00:00-05:00",
            "observations": null, "status": "completed",
            "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": items,
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 0, "sales_count": 1, "sales_total": total }
    })
}

fn line(code: &str, quantity: i64, price: i64) -> Value {
    json!({
        "barcode": code, "name": "x", "quantity": quantity, "unit_price": price,
        "discount": 0, "tax": 0, "subtotal": quantity * price
    })
}

#[sqlx::test(migrations = "./migrations")]
async fn prices_follow_their_rules_with_exact_arithmetic(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let (caja, media) = box_and_half(&pool, variant).await;
    let list = service::list(&pool, variant).await.unwrap();
    let price = |id: i32| list.iter().find(|p| p.id == id).unwrap().price;
    assert_eq!(price(caja), 1_500_000);
    assert_eq!(price(media), 750_000);

    // Vista previa: no escribe nada.
    let mut cuarto = input(variant, "Un cuarto", "cuarto", 3, "caja");
    cuarto.reference_id = Some(caja);
    cuarto.adjust_bps = 1_000;
    let preview = service::preview(&pool, cuarto.clone()).await.unwrap();
    assert_eq!(preview.price, 412_500);
    assert_eq!(preview.loose_price, 375_000);
    assert_eq!(preview.saving, -37_500);
    assert_eq!(preview.cost, 240_000);
    assert_eq!(count(&pool, "product_presentations").await, 2);

    // Si sube el precio de la unidad, recalcular lo muestra y solo entonces aplica.
    sqlx::query("UPDATE product_variants SET price = 130000 WHERE id = $1")
        .bind(variant)
        .execute(&pool)
        .await
        .unwrap();
    let changes = service::recalculate(&pool, variant, false, None).await.unwrap();
    assert_eq!(changes.len(), 2);
    let after_preview = service::list(&pool, variant).await.unwrap();
    assert_eq!(after_preview.iter().find(|p| p.id == caja).unwrap().price, 1_500_000);
    service::recalculate(&pool, variant, true, None).await.unwrap();
    let after = service::list(&pool, variant).await.unwrap();
    assert_eq!(after.iter().find(|p| p.id == caja).unwrap().price, 1_560_000);
    assert_eq!(after.iter().find(|p| p.id == media).unwrap().price, 780_000);
    assert!(service::recalculate(&pool, variant, true, None).await.unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_presentations_are_rejected(pool: PgPool) {
    let variant = seed(&pool, 10).await;
    let (caja, _media) = box_and_half(&pool, variant).await;
    let bad = |mut i: PresentationInput, f: &dyn Fn(&mut PresentationInput)| {
        f(&mut i);
        i
    };
    let base = input(variant, "Otra", "otro", 4, "unidad");
    for case in [
        bad(base.clone(), &|i| i.units = 1),
        bad(base.clone(), &|i| i.units = 100_001),
        bad(base.clone(), &|i| i.name = "  ".into()),
        bad(base.clone(), &|i| i.kind = "gigante".into()),
        bad(base.clone(), &|i| i.price_rule = "magia".into()),
        bad(base.clone(), &|i| i.rounding_step = 0),
        bad(base.clone(), &|i| i.adjust_bps = -9_001),
        bad(base.clone(), &|i| i.barcode = Some(VARIANT_CODE.into())),
        bad(base.clone(), &|i| i.barcode = Some(variant.to_string())),
        bad(base.clone(), &|i| i.barcode = Some("CAJA-12".into())),
        bad(base.clone(), &|i| i.name = "caja x12".into()),
        bad(base.clone(), &|i| i.variant_id = 999_999),
        bad(base.clone(), &|i| {
            i.price_rule = "manual".into();
            i.manual_price = None;
        }),
        bad(base.clone(), &|i| {
            i.price_rule = "manual".into();
            i.manual_price = Some(-5);
        }),
        bad(base.clone(), &|i| {
            i.price_rule = "caja".into();
            i.reference_id = None;
        }),
        bad(base.clone(), &|i| i.reference_id = Some(caja)),
    ] {
        assert!(service::save(&pool, case.clone()).await.is_err(), "{case:?}");
    }
    assert_eq!(count(&pool, "product_presentations").await, 2);

    // No se puede desactivar la caja mientras la media toma su precio de ella.
    assert!(service::set_active(&pool, caja, false, None).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn selling_half_boxes_discounts_exact_units_once(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    box_and_half(&pool, variant).await;
    let file = workday("e1", "s1", vec![line("MEDIA-6", 2, 750_000)], 1_500_000);

    let report = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(report.imported.len(), 1);
    // 2 medias cajas × 6 = 12 unidades, una sola vez.
    assert_eq!(stock_of(&pool, variant).await, 88);
    let items: Vec<(i32, i64, i64, Option<i64>)> = sqlx::query_as(
        "SELECT quantity, unit_price, subtotal, unit_cost FROM sale_items",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(items, vec![(12, 125_000, 1_500_000, Some(UNIT_COST))]);
    let trace: Vec<(String, i32, i32, i64)> = sqlx::query_as(
        "SELECT presentation_name, quantity, units_each, unit_price FROM sale_presentation_lines",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(trace, vec![("Media caja".to_string(), 2, 6, 750_000)]);
    let moved: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(quantity), 0)::BIGINT FROM inventory_movements WHERE variant_id = $1
           AND movement_type = 'sale'",
    )
    .bind(variant)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(moved, 12);

    // Reimportar el mismo archivo no descuenta de nuevo.
    // (el reporte puede repetir el de la primera vez; lo que importa es el estado)
    import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(stock_of(&pool, variant).await, 88);
    assert_eq!(count(&pool, "sales").await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn indivisible_prices_split_without_losing_a_cent(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let mut caja = input(variant, "Caja x12", "caja", 12, "manual");
    caja.manual_price = Some(1_000); // 10,00 entre 12 unidades: no es exacto
    caja.barcode = Some("CAJA-12".into());
    service::save(&pool, caja).await.unwrap();

    let file = workday("e2", "s2", vec![line("CAJA-12", 1, 1_000)], 1_000);
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(stock_of(&pool, variant).await, 88);
    let (units, gross, subtotal): (i64, i64, i64) = sqlx::query_as(
        "SELECT SUM(quantity)::BIGINT, SUM(quantity * unit_price)::BIGINT, SUM(subtotal)::BIGINT
         FROM sale_items",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((units, gross, subtotal), (12, 1_000, 1_000));
    assert_eq!(count(&pool, "sale_items").await, 2);
    let total: i64 = sqlx::query_scalar("SELECT total FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total, 1_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn old_phone_sales_import_exactly_as_before(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    box_and_half(&pool, variant).await;
    // Venta con el código de la variante, como la del APK actual.
    let file = workday("e3", "s3", vec![line(VARIANT_CODE, 3, UNIT_PRICE)], 3 * UNIT_PRICE);
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(stock_of(&pool, variant).await, 97);
    let items: Vec<(i32, i64)> = sqlx::query_as("SELECT quantity, unit_price FROM sale_items")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(items, vec![(3, UNIT_PRICE)]);
    assert_eq!(count(&pool, "sale_presentation_lines").await, 0);
    // Un código que nadie conoce sigue siendo reintentable, no se pierde.
    let unknown = workday("e4", "s4", vec![line("NO-EXISTE", 1, 100)], 100);
    let report = import_workday_sales(&pool, unknown).await.unwrap();
    assert_eq!(report.rejected.len(), 1);
    assert!(report.rejected[0].retryable);
}

#[sqlx::test(migrations = "./migrations")]
async fn deactivated_presentation_still_imports_old_sales(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let (_caja, media) = box_and_half(&pool, variant).await;
    service::set_active(&pool, media, false, None).await.unwrap();
    let file = workday("e5", "s5", vec![line("MEDIA-6", 1, 750_000)], 750_000);
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![]);
    assert_eq!(stock_of(&pool, variant).await, 94);
}

#[sqlx::test(migrations = "./migrations")]
async fn snapshot_offers_active_presentations_with_whole_box_stock(pool: PgPool) {
    let variant = seed(&pool, 30).await;
    let (_caja, media) = box_and_half(&pool, variant).await;
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    let by_code = |code: &str| snapshot.products.iter().find(|p| p.barcode == code);
    assert_eq!(by_code(VARIANT_CODE).unwrap().stock, 30);
    let caja = by_code("CAJA-12").unwrap();
    assert_eq!((caja.stock, caja.price), (2, 1_500_000));
    assert!(caja.name.contains("Caja x12"));
    let half = by_code("MEDIA-6").unwrap();
    assert_eq!((half.stock, half.price), (5, 750_000));

    // Inactiva: ya no se manda al celular.
    service::set_active(&pool, media, false, None).await.unwrap();
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert!(snapshot.products.iter().all(|p| p.barcode != "MEDIA-6"));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_product_without_presentations_is_untouched(pool: PgPool) {
    let variant = seed(&pool, 7).await;
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.products.len(), 1);
    assert_eq!(snapshot.products[0].stock, 7);
    assert!(service::list(&pool, variant).await.unwrap().is_empty());
}

fn edit(id: i32, variant_id: i32, units: i32) -> PresentationInput {
    let mut dto = input(variant_id, "Caja", "caja", units, "manual");
    dto.id = Some(id);
    dto.barcode = Some("CAJA-ED".into());
    dto.for_sale = true;
    dto.manual_price = Some(2_400_000);
    dto
}

/// A2: cambiar las unidades de una presentación ya vendida o ya enviada a los celulares deformaría el stock.
#[sqlx::test(migrations = "./migrations")]
async fn units_cannot_change_once_the_presentation_was_published_or_sold(pool: PgPool) {
    let variant = seed(&pool, 1000).await;
    let mut caja = input(variant, "Caja", "caja", 12, "manual");
    caja.barcode = Some("CAJA-ED".into());
    caja.for_sale = true; // solo lo que se vende viaja al celular (paso 3)
    caja.manual_price = Some(2_400_000);
    let caja = service::save(&pool, caja).await.unwrap();

    // Sin uso todavía: se puede corregir.
    service::save(&pool, edit(caja.id, variant, 24)).await.unwrap();
    service::save(&pool, edit(caja.id, variant, 12)).await.unwrap();

    // Publicada (su código viaja en el inventario de los celulares): ya no.
    inventory_snapshot(&pool).await.unwrap();
    let error = service::save(&pool, edit(caja.id, variant, 24)).await.unwrap_err();
    assert!(error.to_string().contains("no se pueden cambiar sus unidades"), "{error}");
    let mut kind = edit(caja.id, variant, 12);
    kind.kind = "paquete".into();
    assert!(service::save(&pool, kind).await.is_err(), "el tipo tampoco");
    // Lo que no cambia el descuento de stock sí se puede editar.
    let mut renamed = edit(caja.id, variant, 12);
    renamed.name = "Caja grande".into();
    renamed.manual_price = Some(2_500_000);
    assert_eq!(service::save(&pool, renamed).await.unwrap().price, 2_500_000);

    // Con ventas (aunque nunca se hubiera guardado un inventario): tampoco.
    let mut other = input(variant, "Caja B", "caja", 12, "manual");
    other.barcode = Some("CAJA-B".into());
    other.manual_price = Some(2_400_000);
    let other = service::save(&pool, other).await.unwrap();
    sqlx::query("DELETE FROM inventory_snapshots").execute(&pool).await.unwrap();
    import_workday_sales(&pool, workday("ea", "sa", vec![line("CAJA-B", 1, 2_400_000)], 2_400_000))
        .await
        .unwrap();
    let mut sold = input(variant, "Caja B", "caja", 24, "manual");
    sold.id = Some(other.id);
    sold.barcode = Some("CAJA-B".into());
    sold.manual_price = Some(2_400_000);
    assert!(service::save(&pool, sold).await.is_err());
    assert_eq!(stock_of(&pool, variant).await, 988);
}

/// A2: si las unidades cambiaron por otra vía, la importación avisa en vez de descontar en silencio.
#[sqlx::test(migrations = "./migrations")]
async fn import_warns_when_the_units_differ_from_previous_sales(pool: PgPool) {
    let variant = seed(&pool, 1000).await;
    let mut caja = input(variant, "Caja", "caja", 12, "manual");
    caja.barcode = Some("CAJA-W".into());
    caja.manual_price = Some(2_400_000);
    let caja = service::save(&pool, caja).await.unwrap();

    let first = import_workday_sales(&pool, workday("e1", "s1", vec![line("CAJA-W", 2, 2_400_000)], 4_800_000))
        .await
        .unwrap();
    assert!(first.units_warnings.is_empty());
    assert_eq!(stock_of(&pool, variant).await, 976);

    // Caja de 12 pasada a 24 sin pasar por la pantalla.
    sqlx::query("UPDATE product_presentations SET units = 24 WHERE id = $1")
        .bind(caja.id)
        .execute(&pool)
        .await
        .unwrap();
    let second = import_workday_sales(&pool, workday("e2", "s2", vec![line("CAJA-W", 2, 2_400_000)], 4_800_000))
        .await
        .unwrap();
    assert_eq!(second.units_warnings.len(), 1);
    let warning = &second.units_warnings[0];
    assert_eq!((warning.current_units, warning.previous_units, warning.quantity), (24, 12, 2));
    assert_eq!(stock_of(&pool, variant).await, 928); // 48 unidades: justo lo que se quiere detectar
}

/// M5: el código de una presentación no puede usarse luego en una variante.
#[sqlx::test(migrations = "./migrations")]
async fn a_variant_code_cannot_match_a_presentation_code(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    box_and_half(&pool, variant).await; // CAJA-12 y MEDIA-6
    let product_id: i32 = sqlx::query_scalar("SELECT product_id FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(&pool)
        .await
        .unwrap();
    let by_barcode = sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{\"t\":\"x\"}'::jsonb, 'CAJA-12', 100, 1)",
    )
    .bind(product_id)
    .execute(&pool)
    .await
    .unwrap_err();
    assert!(by_barcode.to_string().contains("pertenece a una presentación"), "{by_barcode}");
    let by_sku = sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, sku, price, stock)
         VALUES ($1, '{\"t\":\"y\"}'::jsonb, 'OTRO-1', 'MEDIA-6', 100, 1)",
    )
    .bind(product_id)
    .execute(&pool)
    .await
    .unwrap_err();
    assert!(by_sku.to_string().contains("pertenece a una presentación"));
    // Editar una variante existente hacia ese código tampoco.
    let edited = sqlx::query("UPDATE product_variants SET barcode = 'CAJA-12' WHERE id = $1")
        .bind(variant)
        .execute(&pool)
        .await;
    assert!(edited.is_err());
    // Un código libre sigue funcionando, y los cambios que no tocan el código también.
    sqlx::query("UPDATE product_variants SET price = 200 WHERE id = $1")
        .bind(variant)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE product_variants SET barcode = 'LIBRE-1' WHERE id = $1")
        .bind(variant)
        .execute(&pool)
        .await
        .unwrap();
}

// ---------------------------------------------------------------------------
// 074: casillas «se compra / se vende así», código automático y listado masivo.
// ---------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn selling_without_a_code_gets_an_automatic_pr_code(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let mut caja = input(variant, "Caja x12", "caja", 12, "unidad");
    caja.for_sale = true;
    let saved = service::save(&pool, caja.clone()).await.unwrap();
    assert_eq!(saved.barcode.as_deref(), Some(format!("PR{}", saved.id).as_str()));
    assert!(saved.for_sale && saved.for_purchase);

    // Dos presentaciones distintas reciben códigos distintos.
    let mut media = input(variant, "Media caja", "media", 6, "unidad");
    media.for_sale = true;
    let media = service::save(&pool, media).await.unwrap();
    assert_eq!(media.barcode.as_deref(), Some(format!("PR{}", media.id).as_str()));
    assert_ne!(saved.barcode, media.barcode);

    // Editar sin reescribir el código lo conserva (no se regenera ni se pierde).
    let mut edit = caja.clone();
    edit.id = Some(saved.id);
    edit.name = "Caja de 12".into();
    let edited = service::save(&pool, edit).await.unwrap();
    assert_eq!(edited.barcode, saved.barcode);
    assert_eq!(edited.name, "Caja de 12");

    // Sin código manual y con la casilla apagada: no hay código, no se vende.
    let mut only_buy = input(variant, "Paquete x4", "paquete", 4, "unidad");
    only_buy.for_sale = false;
    let only_buy = service::save(&pool, only_buy).await.unwrap();
    assert_eq!(only_buy.barcode, None);
    assert!(!only_buy.for_sale && only_buy.for_purchase);

    // Encender «se vende» después genera el código sin tocar lo demás.
    let mut turn_on = input(variant, "Paquete x4", "paquete", 4, "unidad");
    turn_on.id = Some(only_buy.id);
    turn_on.for_sale = true;
    let turned = service::save(&pool, turn_on).await.unwrap();
    assert_eq!(turned.barcode.as_deref(), Some(format!("PR{}", only_buy.id).as_str()));
    assert!(turned.for_sale);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_manual_code_is_kept_and_the_checkboxes_round_trip(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let mut caja = input(variant, "Caja x12", "caja", 12, "unidad");
    caja.barcode = Some("CAJA-12".into());
    caja.for_sale = true;
    caja.for_purchase = false;
    let saved = service::save(&pool, caja).await.unwrap();
    assert_eq!(saved.barcode.as_deref(), Some("CAJA-12"));
    assert!(saved.for_sale && !saved.for_purchase);
    let listed = service::list(&pool, variant).await.unwrap();
    assert!(listed[0].for_sale && !listed[0].for_purchase);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_automatic_code_never_collides_with_a_product_code(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    // La presentación sin vender sirve para conocer el id que tendría su código.
    let draft = service::save(&pool, input(variant, "Caja x12", "caja", 12, "unidad"))
        .await
        .unwrap();
    // Otro producto ya usa justo ese código como SKU.
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, sku, price, stock)
         SELECT product_id, '{\"t\":\"b\"}'::jsonb, $1, 100, 0 FROM product_variants WHERE id = $2",
    )
    .bind(format!("PR{}", draft.id))
    .bind(variant)
    .execute(&pool)
    .await
    .unwrap();
    let mut sell = input(variant, "Caja x12", "caja", 12, "unidad");
    sell.id = Some(draft.id);
    sell.for_sale = true;
    // En vez de molestar al usuario, el código automático salta al siguiente libre.
    let saved = service::save(&pool, sell.clone()).await.unwrap();
    let expected = format!("PR{}-2", draft.id);
    assert_eq!(saved.barcode.as_deref(), Some(expected.as_str()));
    assert!(saved.for_sale);
    // Guardar otra vez no cambia el código (idempotente).
    let again = service::save(&pool, sell).await.unwrap();
    assert_eq!(again.barcode, saved.barcode);
}

#[sqlx::test(migrations = "./migrations")]
async fn automatic_code_skips_a_manual_code_of_another_presentation(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let mut manual = input(variant, "Caja x24", "caja", 24, "unidad");
    manual.for_sale = true;
    // El próximo id será el siguiente: se escribe a mano justo el texto que tomaría.
    let next_id: i64 = sqlx::query_scalar(
        "SELECT (COALESCE(MAX(id), 0) + 1)::BIGINT FROM product_presentations",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    manual.barcode = Some(format!("PR{}", next_id + 1));
    let manual = service::save(&pool, manual).await.unwrap();
    assert_eq!(manual.id as i64, next_id);
    let mut auto = input(variant, "Caja x12", "caja", 12, "unidad");
    auto.for_sale = true;
    let auto = service::save(&pool, auto).await.unwrap();
    assert_eq!(auto.id as i64, next_id + 1);
    assert_eq!(auto.barcode.as_deref(), Some(format!("PR{}-2", auto.id).as_str()));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_published_code_never_changes_and_automatic_ones_reach_the_phone(pool: PgPool) {
    let variant = seed(&pool, 30).await;
    let mut caja = input(variant, "Caja x12", "caja", 12, "unidad");
    caja.for_sale = true;
    let saved = service::save(&pool, caja.clone()).await.unwrap();
    let code = saved.barcode.clone().unwrap();
    // Viaja al celular con la misma forma de siempre (código, nombre, stock, precio).
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    let offered = snapshot.products.iter().find(|p| p.barcode == code).unwrap();
    assert_eq!(offered.stock, 2);
    // Ya viajó: otro código escrito a mano se rechaza y el actual queda intacto.
    sqlx::query(
        "INSERT INTO inventory_snapshots (id, products_sha256, prices)
         VALUES (gen_random_uuid(), 'sha-test', jsonb_build_object($1::TEXT, 1))",
    )
    .bind(&code)
    .execute(&pool)
    .await
    .unwrap();
    let mut change = caja.clone();
    change.id = Some(saved.id);
    change.barcode = Some("OTRO-CODIGO".into());
    assert!(service::save(&pool, change).await.is_err());
    let now = &service::list(&pool, variant).await.unwrap()[0];
    assert_eq!(now.barcode.as_deref(), Some(code.as_str()));
    // Reenviar el mismo código (o dejarlo en blanco) sí es válido.
    let mut same = caja.clone();
    same.id = Some(saved.id);
    same.barcode = Some(code.clone());
    assert!(service::save(&pool, same).await.is_ok());
    let mut off = caja.clone();
    off.id = Some(saved.id);
    off.for_sale = false;
    let off = service::save(&pool, off).await.unwrap();
    assert_eq!((off.for_sale, off.barcode.as_deref()), (false, Some(code.as_str())));
    let mut on = caja;
    on.id = Some(saved.id);
    on.for_sale = true;
    let on = service::save(&pool, on).await.unwrap();
    assert_eq!(on.barcode.as_deref(), Some(code.as_str()));
}

#[sqlx::test(migrations = "./migrations")]
async fn no_presentation_can_be_for_sale_without_a_code(pool: PgPool) {
    // Por eso no hay nada que rellenar: la base ya impide «se vende» sin código.
    let variant = seed(&pool, 10).await;
    let raw = sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, units, price, for_sale)
         VALUES ($1, 'x', 'caja', 12, 100, TRUE)",
    )
    .bind(variant)
    .execute(&pool)
    .await;
    assert!(raw.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn duplicate_codes_are_rejected_even_for_automatic_ones(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let mut first = input(variant, "Caja x12", "caja", 12, "unidad");
    first.for_sale = true;
    let first = service::save(&pool, first).await.unwrap();
    // Escribir a mano el código automático de otra presentación: rechazado.
    let mut dup = input(variant, "Caja x24", "caja", 24, "unidad");
    dup.for_sale = true;
    dup.barcode = first.barcode.clone();
    assert!(service::save(&pool, dup).await.is_err());
    assert_eq!(count(&pool, "product_presentations").await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_box_always_declares_how_many_units_it_holds(pool: PgPool) {
    let variant = seed(&pool, 10).await;
    for units in [-5, 0, 1] {
        let mut bad = input(variant, "Caja", "caja", units, "unidad");
        bad.for_sale = true;
        assert!(service::save(&pool, bad).await.is_err(), "units {units}");
    }
    // Y la base lo exige por si alguien se salta el servicio.
    let raw = sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, units, price)
         VALUES ($1, 'Caja', 'caja', 1, 100)",
    )
    .bind(variant)
    .execute(&pool)
    .await;
    assert!(raw.is_err());
    let raw = sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, units, price)
         VALUES ($1, 'Caja', 'caja', NULL, 100)",
    )
    .bind(variant)
    .execute(&pool)
    .await;
    assert!(raw.is_err());
    assert_eq!(count(&pool, "product_presentations").await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_database_refuses_a_sellable_presentation_without_code(pool: PgPool) {
    let variant = seed(&pool, 10).await;
    let raw = sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, units, price, for_sale)
         VALUES ($1, 'Caja', 'caja', 12, 100, TRUE)",
    )
    .bind(variant)
    .execute(&pool)
    .await
    .unwrap_err();
    assert!(raw.to_string().contains("ck_presentation_sale_needs_code"), "{raw}");
    // Sin código y sin venta sí cabe (solo se compra).
    sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, units, price, for_sale)
         VALUES ($1, 'Caja', 'caja', 12, 100, FALSE)",
    )
    .bind(variant)
    .execute(&pool)
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn list_for_variants_returns_active_presentations_in_one_query(pool: PgPool) {
    let first = seed(&pool, 100).await;
    let second: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         SELECT product_id, '{\"t\":\"x\"}'::jsonb, '7700000000999', 900, 5
         FROM product_variants WHERE id = $1 RETURNING id",
    )
    .bind(first)
    .fetch_one(&pool)
    .await
    .unwrap();
    let third = {
        // Variante sin presentaciones.
        sqlx::query_scalar::<_, i32>(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
             SELECT product_id, '{\"t\":\"y\"}'::jsonb, '7700000000998', 900, 5
             FROM product_variants WHERE id = $1 RETURNING id",
        )
        .bind(first)
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    let (caja, media) = box_and_half(&pool, first).await;
    let mut other = input(second, "Caja x24", "caja", 24, "unidad");
    other.for_purchase = false;
    let other = service::save(&pool, other).await.unwrap();

    let all = service::list_for_variants(&pool, vec![first, second, third]).await.unwrap();
    assert_eq!(all.len(), 3);
    let ids = |v: i32| all.iter().filter(|p| p.variant_id == v).map(|p| p.id).collect::<Vec<_>>();
    assert_eq!(ids(first), vec![caja, media]); // unidades de mayor a menor
    assert_eq!(ids(second), vec![other.id]);
    assert!(ids(third).is_empty());
    let summary = all.iter().find(|p| p.id == other.id).unwrap();
    assert_eq!((summary.units, summary.for_purchase, summary.for_sale), (24, false, false));

    // Las inactivas no salen; una lista vacía no consulta nada.
    service::set_active(&pool, media, false, None).await.unwrap();
    let after = service::list_for_variants(&pool, vec![first]).await.unwrap();
    assert_eq!(after.iter().map(|p| p.id).collect::<Vec<_>>(), vec![caja]);
    assert!(service::list_for_variants(&pool, vec![]).await.unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn units_stay_locked_after_publishing_with_an_automatic_code(pool: PgPool) {
    let variant = seed(&pool, 100).await;
    let mut caja = input(variant, "Caja x12", "caja", 12, "unidad");
    caja.for_sale = true;
    let saved = service::save(&pool, caja.clone()).await.unwrap();
    // El código ya viajó en un inventario enviado al celular.
    inventory_snapshot(&pool).await.unwrap();
    let mut change = caja;
    change.id = Some(saved.id);
    change.units = 24;
    assert!(service::save(&pool, change).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn changing_the_unit_price_moves_the_box_price(pool: PgPool) {
    let variant_id = seed(&pool, 100).await;
    let (caja, media) = box_and_half(&pool, variant_id).await;
    let dto = serde_json::from_value(json!({ "price": 150_000 })).unwrap();
    pos_lib::modules::inventory::service::update_variant(&pool, variant_id, dto).await.unwrap();
    let price = |id: i32| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>("SELECT price FROM product_presentations WHERE id = $1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    assert_eq!(price(caja).await, 150_000 * 12);
    assert_eq!(price(media).await, 150_000 * 6);
}
