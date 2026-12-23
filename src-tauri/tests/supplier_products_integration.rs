//! Vínculo proveedor ↔ producto (U-02) e importación inicial (U-03).
//! Dinero y stock: una compra solo acepta productos vinculados al proveedor y las compras
//! ya hechas no cambian jamás por vincular, importar o desvincular.

use chrono::NaiveDate;
use pos_lib::modules::suppliers::{
    bulk,
    dto::{BulkLinkDto, LinkSupplierVariantDto},
    import::{self, SupplierImportDto},
    service,
    supplier_purchases::{
        self as purchases, CreateSupplierPurchaseDto, PurchaseLineDto, PurchaseVariantSearchDto,
        VoidSupplierPurchaseDto,
    },
};
use sqlx::PgPool;
use uuid::Uuid;

async fn supplier(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO suppliers (name) VALUES ($1) RETURNING id")
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn variant(pool: &PgPool, name: &str, sku: Option<&str>, barcode: Option<&str>) -> i32 {
    let category_id: i32 = sqlx::query_scalar(
        "INSERT INTO categories (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id",
    )
    .bind("Dulces")
    .fetch_one(pool)
    .await
    .unwrap();
    let product_id: i32 =
        sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category_id)
            .bind(name)
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, sku, barcode, price, cost, stock, stock_min)
         VALUES ($1, '{}'::jsonb, $2, $3, 900000, 100000, 10, 1) RETURNING id",
    )
    .bind(product_id)
    .bind(sku)
    .bind(barcode)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn line(variant_id: i32, quantity: i32, unit_cost: i64) -> PurchaseLineDto {
    PurchaseLineDto {
        variant_id,
        quantity,
        unit_cost,
        presentation_id: None,
    }
}

fn purchase(supplier_id: i32, lines: Vec<PurchaseLineDto>) -> CreateSupplierPurchaseDto {
    CreateSupplierPurchaseDto {
        idempotency_key: Uuid::new_v4(),
        supplier_id,
        invoice_number: None,
        purchased_on: NaiveDate::from_ymd_opt(2026, 12, 1).unwrap(),
        payment_status: "paid".to_string(),
        due_on: None,
        notes: None,
        lines,
        created_by: Some("test".to_string()),
    }
}

async fn link(pool: &PgPool, supplier_id: i32, ids: Vec<i32>) -> pos_lib::modules::suppliers::bulk::BulkLinkResult {
    bulk::link_supplier_variants(
        pool,
        supplier_id,
        BulkLinkDto {
            variant_ids: ids,
            updated_by: Some("test".into()),
        },
    )
    .await
    .unwrap()
}

