//! Foto del inventario que se envía al celular antes de la jornada.

use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Postgres, Transaction};

/// Ventana de `applied_shift_ids` (días). El resto de jornadas se resume en `applied_before`.
pub const APPLIED_WINDOW_DAYS: i32 = 120;

#[derive(Debug, Serialize)]
pub struct InventorySnapshot {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub schema_version: u8,
    /// Identidad permanente de esta base (migración 102). El celular la devuelve como `base_id` en sus
    /// jornadas; una jornada con otra identidad no se importa.
    pub base_id: String,
    /// El celular lo devuelve como `catalog_snapshot_id` en cada jornada,
    /// para revisar los precios contra exactamente esta lista.
    pub snapshot_id: uuid::Uuid,
    pub generated_on: String,
    /// Jornadas ya incluidas en estas existencias; el celular no las descuenta otra vez.
    pub applied_shift_ids: Vec<String>,
    /// H-09/R-03 (aditivo): solo se lista la ventana de los últimos [`APPLIED_WINDOW_DAYS`] días. Si hubo
    /// jornadas anteriores que ya no figuran, esta marca (AAAA-MM-DD, hora de Bogotá) dice «toda jornada
    /// recibida ANTES de esta fecha ya está aplicada en estas existencias». Ausente = la lista está completa.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied_before: Option<String>,
    /// Jornadas recibidas con alguna venta fuera: no se confirman, pero sus
    /// demás ventas ya están descontadas.
    pub partial_shift_ids: Vec<String>,
    /// Las ventas que quedaron fuera; el celular las sigue restando.
    pub unapplied_sale_ids: Vec<String>,
    /// ADM-11 fase 2 (aditivo, capacidad APAGADA): por celular, hasta qué venta (número local) incluye ya este
    /// inventario sin huecos. Ausente = como siempre.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied_through: Option<std::collections::BTreeMap<String, i64>>,
    /// ESC-03 (aditivo, capacidad APAGADA): ventas del celular (`source_sale_id`) cuyo fiado aún tiene saldo; el
    /// celular no debe archivarlas. Ausente = como siempre.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_credit_sale_ids: Option<Vec<String>>,
    pub products: Vec<SnapshotProduct>,
    /// Informativo: cuántas de las filas de `products` son presentaciones (cajas).
    /// Sin presentaciones no se emite, así el archivo queda igual que antes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentations: Option<i64>,
    pub skipped_without_barcode: i64,
    /// Tiendas asignadas a cada vendedor; cada celular toma las suyas.
    pub route_stores: Vec<SnapshotStore>,
    /// Cuánto bajó cada fiado del celular por fuera de ese celular (devoluciones, abonos o anulaciones hechos
    /// en el PC). Positivo resta del saldo que muestra el celular. Sin cambios no se emite.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub credit_adjustments: Vec<CreditAdjustment>,
    /// Fiados abiertos de las tiendas de cada ruta: un celular nuevo, o quien toma la ruta, los ve y cobra.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub carried_credits: Vec<CarriedCredit>,
    /// Tiendas creadas en un celular y el cliente del PC que son: si la oficina les cambia el nombre, el
    /// celular las sigue reconociendo y no parte su deuda en dos.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub store_links: Vec<StoreLink>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StoreLink {
    pub local_id: String,
    pub customer_id: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CarriedCredit {
    pub credit_id: String,
    pub worker_id: String,
    pub customer_id: i32,
    pub date: String,
    pub due_date: Option<String>,
    /// Lo que falta por pagar según el PC.
    pub amount: i64,
    /// Abonos de celulares ya incluidos en `amount`: el celular no los resta otra vez.
    pub payment_ids: Vec<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CreditAdjustment {
    /// El id del fiado en el celular (`sales.data.credit.id`).
    pub credit_id: String,
    pub worker_id: Option<String>,
    pub amount: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SnapshotStore {
    pub customer_id: i32,
    pub worker_id: String,
    pub name: String,
    pub address: Option<String>,
    /// Notas del cliente en el PC: el vendedor las ve al visitarlo.
    pub notes: Option<String>,
    pub phone: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SnapshotProduct {
    pub barcode: String,
    pub name: String,
    pub stock: i32,
    pub price: i64,
    /// Solo en presentaciones: código del producto base que viaja en el mismo archivo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_barcode: Option<String>,
    /// Solo en presentaciones: unidades que trae (2..100000).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub units: Option<i32>,
}

/// Guarda los precios enviados. Un mismo catálogo conserva el mismo id, así
/// abrir la pantalla varias veces no crea filas nuevas.
async fn record_snapshot_prices(
    tx: &mut Transaction<'_, Postgres>,
    products: &[SnapshotProduct],
) -> Result<uuid::Uuid, sqlx::Error> {
    let prices: std::collections::BTreeMap<&str, i64> = products
        .iter()
        .map(|product| (product.barcode.as_str(), product.price))
        .collect();
    let prices_json = serde_json::to_value(&prices).unwrap_or_default();
    let sha = hex::encode(Sha256::digest(prices_json.to_string().as_bytes()));
    sqlx::query(
        "INSERT INTO inventory_snapshots (id, products_sha256, prices) VALUES ($1, $2, $3)
         ON CONFLICT (products_sha256) DO NOTHING",
    )
    .bind(uuid::Uuid::new_v4())
    .bind(&sha)
    .bind(&prices_json)
    .execute(&mut **tx)
    .await?;
    sqlx::query_scalar("SELECT id FROM inventory_snapshots WHERE products_sha256 = $1")
        .bind(&sha)
        .fetch_one(&mut **tx)
        .await
}

pub async fn inventory_snapshot(pool: &PgPool) -> Result<InventorySnapshot, sqlx::Error> {
    let mut tx = pool.begin().await?;
    // Existencias y jornadas incluidas deben corresponder al mismo instante.
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let generated_on: String =
        sqlx::query_scalar("SELECT to_char(NOW() AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD')")
            .fetch_one(&mut *tx)
            .await?;
    let base_id: String = sqlx::query_scalar("SELECT base_id::TEXT FROM database_identity WHERE id = 1")
        .fetch_one(&mut *tx)
        .await?;
    let applied_shift_ids: Vec<String> = sqlx::query_scalar(
        "SELECT shift_id FROM workday_sales_imports
         WHERE jsonb_array_length(COALESCE(result->'rejected', '[]'::JSONB)) = 0
           -- Por día de Colombia, igual que la marca `applied_before`: sin hueco en el día del corte.
           AND (created_at AT TIME ZONE 'America/Bogota')::DATE >= ((NOW() - make_interval(days => $1)) AT TIME ZONE 'America/Bogota')::DATE
         ORDER BY id",
    )
    .bind(APPLIED_WINDOW_DAYS)
    .fetch_all(&mut *tx)
    .await?;
    // Marca de agua: solo si de verdad quedaron jornadas aplicadas fuera de la ventana.
    let applied_before: Option<String> = sqlx::query_scalar(
        // Nunca más allá de la última jornada recibida: tras restaurar una copia vieja, lo posterior a ella
        // no está aplicado y el celular no debe creer que sí.
        "SELECT to_char(LEAST(NOW() - make_interval(days => $1), (SELECT MAX(created_at) FROM workday_sales_imports))
                        AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD')
          WHERE EXISTS (SELECT 1 FROM workday_sales_imports
                         WHERE jsonb_array_length(COALESCE(result->'rejected', '[]'::JSONB)) = 0
                           AND created_at < NOW() - make_interval(days => $1))",
    )
    .bind(APPLIED_WINDOW_DAYS)
    .fetch_optional(&mut *tx)
    .await?;
    let partial_shift_ids: Vec<String> = sqlx::query_scalar(
        "SELECT shift_id FROM workday_sales_imports
         WHERE jsonb_array_length(COALESCE(result->'rejected', '[]'::JSONB)) > 0
         ORDER BY id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let unapplied_sale_ids: Vec<String> = sqlx::query_scalar(
        "SELECT r.sale->>'source_sale_id'
         FROM workday_sales_imports i
         CROSS JOIN LATERAL jsonb_array_elements(COALESCE(i.result->'rejected', '[]'::JSONB))
             AS r(sale)
         WHERE r.sale->>'source_sale_id' IS NOT NULL
         ORDER BY i.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    // Las presentaciones activas (caja, media caja...) viajan como productos
    // con su propio código y precio; el stock es lo que cabe en cajas enteras.
    // Sin presentaciones esta consulta devuelve exactamente lo mismo que antes.
    let products: Vec<SnapshotProduct> = sqlx::query_as(
        "SELECT barcode, name, stock, price, base_barcode, units FROM (
             SELECT COALESCE(NULLIF(btrim(v.barcode), ''), NULLIF(btrim(v.sku), ''), v.id::TEXT) AS barcode,
                    concat_ws(' · ', p.name, NULLIF(
                        (SELECT string_agg(value, ' ' ORDER BY key) FROM jsonb_each_text(v.attributes)),
                        '')) AS name,
                    v.stock, v.price,
                    NULL::TEXT AS base_barcode, NULL::INT AS units
             FROM product_variants v
             JOIN products p ON p.id = v.product_id
             WHERE v.is_active AND p.is_active
             UNION ALL
             SELECT btrim(pr.barcode) AS barcode,
                    concat_ws(' · ', p.name, NULLIF(
                        (SELECT string_agg(value, ' ' ORDER BY key) FROM jsonb_each_text(v.attributes)),
                        ''), pr.name) AS name,
                    FLOOR(v.stock::NUMERIC / pr.units)::INT AS stock, pr.price,
                    COALESCE(NULLIF(btrim(v.barcode), ''), NULLIF(btrim(v.sku), ''), v.id::TEXT) AS base_barcode,
                    pr.units AS units
             FROM product_presentations pr
             JOIN product_variants v ON v.id = pr.variant_id
             JOIN products p ON p.id = v.product_id
             WHERE pr.is_active AND pr.for_sale AND v.is_active AND p.is_active
               AND NULLIF(btrim(pr.barcode), '') IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM product_variants x
                               WHERE x.barcode = pr.barcode OR x.sku = pr.barcode
                                  OR x.id::TEXT = pr.barcode)
         ) catalog
         ORDER BY name",
    )
    .fetch_all(&mut *tx)
    .await?;
    // Ya no se excluye a nadie: sin código de barras se usa el SKU (o el id). Se conserva el
    // campo, siempre en 0, para no romper el formato del archivo.
    let skipped_without_barcode: i64 = 0;
    // Los abonos que el propio celular registró no se cuentan: él ya los resta.
    let credit_adjustments: Vec<CreditAdjustment> = sqlx::query_as(
        "SELECT credit_id, worker_id, amount FROM (
             SELECT f.source_credit_id AS credit_id, f.worker_id, f.id,
                    CASE WHEN f.status = 'voided' THEN f.total - p.phone_active
                         ELSE f.returned + p.pc_active - p.phone_voided END AS amount
               FROM fiados f
               CROSS JOIN LATERAL (
                   -- Un abono cobrado por OTRO celular es, para el dueño del fiado, un cobro hecho por fuera.
                   SELECT COALESCE(SUM(amount) FILTER (WHERE device_id = f.device_id AND status = 'active'), 0)::BIGINT AS phone_active,
                          COALESCE(SUM(amount) FILTER (WHERE device_id = f.device_id AND status = 'voided'), 0)::BIGINT AS phone_voided,
                          COALESCE(SUM(amount) FILTER (WHERE device_id IS DISTINCT FROM f.device_id AND status = 'active'), 0)::BIGINT AS pc_active
                     FROM fiado_payments WHERE fiado_id = f.id
               ) p
              -- Sin límite de antigüedad: al dejar de enviar un ajuste, la deuda ya saldada reaparecía en el celular.
              WHERE f.origin = 'movil'
         ) adjusted
         WHERE amount <> 0
         ORDER BY id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let carried_credits: Vec<CarriedCredit> = sqlx::query_as(
        "SELECT f.source_credit_id AS credit_id, a.worker_id, a.customer_id,
                to_char(f.credit_date, 'YYYY-MM-DD') AS date, to_char(f.due_date, 'YYYY-MM-DD') AS due_date,
                (f.total - f.returned - p.paid)::BIGINT AS amount, p.ids AS payment_ids
           FROM fiados f
           JOIN route_assignments a ON a.customer_id = f.customer_id
           CROSS JOIN LATERAL (
               SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'active'), 0)::BIGINT AS paid,
                      COALESCE(array_agg(source_payment_id::TEXT) FILTER (WHERE source_payment_id IS NOT NULL), '{}') AS ids
                 FROM fiado_payments WHERE fiado_id = f.id
           ) p
          WHERE f.origin = 'movil' AND f.status = 'active' AND f.total - f.returned - p.paid > 0
          ORDER BY f.credit_date, f.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let route_stores: Vec<SnapshotStore> = sqlx::query_as(
        "SELECT c.id AS customer_id, a.worker_id, c.name, c.address, c.notes, c.phone,
                COALESCE(c.latitude, l.latitude) AS latitude,
                COALESCE(c.longitude, l.longitude) AS longitude
         FROM route_assignments a
         JOIN customers c ON c.id = a.customer_id AND c.is_active
         LEFT JOIN LATERAL (
             SELECT latitude, longitude FROM workday_customers
             WHERE customer_id = c.id AND latitude IS NOT NULL AND longitude IS NOT NULL
             ORDER BY created_at DESC LIMIT 1
         ) l ON TRUE
         ORDER BY a.worker_id, c.name, c.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let store_links: Vec<StoreLink> = sqlx::query_as(
        "SELECT substring(w.customer_key FROM 7) AS local_id, w.customer_id
           FROM workday_customers w
           JOIN customers c ON c.id = w.customer_id AND c.is_active
          WHERE w.customer_key LIKE 'local:store-%'
          ORDER BY 1, 2",
    )
    .fetch_all(&mut *tx)
    .await?;
    let presentation_rows = products.iter().filter(|p| p.units.is_some()).count() as i64;
    let presentations = (presentation_rows > 0).then_some(presentation_rows);
    let applied_through = super::applied::snapshot_field_in(&mut tx).await?;
    let open_credit_sale_ids = super::open_credit::snapshot_field_with(&mut tx, super::open_credit::OPEN_CREDIT_ENABLED).await?;
    let snapshot_id = record_snapshot_prices(&mut tx, &products).await?;
    tx.commit().await?;
    Ok(InventorySnapshot {
        kind: "inventory_snapshot",
        schema_version: 1,
        base_id,
        snapshot_id,
        generated_on,
        applied_shift_ids,
        applied_before,
        partial_shift_ids,
        unapplied_sale_ids,
        applied_through,
        open_credit_sale_ids,
        products,
        presentations,
        skipped_without_barcode,
        route_stores,
        credit_adjustments,
        carried_credits,
        store_links,
    })
}