async fn count(pool: &PgPool, sql: &str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

async fn stock_cost(pool: &PgPool, variant_id: i32) -> (i32, i64) {
    sqlx::query_as("SELECT stock, cost FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Foto de todo lo que una compra toca: debe quedar igual tras un rechazo.
async fn money_snapshot(pool: &PgPool) -> (i64, i64, i64, i64, Vec<(i32, i32, i64)>) {
    (
        count(pool, "SELECT COUNT(*) FROM supplier_purchases").await,
        count(pool, "SELECT COUNT(*) FROM supplier_purchase_items").await,
        count(pool, "SELECT COUNT(*) FROM inventory_movements").await,
        count(pool, "SELECT COUNT(*) FROM debts").await,
        sqlx::query_as("SELECT id, stock, cost FROM product_variants ORDER BY id")
            .fetch_all(pool)
            .await
            .unwrap(),
    )
}

fn import_dto(text: &str) -> SupplierImportDto {
    SupplierImportDto {
        text: text.to_string(),
        updated_by: Some("test".into()),
    }
}

// ───────────────────────────── vínculo ─────────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn linking_is_unique_per_supplier_and_product_and_repeating_is_harmless(pool: PgPool) {
    let sup = supplier(&pool, "Dulces del Norte").await;
    let gomitas = variant(&pool, "Gomitas", Some("GOM-1"), None).await;

    let first = link(&pool, sup, vec![gomitas]).await;
    assert_eq!((first.linked, first.already_linked), (1, 0));
    let again = link(&pool, sup, vec![gomitas, gomitas]).await;
    assert_eq!((again.linked, again.already_linked), (0, 1));
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 1);

    // El vínculo individual repetido se rechaza con mensaje claro.
    let duplicate = service::link_supplier_variant(
        &pool,
        sup,
        LinkSupplierVariantDto {
            variant_id: gomitas,
            supplier_sku: None,
            is_preferred: false,
            notes: None,
            created_by: None,
        },
    )
    .await
    .unwrap_err();
    assert!(duplicate.to_string().contains("ya está vinculada"));

    // La base también lo garantiza.
    let raw = sqlx::query("INSERT INTO supplier_variants (supplier_id, variant_id) VALUES ($1, $2)")
        .bind(sup)
        .bind(gomitas)
        .execute(&pool)
        .await;
    assert!(raw.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn a_product_can_have_several_suppliers_and_a_product_without_one_still_exists(pool: PgPool) {
    let norte = supplier(&pool, "Norte").await;
    let sur = supplier(&pool, "Sur").await;
    let gomitas = variant(&pool, "Gomitas", None, None).await;
    let huerfano = variant(&pool, "Sin proveedor", None, None).await;
    link(&pool, norte, vec![gomitas]).await;
    link(&pool, sur, vec![gomitas]).await;

    // Los dos proveedores pueden venderle el mismo producto, cada uno a su costo.
    purchases::create_supplier_purchase(&pool, purchase(norte, vec![line(gomitas, 10, 100_000)]))
        .await
        .unwrap();
    purchases::create_supplier_purchase(&pool, purchase(sur, vec![line(gomitas, 10, 120_000)]))
        .await
        .unwrap();
    let costs: Vec<(i32, Option<i64>)> = sqlx::query_as(
        "SELECT supplier_id, last_cost FROM supplier_variants WHERE variant_id = $1 ORDER BY supplier_id",
    )
    .bind(gomitas)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(costs, vec![(norte, Some(100_000)), (sur, Some(120_000))]);
    // Stock 10 + 10 + 10. Promedio ponderado (20·100000 + 10·120000)/30 = 106 666,67, redondeado
    // UNA vez a la precisión de la moneda (sin decimales ⇒ múltiplos de 100 centésimas) = 106 700.
    assert_eq!(stock_cost(&pool, gomitas).await, (30, 106_700));

    // El producto sin proveedor sigue existiendo y se puede vincular después.
    assert_eq!(
        count(&pool, "SELECT COUNT(*) FROM product_variants WHERE is_active").await,
        2
    );
    assert_eq!(
        count(
            &pool,
            &format!("SELECT COUNT(*) FROM supplier_variants WHERE variant_id = {huerfano}")
        )
        .await,
        0
    );
    link(&pool, sur, vec![huerfano]).await;
    purchases::create_supplier_purchase(&pool, purchase(sur, vec![line(huerfano, 1, 50_000)]))
        .await
        .unwrap();
}

// ───────────────────────── la compra exige el vínculo ─────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn a_purchase_with_a_linked_product_is_registered(pool: PgPool) {
    let sup = supplier(&pool, "Dulces del Norte").await;
    let gomitas = variant(&pool, "Gomitas", None, None).await;
    link(&pool, sup, vec![gomitas]).await;

    let detail = purchases::create_supplier_purchase(&pool, purchase(sup, vec![line(gomitas, 5, 100_000)]))
        .await
        .unwrap();
    assert_eq!(detail.purchase.total, 500_000);
    assert_eq!(stock_cost(&pool, gomitas).await.0, 15);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_purchase_with_an_unlinked_product_is_rejected_and_changes_nothing(pool: PgPool) {
    let sup = supplier(&pool, "Dulces del Norte").await;
    let otro = supplier(&pool, "Otro proveedor").await;
    let gomitas = variant(&pool, "Gomitas", None, None).await;
    let chocolates = variant(&pool, "Chocolates", None, None).await;
    link(&pool, sup, vec![gomitas]).await;
    link(&pool, otro, vec![chocolates]).await;
    let huerfano = variant(&pool, "Sin proveedor", None, None).await;
    let before = money_snapshot(&pool).await;

    // Sin ningún vínculo con ESTE proveedor (el producto es de otro).
    let error = purchases::create_supplier_purchase(&pool, purchase(sup, vec![line(chocolates, 5, 100_000)]))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("«Chocolates» no está vinculado al proveedor «Dulces del Norte»"), "{error}");
    assert!(error.contains("Asignar productos"));

    // Una línea buena y una mala: se rechaza TODA la compra (nada se registra a medias).
    for pending in [false, true] {
        let mut mixed = purchase(sup, vec![line(gomitas, 5, 100_000), line(chocolates, 2, 100_000)]);
        if pending {
            mixed.payment_status = "pending".into();
        }
        assert!(purchases::create_supplier_purchase(&pool, mixed).await.is_err());
    }
    // También con costo 0 (bonificación) y con producto totalmente sin proveedor.
    assert_eq!(money_snapshot(&pool).await, before, "los rechazos anteriores no escribieron nada");
    assert!(purchases::create_supplier_purchase(&pool, purchase(sup, vec![line(huerfano, 1, 0)]))
        .await
        .is_err());
    assert_eq!(money_snapshot(&pool).await, before, "rechazo sin efectos");
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_purchases").await, 0);
    // El vínculo del otro proveedor sigue igual.
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_rejection_does_not_burn_the_idempotency_key_and_linking_then_works(pool: PgPool) {
    let sup = supplier(&pool, "Dulces del Norte").await;
    let gomitas = variant(&pool, "Gomitas", None, None).await;
    let request = purchase(sup, vec![line(gomitas, 5, 100_000)]);
    assert!(purchases::create_supplier_purchase(&pool, request.clone()).await.is_err());
    // El usuario vincula desde la misma pantalla y reintenta con la MISMA clave.
    link(&pool, sup, vec![gomitas]).await;
    let first = purchases::create_supplier_purchase(&pool, request.clone()).await.unwrap();
    assert!(!first.already_registered);
    let second = purchases::create_supplier_purchase(&pool, request).await.unwrap();
    assert!(second.already_registered);
    assert_eq!(stock_cost(&pool, gomitas).await.0, 15, "una sola entrada de stock");
}

#[sqlx::test(migrations = "./migrations")]
async fn unlinking_blocks_new_purchases_but_history_and_voiding_stay_intact(pool: PgPool) {
    let sup = supplier(&pool, "Dulces del Norte").await;
    let gomitas = variant(&pool, "Gomitas", None, None).await;
    link(&pool, sup, vec![gomitas]).await;
    let done = purchases::create_supplier_purchase(&pool, purchase(sup, vec![line(gomitas, 5, 100_000)]))
        .await
        .unwrap();
    let items_before: Vec<(i32, i64, i64)> = sqlx::query_as(
        "SELECT quantity, unit_cost, line_total FROM supplier_purchase_items ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    sqlx::query("DELETE FROM supplier_variants WHERE supplier_id = $1")
        .bind(sup)
        .execute(&pool)
        .await
        .unwrap();
    // La compra nueva se rechaza…
    assert!(purchases::create_supplier_purchase(&pool, purchase(sup, vec![line(gomitas, 1, 100_000)]))
        .await
        .is_err());
    // …pero la compra histórica sigue idéntica y se puede anular.
    let items_after: Vec<(i32, i64, i64)> = sqlx::query_as(
        "SELECT quantity, unit_cost, line_total FROM supplier_purchase_items ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(items_before, items_after);
    let voided = purchases::void_supplier_purchase(
        &pool,
        done.purchase.id,
        VoidSupplierPurchaseDto {
            reason: "prueba".into(),
            voided_by: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(voided.purchase.status, "voided");
    assert_eq!(stock_cost(&pool, gomitas).await.0, 10);
}

#[sqlx::test(migrations = "./migrations")]
async fn search_for_a_supplier_only_offers_its_linked_products(pool: PgPool) {
    let norte = supplier(&pool, "Norte").await;
    let sur = supplier(&pool, "Sur").await;
    let gomitas = variant(&pool, "Gomitas de fresa", Some("G-1"), None).await;
    let gominolas = variant(&pool, "Gominolas", Some("G-2"), None).await;
    link(&pool, norte, vec![gomitas]).await;
    link(&pool, sur, vec![gominolas]).await;
    let search = |supplier_id: Option<i32>, query: &str| PurchaseVariantSearchDto {
        query: query.to_string(),
        limit: None,
        supplier_id,
    };
    let ids = |found: Vec<pos_lib::modules::suppliers::supplier_purchases::PurchaseVariantOption>| {
        found.into_iter().map(|o| o.variant_id).collect::<Vec<_>>()
    };
    assert_eq!(
        ids(purchases::search_purchase_variants(&pool, search(Some(norte), "gom")).await.unwrap()),
        vec![gomitas]
    );
    assert_eq!(
        ids(purchases::search_purchase_variants(&pool, search(Some(sur), "G-2")).await.unwrap()),
        vec![gominolas]
    );
    assert!(purchases::search_purchase_variants(&pool, search(Some(norte), "Gominolas"))
        .await
        .unwrap()
        .is_empty());
    // Sin proveedor (interfaz anterior): todo el inventario.
    assert_eq!(
        ids(purchases::search_purchase_variants(&pool, search(None, "gom")).await.unwrap()).len(),
        2
    );
}

// ───────────────────────────── importación ─────────────────────────────

async fn seed_catalog(pool: &PgPool) -> (i32, i32, i32) {
    let gomitas = variant(pool, "Gomitas", Some("GOM-1"), Some("7700000000012")).await;
    let chocolates = variant(pool, "Chocolates", Some("CHO-1"), None).await;
    let galletas = variant(pool, "Galletas", None, Some("7700000000999")).await;
    (gomitas, chocolates, galletas)
}

const GOOD: &str = "proveedor,telefono,producto_codigo\n\
Dulces del Norte,3001234567,GOM-1\n\
Dulces del Norte,,cho-1\n\
Distribuidora Sur,310 555 1234,7700000000999\n\
Distribuidora Sur,,7700000000012|CHO-1\n\
Solo nombre,,\n";

#[sqlx::test(migrations = "./migrations")]
async fn preview_classifies_rows_and_writes_nothing(pool: PgPool) {
    seed_catalog(&pool).await;
    let existing = supplier(&pool, "dulces del norte").await;

    let preview = import::preview_supplier_import(&pool, import_dto(GOOD)).await.unwrap();
    assert_eq!(preview.rows.len(), 6, "una fila por código");
    assert_eq!(preview.new_suppliers, 2, "Distribuidora Sur y Solo nombre");
    assert_eq!(preview.existing_suppliers, 1, "sin distinguir mayúsculas");
    assert_eq!(preview.new_links, 5);
    assert_eq!(preview.existing_links, 0);
    assert_eq!(preview.error_rows, 0);
    assert!(preview.can_apply);
    assert_eq!(preview.rows[0].supplier_status, "existing");
    assert_eq!(preview.rows[0].product_name.as_deref(), Some("Gomitas"));
    assert_eq!(preview.rows[2].supplier_status, "new");
    assert_eq!(preview.rows[5].link_status, "none");
    // Nada se escribió.
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM suppliers").await, 1);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 0);
    let _ = existing;
}

#[sqlx::test(migrations = "./migrations")]
async fn apply_creates_suppliers_and_links_and_repeating_does_not_duplicate(pool: PgPool) {
    let (gomitas, chocolates, galletas) = seed_catalog(&pool).await;
    supplier(&pool, "Dulces del Norte").await;

    let first = import::apply_supplier_import(&pool, import_dto(GOOD)).await.unwrap();
    assert!(first.applied);
    assert_eq!(first.suppliers_created, 2);
    assert_eq!(first.suppliers_skipped, 1);
    assert_eq!(first.links_created, 5);
    assert_eq!(first.links_skipped, 0);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM suppliers").await, 3);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 5);
    let phone: Option<String> =
        sqlx::query_scalar("SELECT phone FROM suppliers WHERE name = 'Distribuidora Sur'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(phone.as_deref(), Some("310 555 1234"));
    // El proveedor que ya existía NO se modifica (su teléfono sigue vacío).
    let norte_phone: Option<String> =
        sqlx::query_scalar("SELECT phone FROM suppliers WHERE name = 'Dulces del Norte'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(norte_phone, None);

    // Repetir el mismo lote: no crea nada.
    let again = import::apply_supplier_import(&pool, import_dto(GOOD)).await.unwrap();
    assert!(again.applied);
    assert_eq!((again.suppliers_created, again.links_created), (0, 0));
    assert_eq!(again.suppliers_skipped, 3);
    assert_eq!(again.links_skipped, 5);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM suppliers").await, 3);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 5);
    let _ = (gomitas, chocolates, galletas);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_batch_with_bad_rows_applies_nothing_and_explains_each_row(pool: PgPool) {
    seed_catalog(&pool).await;
    let text = "proveedor,telefono,producto_codigo\n\
Bueno,3001234567,GOM-1\n\
,3001234567,GOM-1\n\
Malo telefono,abc,GOM-1\n\
Sin producto,,NO-EXISTE\n\
Otro bueno,,CHO-1\n";
    let preview = import::preview_supplier_import(&pool, import_dto(text)).await.unwrap();
    assert!(!preview.can_apply);
    assert_eq!(preview.error_rows, 3);
    let errors: Vec<(usize, String)> = preview
        .rows
        .iter()
        .filter_map(|row| row.error.clone().map(|e| (row.line, e)))
        .collect();
    assert_eq!(errors[0].0, 3);
    assert!(errors[0].1.contains("Falta el nombre"));
    assert_eq!(errors[1].0, 4);
    assert!(errors[1].1.contains("teléfono"));
    assert_eq!(errors[2].0, 5);
    assert!(errors[2].1.contains("«NO-EXISTE»"));

    let result = import::apply_supplier_import(&pool, import_dto(text)).await.unwrap();
    assert!(!result.applied);
    assert_eq!((result.suppliers_created, result.links_created), (0, 0));
    assert_eq!(result.preview.error_rows, 3);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM suppliers").await, 0, "atómico por lote");
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 0);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM audit_events WHERE action = 'import_suppliers'").await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn ambiguous_inactive_and_inactive_supplier_rows_are_errors(pool: PgPool) {
    // El SKU de un producto es el código de barras de otro: el código es ambiguo.
    variant(&pool, "A", Some("DUP-1"), None).await;
    variant(&pool, "B", None, Some("dup-1")).await;
    let inactivo = variant(&pool, "Inactivo", Some("OFF-1"), None).await;
    sqlx::query("UPDATE product_variants SET is_active = FALSE WHERE id = $1")
        .bind(inactivo)
        .execute(&pool)
        .await
        .unwrap();
    let apagado = supplier(&pool, "Apagado").await;
    sqlx::query("UPDATE suppliers SET is_active = FALSE WHERE id = $1")
        .bind(apagado)
        .execute(&pool)
        .await
        .unwrap();
    let text = "Nuevo,,DUP-1\nNuevo,,OFF-1\nApagado,,\n";
    let preview = import::preview_supplier_import(&pool, import_dto(text)).await.unwrap();
    assert_eq!(preview.error_rows, 3);
    assert!(preview.rows[0].error.as_ref().unwrap().contains("más de un producto"));
    assert!(preview.rows[1].error.as_ref().unwrap().contains("desactivado"));
    assert!(preview.rows[2].error.as_ref().unwrap().contains("desactivado"));
    assert_eq!(preview.rows[2].supplier_status, "inactive");
    assert!(!import::apply_supplier_import(&pool, import_dto(text)).await.unwrap().applied);
}

#[sqlx::test(migrations = "./migrations")]
async fn repeated_rows_inside_one_batch_count_once_and_a_second_run_skips_existing_links(pool: PgPool) {
    let (gomitas, _, _) = seed_catalog(&pool).await;
    let sup = supplier(&pool, "Norte").await;
    link(&pool, sup, vec![gomitas]).await;
    let text = "Norte,,GOM-1\nnorte,,gom-1\nNorte,,CHO-1\nNorte,,CHO-1\n";
    let preview = import::preview_supplier_import(&pool, import_dto(text)).await.unwrap();
    assert_eq!(preview.new_links, 1, "CHO-1 una sola vez");
    assert_eq!(preview.existing_links, 3, "GOM-1 ya vinculado (2) y CHO-1 repetido (1)");
    let result = import::apply_supplier_import(&pool, import_dto(text)).await.unwrap();
    assert_eq!((result.links_created, result.links_skipped), (1, 3));
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 2);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM suppliers").await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn two_imports_at_the_same_time_do_not_duplicate_anything(pool: PgPool) {
    seed_catalog(&pool).await;
    let (a, b) = tokio::join!(
        import::apply_supplier_import(&pool, import_dto(GOOD)),
        import::apply_supplier_import(&pool, import_dto(GOOD)),
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(a.suppliers_created + b.suppliers_created, 3);
    assert_eq!(a.links_created + b.links_created, 5);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM suppliers").await, 3);
    assert_eq!(count(&pool, "SELECT COUNT(*) FROM supplier_variants").await, 5);
}

#[sqlx::test(migrations = "./migrations")]
async fn importing_and_linking_never_change_purchases_already_made(pool: PgPool) {
    let (gomitas, chocolates, _) = seed_catalog(&pool).await;
    let sup = supplier(&pool, "Dulces del Norte").await;
    link(&pool, sup, vec![gomitas]).await;
    purchases::create_supplier_purchase(&pool, purchase(sup, vec![line(gomitas, 7, 123_400)]))
        .await
        .unwrap();
    let purchase_rows = || async {
        sqlx::query_as::<_, (i32, i64, i32, i64, i64, i64, i64)>(
            "SELECT p.id, p.total, i.quantity, i.unit_cost, i.line_total, i.cost_before, i.cost_after
             FROM supplier_purchases p JOIN supplier_purchase_items i ON i.purchase_id = p.id
             ORDER BY p.id, i.id",
        )
        .fetch_all(&pool)
        .await
        .unwrap()
    };
    let before = (purchase_rows().await, stock_cost(&pool, gomitas).await);

    import::apply_supplier_import(&pool, import_dto("Dulces del Norte,,GOM-1|CHO-1\nNuevo,,GOM-1"))
        .await
        .unwrap();
    link(&pool, sup, vec![chocolates]).await;

    assert_eq!((purchase_rows().await, stock_cost(&pool, gomitas).await), before);
    // Y lo importado ya permite comprar (y solo eso).
    purchases::create_supplier_purchase(&pool, purchase(sup, vec![line(chocolates, 2, 50_000)]))
        .await
        .unwrap();
}
