//! Facturas de compra a proveedores: crear, consultar y anular.
//!
//! Reutiliza `inventory::repository::apply_stock_entry` / `apply_stock_out` (stock y
//! movimientos), `receive::weighted_average_cost` (regla de costo promedio ponderado ya
//! usada al recibir listas de compra) y la tabla `debts` (cuentas por pagar).
//! Todo ocurre en UNA transacción y es idempotente por `idempotency_key`.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    actor::declared_actor,
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};
use crate::modules::debts::repository::currency_decimals;
use crate::modules::inventory::{
    dto::{StockEntryDto, StockOutDto},
    models::{MovementReason, MovementType},
    repository as inventory_repo,
};
use crate::modules::suppliers::dto::PaginatedResponse;
use crate::modules::suppliers::purchase_lists::MAX_QTY;
use crate::modules::suppliers::receive::weighted_average_cost_total;
use crate::types::money::{divide_to_currency, round_to_currency};

const MAX_UNIT_COST: i64 = 100_000_000_000_000;
const MAX_LINES: usize = 300;
const MAX_INVOICE: usize = 60;
const MAX_NOTES: usize = 2000;
const MAX_REASON: usize = 500;
const MAX_PAGE_SIZE: i64 = 100;

#[derive(Debug, Clone, Deserialize)]
pub struct PurchaseLineDto {
    pub variant_id: i32,
    /// Cantidad EN LA PRESENTACIÓN elegida (3 = tres cajas). Sin `presentation_id`, unidades.
    pub quantity: i32,
    /// Costo POR PRESENTACIÓN (el de una caja, si se compra por cajas), en centésimas;
    /// sin `presentation_id` es el costo por unidad. 0 = bonificación (no cambia el costo
    /// del producto). El nombre se hereda del contrato anterior.
    pub unit_cost: i64,
    /// Presentación de compra (caja, media caja…). El servidor lee de la base sus unidades,
    /// su estado y `for_purchase`: las unidades nunca las manda el cliente.
    #[serde(default)]
    pub presentation_id: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSupplierPurchaseDto {
    /// La genera la pantalla al abrir el formulario: reenviar no duplica la compra.
    pub idempotency_key: Uuid,
    pub supplier_id: i32,
    pub invoice_number: Option<String>,
    pub purchased_on: NaiveDate,
    /// `paid` | `pending`. Si es `pending` se registra la deuda con el proveedor.
    pub payment_status: String,
    pub due_on: Option<NaiveDate>,
    pub notes: Option<String>,
    pub lines: Vec<PurchaseLineDto>,
    pub created_by: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VoidSupplierPurchaseDto {
    pub reason: String,
    pub voided_by: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SupplierPurchaseFilterDto {
    pub supplier_id: Option<i32>,
    /// `confirmed` | `voided`; vacío = todas.
    pub status: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct SupplierPurchase {
    pub id: i32,
    pub supplier_id: i32,
    pub supplier_name: String,
    pub invoice_number: Option<String>,
    pub purchased_on: NaiveDate,
    pub payment_status: String,
    pub due_on: Option<NaiveDate>,
    pub total: i64,
    pub notes: Option<String>,
    pub status: String,
    pub debt_id: Option<i32>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub voided_at: Option<DateTime<Utc>>,
    pub voided_by: Option<String>,
    pub void_reason: Option<String>,
    pub line_count: i64,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct SupplierPurchaseItem {
    pub id: i32,
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: JsonValue,
    /// SIEMPRE en unidades (el stock se cuenta en unidades).
    pub quantity: i32,
    /// Costo por unidad (un solo redondeo de `line_total / quantity`); informativo.
    pub unit_cost: i64,
    /// Importe exacto de la línea: lo que dice la factura del proveedor.
    pub line_total: i64,
    pub cost_before: i64,
    pub cost_after: i64,
    /// Aditivo: cómo se compró (vacío en compras por unidad y en las anteriores a 075).
    #[sqlx(skip)]
    pub packs: Vec<PurchasePackLine>,
    /// Aditivo: unidades sueltas de la línea = `quantity − Σ packs × units_each`.
    #[sqlx(skip)]
    pub loose_units: i32,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct PurchasePackLine {
    #[serde(skip)]
    pub purchase_item_id: i32,
    pub presentation_id: i32,
    pub presentation_name: String,
    pub packs: i32,
    pub units_each: i32,
    pub pack_cost: i64,
    pub line_total: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SupplierPurchaseDetail {
    pub purchase: SupplierPurchase,
    pub items: Vec<SupplierPurchaseItem>,
    /// `true` si esta llamada repitió una compra ya registrada (no se tocó el stock).
    pub already_registered: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PurchaseVariantSearchDto {
    pub query: String,
    pub limit: Option<i64>,
    /// Con proveedor, la búsqueda ofrece SOLO los productos vinculados a él (U-02). Sin
    /// proveedor (compatibilidad con la interfaz anterior) busca en todo el inventario.
    #[serde(default)]
    pub supplier_id: Option<i32>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct PurchaseVariantOption {
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: JsonValue,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub stock: i32,
    pub cost: i64,
    /// Aditivo: presentaciones activas con `for_purchase` (vacío si no tiene).
    #[sqlx(skip)]
    pub packs: Vec<PackOption>,
}

/// Presentación en la que se puede comprar una variante.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct PackOption {
    #[serde(skip)]
    pub variant_id: i32,
    pub presentation_id: i32,
    pub name: String,
    pub kind: String,
    pub units: i32,
}

/// Presentación en el catálogo de un proveedor, con el último costo de caja que pagó.
#[derive(Debug, Clone, Serialize)]
pub struct CatalogPack {
    pub presentation_id: i32,
    pub name: String,
    pub kind: String,
    pub units: i32,
    /// Último costo por presentación de ESTE proveedor (compras confirmadas); `None` si
    /// nunca la compró: la pantalla propone `cost × units`.
    pub last_pack_cost: Option<i64>,
}

/// Producto vinculado a un proveedor, listo para la rejilla «Entrada por proveedor».
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct CatalogRow {
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: JsonValue,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub stock: i32,
    pub stock_min: i32,
    pub cost: i64,
    pub last_cost: Option<i64>,
    pub supplier_sku: Option<String>,
    pub is_preferred: bool,
    #[sqlx(skip)]
    pub packs: Vec<CatalogPack>,
}

/// Tope de filas del catálogo; más allá se busca por texto.
const CATALOG_LIMIT: i64 = 500;

const PURCHASE_COLS: &str = "p.id, p.supplier_id, s.name AS supplier_name, p.invoice_number,
    p.purchased_on,
    CASE WHEN p.payment_status = 'pending' AND EXISTS (
             SELECT 1 FROM debts d WHERE d.id = p.debt_id AND d.voided_at IS NULL
                AND d.original_amount <= (SELECT COALESCE(SUM(dp.amount), 0) FROM debt_payments dp
                                           WHERE dp.debt_id = d.id AND dp.voided_at IS NULL))
         THEN 'paid' ELSE p.payment_status END AS payment_status, p.due_on, p.total, p.notes, p.status, p.debt_id,
    p.created_by, p.created_at, p.voided_at, p.voided_by, p.void_reason,
    (SELECT COUNT(*) FROM supplier_purchase_items i WHERE i.purchase_id = p.id) AS line_count";

fn overflow() -> AppError {
    AppError::validation("El total de la compra supera el máximo permitido")
}

fn clean(value: &Option<String>, max: usize, label: &str) -> Result<Option<String>, AppError> {
    let Some(text) = value.as_deref().map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    if text.chars().count() > max {
        return Err(AppError::validation(&format!(
            "{label} no puede superar {max} caracteres"
        )));
    }
    Ok(Some(text.to_string()))
}

fn validate_cost(cost: i64, decimals: u8) -> Result<(), AppError> {
    if cost < 0 {
        return Err(AppError::validation(
            "El costo unitario no puede ser negativo",
        ));
    }
    if cost > MAX_UNIT_COST {
        return Err(AppError::validation(
            "El costo unitario supera el máximo permitido",
        ));
    }
    if round_to_currency(cost, decimals) != cost {
        return Err(AppError::validation(&if decimals == 0 {
            "El costo debe ser un valor entero, sin decimales".to_string()
        } else {
            format!("El costo no puede tener más de {decimals} decimales")
        }));
    }
    Ok(())
}

/// Valida las líneas y devuelve el total EXACTO (Σ cantidad × costo en la presentación
/// elegida). Cantidades > 0, costos >= 0 y sin repetidos por (variante, presentación).
/// Que la suma de unidades de un producto quepa en 1..=MAX_QTY se comprueba al resolver
/// las presentaciones, porque las unidades se leen de la base.
pub fn validate_lines(lines: &[PurchaseLineDto], decimals: u8) -> Result<i64, AppError> {
    if lines.is_empty() {
        return Err(AppError::validation(
            "Agrega al menos un producto a la compra",
        ));
    }
    if lines.len() > MAX_LINES {
        return Err(AppError::validation(&format!(
            "Una compra admite hasta {MAX_LINES} productos"
        )));
    }
    let mut seen = HashSet::new();
    let mut total: i64 = 0;
    for line in lines {
        if !seen.insert((line.variant_id, line.presentation_id)) {
            return Err(AppError::validation(if line.presentation_id.is_some() {
                "Una presentación aparece repetida: junta sus cantidades en una sola línea"
            } else {
                "Un producto aparece repetido: junta sus cantidades en una sola línea"
            }));
        }
        if !(1..=MAX_QTY).contains(&line.quantity) {
            return Err(AppError::validation(&format!(
                "La cantidad debe estar entre 1 y {MAX_QTY}"
            )));
        }
        validate_cost(line.unit_cost, decimals)?;
        total = i64::from(line.quantity)
            .checked_mul(line.unit_cost)
            .and_then(|line_total| total.checked_add(line_total))
            .ok_or_else(overflow)?;
    }
    Ok(total)
}

/// Línea ya resuelta contra la base: presentación verificada y unidades calculadas.
#[derive(Debug, Clone)]
struct ResolvedLine {
    quantity: i32,
    unit_cost: i64,
    /// Unidades que aporta la línea (`quantity × units_each`).
    units: i64,
    /// `quantity × unit_cost`, exacto.
    total: i64,
    pack: Option<ResolvedPack>,
}

#[derive(Debug, Clone)]
struct ResolvedPack {
    presentation_id: i32,
    name: String,
    units_each: i32,
}

/// Unidades y total de todas las líneas de UNA variante; `None` si se desborda.
fn group_totals(lines: &[ResolvedLine]) -> Option<(i64, i64)> {
    let mut units: i64 = 0;
    let mut total: i64 = 0;
    for line in lines {
        units = units.checked_add(line.units)?;
        total = total.checked_add(line.total)?;
    }
    Some((units, total))
}

fn purchase_event(
    actor: Option<String>,
    action: &str,
    purchase_id: i32,
    summary: String,
    changes: Option<JsonValue>,
    metadata: JsonValue,
) -> NewAuditEvent {
    NewAuditEvent {
        correlation_id: Some(Uuid::new_v4()),
        category: AuditCategory::Business,
        module: AuditModule::Suppliers,
        action: action.to_string(),
        outcome: AuditOutcome::Success,
        actor,
        entity_type: Some("supplier_purchase".to_string()),
        entity_id: Some(purchase_id.to_string()),
        summary,
        changes,
        metadata: Some(metadata),
        error_message: None,
    }
}

async fn fetch_purchase(pool: &PgPool, id: i32) -> Result<Option<SupplierPurchase>, AppError> {
    sqlx::query_as::<_, SupplierPurchase>(&format!(
        "SELECT {PURCHASE_COLS} FROM supplier_purchases p
         JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(AppError::from)
}

async fn fetch_items(
    pool: &PgPool,
    purchase_id: i32,
) -> Result<Vec<SupplierPurchaseItem>, AppError> {
    let mut items = sqlx::query_as::<_, SupplierPurchaseItem>(
        "SELECT i.id, i.variant_id, i.product_name, v.attributes, i.quantity, i.unit_cost,
                i.line_total, i.cost_before, i.cost_after
         FROM supplier_purchase_items i
         JOIN product_variants v ON v.id = i.variant_id
         WHERE i.purchase_id = $1 ORDER BY i.id",
    )
    .bind(purchase_id)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;
    let ids: Vec<i32> = items.iter().map(|item| item.id).collect();
    let packs = sqlx::query_as::<_, PurchasePackLine>(
        "SELECT purchase_item_id, presentation_id, presentation_name, packs, units_each,
                pack_cost, line_total
         FROM supplier_purchase_item_packs
         WHERE purchase_item_id = ANY($1) ORDER BY id",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;
    let mut by_item: HashMap<i32, Vec<PurchasePackLine>> = HashMap::new();
    for pack in packs {
        by_item.entry(pack.purchase_item_id).or_default().push(pack);
    }
    for item in &mut items {
        item.packs = by_item.remove(&item.id).unwrap_or_default();
        let in_packs: i64 = item
            .packs
            .iter()
            .map(|pack| i64::from(pack.packs) * i64::from(pack.units_each))
            .sum();
        item.loose_units = i32::try_from(i64::from(item.quantity) - in_packs).unwrap_or(0);
    }
    Ok(items)
}

pub async fn get_supplier_purchase(
    pool: &PgPool,
    id: i32,
) -> Result<SupplierPurchaseDetail, AppError> {
    let purchase = fetch_purchase(pool, id)
        .await?
        .ok_or_else(|| AppError::not_found("Compra no encontrada"))?;
    let items = fetch_items(pool, id).await?;
    Ok(SupplierPurchaseDetail {
        purchase,
        items,
        already_registered: false,
    })
}

pub async fn list_supplier_purchases(
    pool: &PgPool,
    filter: SupplierPurchaseFilterDto,
) -> Result<PaginatedResponse<SupplierPurchase>, AppError> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(20).clamp(1, MAX_PAGE_SIZE);
    let status = filter.status.as_deref().filter(|s| !s.is_empty());
    if let Some(status) = status {
        if !matches!(status, "confirmed" | "voided") {
            return Err(AppError::validation("Estado de compra no válido"));
        }
    }

    let push_filters = |builder: &mut QueryBuilder<'_, Postgres>| {
        builder.push(" WHERE TRUE");
        if let Some(supplier_id) = filter.supplier_id {
            builder.push(" AND p.supplier_id = ").push_bind(supplier_id);
        }
        if let Some(status) = status {
            builder.push(" AND p.status = ").push_bind(status.to_string());
        }
    };

    let mut count = QueryBuilder::<Postgres>::new("SELECT COUNT(*) FROM supplier_purchases p");
    push_filters(&mut count);
    let total: i64 = count
        .build_query_scalar()
        .fetch_one(pool)
        .await
        .map_err(AppError::from)?;

    let mut rows = QueryBuilder::<Postgres>::new(format!(
        "SELECT {PURCHASE_COLS} FROM supplier_purchases p JOIN suppliers s ON s.id = p.supplier_id"
    ));
    push_filters(&mut rows);
    rows.push(" ORDER BY p.purchased_on DESC, p.id DESC LIMIT ")
        .push_bind(page_size)
        .push(" OFFSET ")
        .push_bind((page - 1) * page_size);
    let data = rows
        .build_query_as::<SupplierPurchase>()
        .fetch_all(pool)
        .await
        .map_err(AppError::from)?;
    Ok(PaginatedResponse::new(data, total, page, page_size))
}

/// Productos activos para agregar a una compra: busca por nombre, SKU o código de barras.
pub async fn search_purchase_variants(
    pool: &PgPool,
    dto: PurchaseVariantSearchDto,
) -> Result<Vec<PurchaseVariantOption>, AppError> {
    let text = dto.query.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let limit = dto.limit.unwrap_or(15).clamp(1, 50);
    let escaped = text
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{escaped}%");
    let mut options = sqlx::query_as::<_, PurchaseVariantOption>(
        "SELECT v.id AS variant_id, p.name AS product_name, v.attributes, v.sku, v.barcode,
                v.stock, v.cost
         FROM product_variants v JOIN products p ON p.id = v.product_id
         WHERE v.is_active AND p.is_active
           AND ($4::INT IS NULL OR EXISTS (
                SELECT 1 FROM supplier_variants sv
                WHERE sv.variant_id = v.id AND sv.supplier_id = $4))
           AND (p.name ILIKE $1 OR v.sku ILIKE $1 OR v.barcode = $2 OR v.barcode ILIKE $1)
         ORDER BY (v.barcode = $2) DESC NULLS LAST, p.name, v.id
         LIMIT $3",
    )
    .bind(&pattern)
    .bind(text)
    .bind(limit)
    .bind(dto.supplier_id)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;
    let ids: Vec<i32> = options.iter().map(|option| option.variant_id).collect();
    let mut packs = purchase_packs_for(pool, &ids).await?;
    for option in &mut options {
        option.packs = packs.remove(&option.variant_id).unwrap_or_default();
    }
    Ok(options)
}

/// Presentaciones en las que hoy se puede comprar cada variante (activas y `for_purchase`),
/// en UNA consulta. De menor a mayor cantidad de unidades.
async fn purchase_packs_for(
    pool: &PgPool,
    variant_ids: &[i32],
) -> Result<HashMap<i32, Vec<PackOption>>, AppError> {
    let mut map: HashMap<i32, Vec<PackOption>> = HashMap::new();
    if variant_ids.is_empty() {
        return Ok(map);
    }
    let rows = sqlx::query_as::<_, PackOption>(
        "SELECT variant_id, id AS presentation_id, name, kind, units
         FROM product_presentations
         WHERE variant_id = ANY($1) AND is_active AND for_purchase
         ORDER BY variant_id, units DESC, id",
    )
    .bind(variant_ids)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;
    for row in rows {
        map.entry(row.variant_id).or_default().push(row);
    }
    Ok(map)
}

/// Catálogo de un proveedor para «Entrada por proveedor»: sus productos vinculados y
/// activos con stock, costos y presentaciones de compra. Solo lectura, sin N+1.
pub async fn list_supplier_purchase_catalog(
    pool: &PgPool,
    supplier_id: i32,
) -> Result<Vec<CatalogRow>, AppError> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM suppliers WHERE id = $1)")
        .bind(supplier_id)
        .fetch_one(pool)
        .await
        .map_err(AppError::from)?;
    if !exists {
        return Err(AppError::not_found("Proveedor no encontrado"));
    }
    let mut rows = sqlx::query_as::<_, CatalogRow>(
        "SELECT v.id AS variant_id, p.name AS product_name, v.attributes, v.sku, v.barcode,
                v.stock, v.stock_min, v.cost, sv.last_cost, sv.supplier_sku, sv.is_preferred
         FROM supplier_variants sv
         JOIN product_variants v ON v.id = sv.variant_id
         JOIN products p ON p.id = v.product_id
         WHERE sv.supplier_id = $1 AND v.is_active AND p.is_active
         ORDER BY sv.is_preferred DESC, lower(p.name), v.id
         LIMIT $2",
    )
    .bind(supplier_id)
    .bind(CATALOG_LIMIT)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;
    let ids: Vec<i32> = rows.iter().map(|row| row.variant_id).collect();
    let mut packs = purchase_packs_for(pool, &ids).await?;
    // Último costo por presentación que ESTE proveedor facturó (compras confirmadas).
    let last_costs: Vec<(i32, i64)> = sqlx::query_as(
        "SELECT DISTINCT ON (k.presentation_id) k.presentation_id, k.pack_cost
         FROM supplier_purchase_item_packs k
         JOIN supplier_purchase_items i ON i.id = k.purchase_item_id
         JOIN supplier_purchases sp ON sp.id = i.purchase_id
         WHERE sp.supplier_id = $1 AND sp.status = 'confirmed' AND i.variant_id = ANY($2)
         ORDER BY k.presentation_id, sp.purchased_on DESC, sp.id DESC",
    )
    .bind(supplier_id)
    .bind(&ids)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;
    let last_costs: HashMap<i32, i64> = last_costs.into_iter().collect();
    for row in &mut rows {
        row.packs = packs
            .remove(&row.variant_id)
            .unwrap_or_default()
            .into_iter()
            .map(|pack| CatalogPack {
                last_pack_cost: last_costs.get(&pack.presentation_id).copied(),
                presentation_id: pack.presentation_id,
                name: pack.name,
                kind: pack.kind,
                units: pack.units,
            })
            .collect();
    }
    Ok(rows)
}

async fn existing_by_key(
    pool: &PgPool,
    key: Uuid,
) -> Result<Option<SupplierPurchaseDetail>, AppError> {
    let id: Option<i32> =
        sqlx::query_scalar("SELECT id FROM supplier_purchases WHERE idempotency_key = $1")
            .bind(key)
            .fetch_optional(pool)
            .await
            .map_err(AppError::from)?;
    match id {
        Some(id) => {
            let mut detail = get_supplier_purchase(pool, id).await?;
            detail.already_registered = true;
            Ok(Some(detail))
        }
        None => Ok(None),
    }
}

/// Rechaza la compra si alguna línea usa un producto que NO está vinculado al proveedor.
/// El mensaje nombra los productos y dice cómo arreglarlo. Productos inexistentes se dejan
/// pasar: los reporta la validación posterior con su propio mensaje.
async fn ensure_lines_linked(
    conn: &mut sqlx::PgConnection,
    supplier_id: i32,
    supplier_name: &str,
    lines: &[PurchaseLineDto],
) -> Result<(), AppError> {
    let mut wanted: Vec<i32> = lines.iter().map(|line| line.variant_id).collect();
    wanted.sort_unstable();
    wanted.dedup();
    if wanted.is_empty() {
        return Ok(());
    }
    let linked: Vec<i32> = sqlx::query_scalar(
        "SELECT variant_id FROM supplier_variants
         WHERE supplier_id = $1 AND variant_id = ANY($2)
         ORDER BY variant_id
         FOR KEY SHARE",
    )
    .bind(supplier_id)
    .bind(&wanted)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::from)?;
    let linked: HashSet<i32> = linked.into_iter().collect();
    let missing: Vec<i32> = wanted
        .into_iter()
        .filter(|id| !linked.contains(id))
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    let names: Vec<(String, JsonValue)> = sqlx::query_as(
        "SELECT p.name, v.attributes
         FROM product_variants v JOIN products p ON p.id = v.product_id
         WHERE v.id = ANY($1)
         ORDER BY p.name, v.id",
    )
    .bind(&missing)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::from)?;
    if names.is_empty() {
        return Ok(());
    }
    Err(AppError::validation(&unlinked_message(supplier_name, &names)))
}

/// Texto claro del rechazo: hasta 5 productos y «y N más».
fn unlinked_message(supplier_name: &str, products: &[(String, JsonValue)]) -> String {
    let shown: Vec<String> = products
        .iter()
        .take(5)
        .map(|(name, attributes)| {
            let detail = attribute_text(attributes);
            if detail.is_empty() {
                format!("«{name}»")
            } else {
                format!("«{name} ({detail})»")
            }
        })
        .collect();
    let extra = products.len().saturating_sub(5);
    let mut list = shown.join(", ");
    if extra > 0 {
        list.push_str(&format!(" y {extra} más"));
    }
    let (verb, noun) = if products.len() == 1 {
        ("no está vinculado", "este producto")
    } else {
        ("no están vinculados", "estos productos")
    };
    format!(
        "{list} {verb} al proveedor «{supplier_name}». Solo se pueden comprar productos de ese \
         proveedor: vincula {noun} desde Proveedores → Productos → Asignar productos, o quítalo \
         de la compra"
    )
}

fn attribute_text(attributes: &JsonValue) -> String {
    match attributes.as_object() {
        Some(map) => map
            .values()
            .filter_map(|value| value.as_str().map(str::to_owned))
            .collect::<Vec<_>>()
            .join(" · "),
        None => String::new(),
    }
}

pub async fn create_supplier_purchase(
    pool: &PgPool,
    dto: CreateSupplierPurchaseDto,
) -> Result<SupplierPurchaseDetail, AppError> {
    // Reintento con la misma clave: devuelve lo ya registrado sin tocar el stock.
    if let Some(existing) = existing_by_key(pool, dto.idempotency_key).await? {
        return Ok(existing);
    }

    let decimals = currency_decimals(pool).await.map_err(AppError::from)?;
    let total = validate_lines(&dto.lines, decimals)?;
    let invoice = clean(&dto.invoice_number, MAX_INVOICE, "El número de factura")?;
    let notes = clean(&dto.notes, MAX_NOTES, "Las notas")?;
    let pending = match dto.payment_status.as_str() {
        "paid" => false,
        "pending" => true,
        _ => {
            return Err(AppError::validation(
                "Indica si la compra está pagada o pendiente",
            ))
        }
    };
    if pending && total <= 0 {
        return Err(AppError::validation(
            "Una compra pendiente de pago debe tener un total mayor a cero",
        ));
    }
    let actor = declared_actor(&dto.created_by);
    let created_by = actor.clone().unwrap_or_else(|| "system".to_string());

    let mut tx = pool.begin().await.map_err(AppError::from)?;

    let today: NaiveDate = sqlx::query_scalar("SELECT CURRENT_DATE")
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::from)?;
    if dto.purchased_on > today + Duration::days(1) {
        return Err(AppError::validation(
            "La fecha de la compra no puede ser futura",
        ));
    }

    let supplier: Option<(String, bool, Option<i32>)> =
        sqlx::query_as("SELECT name, is_active, payment_terms_days FROM suppliers WHERE id = $1")
            .bind(dto.supplier_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(AppError::from)?;
    let Some((supplier_name, supplier_active, terms)) = supplier else {
        return Err(AppError::not_found("Proveedor no encontrado"));
    };
    if !supplier_active {
        return Err(AppError::validation(
            "El proveedor está inactivo: actívalo para registrar compras",
        ));
    }

    // U-02: SOLO se compran productos vinculados a este proveedor. La regla vive aquí (no solo
    // en la pantalla). `FOR KEY SHARE` impide que otro proceso desvincule el producto mientras
    // se registra la compra, sin chocar con la actualización del costo habitual (más abajo).
    ensure_lines_linked(&mut tx, dto.supplier_id, &supplier_name, &dto.lines).await?;

    let due_on = if pending {
        let due = dto
            .due_on
            .unwrap_or(dto.purchased_on + Duration::days(i64::from(terms.unwrap_or(0))));
        if due < dto.purchased_on {
            return Err(AppError::validation(
                "El vencimiento no puede ser anterior a la fecha de la compra",
            ));
        }
        Some(due)
    } else {
        None
    };

    if let Some(number) = &invoice {
        let duplicated: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM supplier_purchases
                WHERE supplier_id = $1 AND status = 'confirmed'
                  AND lower(btrim(invoice_number)) = lower($2))",
        )
        .bind(dto.supplier_id)
        .bind(number)
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::from)?;
        if duplicated {
            return Err(AppError::conflict(
                "Ya registraste una compra con ese número de factura para este proveedor",
            ));
        }
    }

    let inserted: Option<i32> = sqlx::query_scalar(
        "INSERT INTO supplier_purchases
             (supplier_id, invoice_number, purchased_on, payment_status, due_on, total, notes,
              idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id",
    )
    .bind(dto.supplier_id)
    .bind(&invoice)
    .bind(dto.purchased_on)
    .bind(&dto.payment_status)
    .bind(due_on)
    .bind(total)
    .bind(&notes)
    .bind(dto.idempotency_key)
    .bind(&created_by)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::from)?;
    let Some(purchase_id) = inserted else {
        // Otro envío con la misma clave ganó la carrera.
        tx.rollback().await.map_err(AppError::from)?;
        return existing_by_key(pool, dto.idempotency_key)
            .await?
            .ok_or_else(|| AppError::conflict("La compra ya se está registrando"));
    };

    // Orden fijo de bloqueo (variante, presentación): evita interbloqueos entre compras.
    let mut lines = dto.lines.clone();
    lines.sort_by_key(|line| (line.variant_id, line.presentation_id.unwrap_or(0)));
    let note = match &invoice {
        Some(number) => format!("Compra #{purchase_id} a {supplier_name} (factura {number})"),
        None => format!("Compra #{purchase_id} a {supplier_name}"),
    };
    let mut units: i64 = 0;
    let mut products = 0usize;
    let mut cost_changes = 0usize;
    let mut grand_total: i64 = 0;

    // Una fila de supplier_purchase_items por variante: las líneas de la misma variante
    // (unidades + cajas + media caja…) se funden en una sola.
    let mut start = 0;
    while start < lines.len() {
        let variant_id = lines[start].variant_id;
        let mut end = start;
        while end < lines.len() && lines[end].variant_id == variant_id {
            end += 1;
        }
        let group = &lines[start..end];
        start = end;

        let info: Option<(String, bool, bool)> = sqlx::query_as(
            "SELECT p.name, v.is_active, p.is_active
             FROM product_variants v JOIN products p ON p.id = v.product_id
             WHERE v.id = $1 FOR UPDATE OF v",
        )
        .bind(variant_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(AppError::from)?;
        let Some((product_name, variant_active, product_active)) = info else {
            return Err(AppError::validation(
                "Un producto de la compra ya no existe. Recarga e inténtalo de nuevo",
            ));
        };
        if !variant_active || !product_active {
            return Err(AppError::validation(&format!(
                "«{product_name}» está desactivado: actívalo antes de registrar la compra"
            )));
        }

        // Presentaciones: se leen de la base con la variante ya bloqueada. El cliente
        // nunca manda unidades; solo cuántas presentaciones y a qué costo cada una.
        let mut resolved: Vec<ResolvedLine> = Vec::with_capacity(group.len());
        for line in group {
            let pack = match line.presentation_id {
                None => None,
                Some(presentation_id) => {
                    let row: Option<(i32, String, i32, bool, bool)> = sqlx::query_as(
                        "SELECT variant_id, name, units, is_active, for_purchase
                         FROM product_presentations WHERE id = $1 FOR SHARE",
                    )
                    .bind(presentation_id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(AppError::from)?;
                    let Some((owner, name, units_each, active, for_purchase)) = row else {
                        return Err(AppError::validation(&format!(
                            "Una presentación de «{product_name}» ya no existe. Recarga e inténtalo de nuevo"
                        )));
                    };
                    if owner != variant_id {
                        return Err(AppError::validation(&format!(
                            "La presentación «{name}» no pertenece a «{product_name}»"
                        )));
                    }
                    if !active || !for_purchase {
                        return Err(AppError::validation(&format!(
                            "La presentación «{name}» de «{product_name}» ya no se compra: elige otra o compra por unidad"
                        )));
                    }
                    Some(ResolvedPack {
                        presentation_id,
                        name,
                        units_each,
                    })
                }
            };
            let units_each = pack.as_ref().map_or(1, |pack| i64::from(pack.units_each));
            resolved.push(ResolvedLine {
                quantity: line.quantity,
                unit_cost: line.unit_cost,
                units: i64::from(line.quantity)
                    .checked_mul(units_each)
                    .ok_or_else(overflow)?,
                total: i64::from(line.quantity)
                    .checked_mul(line.unit_cost)
                    .ok_or_else(overflow)?,
                pack,
            });
        }
        let (group_units, group_total) = group_totals(&resolved).ok_or_else(overflow)?;
        if !(1..=i64::from(MAX_QTY)).contains(&group_units) {
            return Err(AppError::validation(&format!(
                "«{product_name}» suma {group_units} unidades: la cantidad por producto debe estar entre 1 y {MAX_QTY}"
            )));
        }
        let group_units_i32 = i32::try_from(group_units).map_err(|_| overflow())?;
        // Costo unitario informativo: UN solo redondeo del total entre las unidades.
        let unit_cost = divide_to_currency(group_total, group_units, decimals).ok_or_else(overflow)?;

        let variant = inventory_repo::apply_stock_entry(
            &mut tx,
            StockEntryDto {
                variant_id,
                quantity: group_units_i32,
                unit_cost: Some(unit_cost),
                notes: Some(note.clone()),
                created_by: actor.clone(),
                idempotency_key: None,
            },
            MovementType::Purchase,
        )
        .await
        .map_err(AppError::from)?;

        // Enlaza el movimiento recién creado (la variante sigue bloqueada) con la compra.
        sqlx::query(
            "UPDATE inventory_movements SET purchase_id = $2
             WHERE id = (SELECT MAX(id) FROM inventory_movements WHERE variant_id = $1)",
        )
        .bind(variant_id)
        .bind(purchase_id)
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;

        // Regla de costo: promedio ponderado sobre el TOTAL de la línea (un solo redondeo).
        // Total 0 = bonificación: el stock entra y el costo no cambia.
        let cost_before = variant.cost;
        let mut cost_after = cost_before;
        if group_total > 0 {
            cost_after = weighted_average_cost_total(
                variant.stock - group_units_i32,
                variant.cost,
                group_units_i32,
                group_total,
                decimals,
            )?;
            if cost_after != cost_before {
                sqlx::query("UPDATE product_variants SET cost = $2 WHERE id = $1")
                    .bind(variant_id)
                    .bind(cost_after)
                    .execute(&mut *tx)
                    .await
                    .map_err(AppError::from)?;
                cost_changes += 1;
            }
            sqlx::query(
                "INSERT INTO supplier_variants
                     (supplier_id, variant_id, last_cost, last_purchase_at, created_by)
                 VALUES ($1, $2, $3, NOW(), $4)
                 ON CONFLICT (supplier_id, variant_id) DO UPDATE
                 SET last_cost = EXCLUDED.last_cost, last_purchase_at = NOW()",
            )
            .bind(dto.supplier_id)
            .bind(variant_id)
            .bind(unit_cost)
            .bind(&created_by)
            .execute(&mut *tx)
            .await
            .map_err(AppError::from)?;
        }

        let item_id: i32 = sqlx::query_scalar(
            "INSERT INTO supplier_purchase_items
                 (purchase_id, variant_id, product_name, quantity, unit_cost, line_total,
                  cost_before, cost_after)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id",
        )
        .bind(purchase_id)
        .bind(variant_id)
        .bind(&product_name)
        .bind(group_units_i32)
        .bind(unit_cost)
        .bind(group_total)
        .bind(cost_before)
        .bind(cost_after)
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::from)?;
        for line in &resolved {
            let Some(pack) = &line.pack else { continue };
            sqlx::query(
                "INSERT INTO supplier_purchase_item_packs
                     (purchase_item_id, presentation_id, presentation_name, packs, units_each,
                      pack_cost, line_total)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)",
            )
            .bind(item_id)
            .bind(pack.presentation_id)
            .bind(&pack.name)
            .bind(line.quantity)
            .bind(pack.units_each)
            .bind(line.unit_cost)
            .bind(line.total)
            .execute(&mut *tx)
            .await
            .map_err(AppError::from)?;
        }
        units += group_units;
        products += 1;
        grand_total = grand_total.checked_add(group_total).ok_or_else(overflow)?;
    }
    if grand_total != total {
        // No debería pasar (misma aritmética); si pasara, nada se escribe.
        return Err(AppError::validation(
            "El total de la compra no coincide con sus líneas. Recarga e inténtalo de nuevo",
        ));
    }

    if pending {
        let concept = match &invoice {
            Some(number) => format!("Compra a proveedor — factura {number}"),
            None => format!("Compra a proveedor #{purchase_id}"),
        };
        let debt_id: i32 = sqlx::query_scalar(
            "INSERT INTO debts
                 (creditor_name, category, nature, concept, original_amount, issued_on, due_on,
                  document_ref, notes, idempotency_key, created_by)
             VALUES ($1, 'business_operation', 'operating', $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING id",
        )
        .bind(&supplier_name)
        .bind(concept)
        .bind(total)
        .bind(dto.purchased_on)
        .bind(due_on)
        .bind(&invoice)
        .bind(&notes)
        .bind(dto.idempotency_key)
        .bind(&created_by)
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::from)?;
        sqlx::query("UPDATE supplier_purchases SET debt_id = $2 WHERE id = $1")
            .bind(purchase_id)
            .bind(debt_id)
            .execute(&mut *tx)
            .await
            .map_err(AppError::from)?;
    }

    audit_repo::insert_event(
        &mut tx,
        purchase_event(
            actor,
            "supplier_purchase_create",
            purchase_id,
            format!(
                "Compra #{purchase_id} a {supplier_name}: {products} productos, {units} unidades"
            ),
            None,
            json!({
                "supplier_id": dto.supplier_id,
                "invoice_number": invoice,
                "total": total,
                "payment_status": dto.payment_status,
                "lines": lines.len(),
                "products": products,
                "units": units,
                "cost_changes": cost_changes,
            }),
        ),
    )
    .await
    .map_err(AppError::from)?;

    tx.commit().await.map_err(AppError::from)?;
    get_supplier_purchase(pool, purchase_id).await
}

/// Anula una compra: revierte el stock solo si ningún producto quedaría en negativo.
pub async fn void_supplier_purchase(
    pool: &PgPool,
    id: i32,
    dto: VoidSupplierPurchaseDto,
) -> Result<SupplierPurchaseDetail, AppError> {
    let reason = dto.reason.trim().to_string();
    if reason.is_empty() {
        return Err(AppError::validation("Indica el motivo de la anulación"));
    }
    if reason.chars().count() > MAX_REASON {
        return Err(AppError::validation(&format!(
            "El motivo no puede superar {MAX_REASON} caracteres"
        )));
    }
    let actor = declared_actor(&dto.voided_by);
    let mut tx = pool.begin().await.map_err(AppError::from)?;

    let header: Option<(String, Option<i32>, i32, i64)> = sqlx::query_as(
        "SELECT status, debt_id, supplier_id, total FROM supplier_purchases
         WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::from)?;
    let Some((status, debt_id, supplier_id, total)) = header else {
        return Err(AppError::not_found("Compra no encontrada"));
    };
    if status == "voided" {
        return Err(AppError::validation("Esta compra ya está anulada"));
    }

    if let Some(debt_id) = debt_id {
        let payments: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM debt_payments WHERE debt_id = $1 AND voided_at IS NULL",
        )
        .bind(debt_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::from)?;
        if payments > 0 {
            return Err(AppError::validation(
                "La deuda de esta compra ya tiene pagos. Anula primero esos pagos en Deudas y vuelve a intentarlo",
            ));
        }
    }

    let items: Vec<(i32, String, i32, i64, i64)> = sqlx::query_as(
        "SELECT variant_id, product_name, quantity, cost_before, cost_after
         FROM supplier_purchase_items WHERE purchase_id = $1 ORDER BY variant_id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::from)?;

    // Primero se verifica todo (con las variantes bloqueadas); solo después se mueve stock.
    let mut blocked: Vec<String> = Vec::new();
    for (variant_id, name, quantity, _, _) in &items {
        let stock: i32 =
            sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1 FOR UPDATE")
                .bind(variant_id)
                .fetch_one(&mut *tx)
                .await
                .map_err(AppError::from)?;
        if stock < *quantity {
            blocked.push(format!(
                "«{name}» (quedan {stock}, la compra trajo {quantity})"
            ));
        }
    }
    if !blocked.is_empty() {
        return Err(AppError::validation(&format!(
            "No se puede anular: ya se vendió o usó parte de lo comprado y el stock quedaría en negativo en {}. Registra un ajuste de inventario si corresponde",
            blocked.join("; ")
        )));
    }

    let note = format!("Anulación de la compra #{id}");
    let mut costs_restored = 0usize;
    for (variant_id, _, quantity, cost_before, cost_after) in &items {
        inventory_repo::apply_stock_out(
            &mut tx,
            StockOutDto {
                variant_id: *variant_id,
                quantity: *quantity,
                unit_cost: None,
                reason: Some(MovementReason::Other),
                notes: Some(note.clone()),
                created_by: actor.clone(),
                sale_id: None,
                idempotency_key: None,
            },
            MovementType::ManualOut,
        )
        .await
        .map_err(AppError::from)?;
        sqlx::query(
            "UPDATE inventory_movements SET purchase_id = $2
             WHERE id = (SELECT MAX(id) FROM inventory_movements WHERE variant_id = $1)",
        )
        .bind(variant_id)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;
        // El costo solo vuelve atrás si nadie lo cambió después de esta compra.
        let restored = sqlx::query(
            "UPDATE product_variants SET cost = $2 WHERE id = $1 AND cost = $3 AND cost <> $2",
        )
        .bind(variant_id)
        .bind(cost_before)
        .bind(cost_after)
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;
        costs_restored += restored.rows_affected() as usize;
    }

    if let Some(debt_id) = debt_id {
        sqlx::query(
            "UPDATE debts SET voided_at = NOW(), voided_by = $2, void_reason = $3 WHERE id = $1",
        )
        .bind(debt_id)
        .bind(&actor)
        .bind(format!("Compra #{id} anulada: {reason}"))
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;
    }

    sqlx::query(
        "UPDATE supplier_purchases
         SET status = 'voided', voided_at = NOW(), voided_by = $2, void_reason = $3
         WHERE id = $1",
    )
    .bind(id)
    .bind(&actor)
    .bind(&reason)
    .execute(&mut *tx)
    .await
    .map_err(AppError::from)?;

    audit_repo::insert_event(
        &mut tx,
        purchase_event(
            actor,
            "supplier_purchase_void",
            id,
            format!("Compra #{id} anulada"),
            Some(json!({ "status": { "from": "confirmed", "to": "voided" } })),
            json!({
                "reason": reason,
                "supplier_id": supplier_id,
                "total": total,
                "lines": items.len(),
                "costs_restored": costs_restored,
                "debt_voided": debt_id,
            }),
        ),
    )
    .await
    .map_err(AppError::from)?;

    tx.commit().await.map_err(AppError::from)?;
    get_supplier_purchase(pool, id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(variant_id: i32, quantity: i32, unit_cost: i64) -> PurchaseLineDto {
        PurchaseLineDto {
            variant_id,
            quantity,
            unit_cost,
            presentation_id: None,
        }
    }

    fn pack_line(variant_id: i32, quantity: i32, unit_cost: i64, presentation_id: i32) -> PurchaseLineDto {
        PurchaseLineDto {
            presentation_id: Some(presentation_id),
            ..line(variant_id, quantity, unit_cost)
        }
    }

    #[test]
    fn unlinked_message_names_products_and_caps_the_list() {
        let one = vec![("Gomitas".to_string(), json!({}))];
        let text = unlinked_message("Dulces del Norte", &one);
        assert!(text.contains("«Gomitas» no está vinculado al proveedor «Dulces del Norte»"));
        assert!(text.contains("Asignar productos"));
        let many: Vec<(String, JsonValue)> = (1..=7)
            .map(|n| (format!("P{n}"), json!({"talla": "M"})))
            .collect();
        let text = unlinked_message("X", &many);
        assert!(text.contains("«P1 (M)»") && text.contains("«P5 (M)»"));
        assert!(!text.contains("P6") && text.contains("y 2 más"));
        assert!(text.contains("no están vinculados"));
    }

    #[test]
    fn repeated_lines_are_rejected_per_variant_and_presentation() {
        // Mismo producto en unidades y en cajas: permitido (mezcla).
        assert!(validate_lines(&[line(1, 2, 100), pack_line(1, 3, 1_000_000, 7)], 0).is_ok());
        // Dos presentaciones distintas del mismo producto: permitido.
        assert!(validate_lines(&[pack_line(1, 1, 100, 7), pack_line(1, 1, 100, 8)], 0).is_ok());
        // Misma presentación dos veces o dos líneas «unidad»: rechazado.
        assert!(validate_lines(&[pack_line(1, 1, 100, 7), pack_line(1, 2, 100, 7)], 0).is_err());
        assert!(validate_lines(&[line(1, 1, 100), line(1, 2, 100)], 0).is_err());
    }

    #[test]
    fn pack_total_is_exact_packs_times_pack_cost() {
        // 7 cajas a 100.000,00 cada una = 700.000,00 exactos, sin importar las unidades.
        let total = validate_lines(&[pack_line(1, 7, 10_000_000, 7)], 0).unwrap();
        assert_eq!(total, 70_000_000);
    }

    #[test]
    fn group_totals_sum_units_and_money_and_detect_overflow() {
        let resolved = |quantity: i32, unit_cost: i64, units_each: i64| ResolvedLine {
            quantity,
            unit_cost,
            units: i64::from(quantity) * units_each,
            total: i64::from(quantity) * unit_cost,
            pack: None,
        };
        // 13 cajas ×12 + 1 media caja ×6 + 2 sueltas = 164 unidades.
        let lines = [
            resolved(13, 1_000_000, 12),
            resolved(1, 500_000, 6),
            resolved(2, 90_000, 1),
        ];
        assert_eq!(group_totals(&lines), Some((164, 13_000_000 + 500_000 + 180_000)));
        let huge = [resolved(1, i64::MAX, 1), resolved(1, 1, 1)];
        assert_eq!(group_totals(&huge), None);
    }

    #[test]
    fn total_is_the_sum_of_quantity_times_cost() {
        let total = validate_lines(&[line(1, 3, 150_000), line(2, 2, 25_000)], 0).unwrap();
        assert_eq!(total, 500_000);
    }

    #[test]
    fn rejects_empty_repeated_and_out_of_range_lines() {
        assert!(validate_lines(&[], 0).is_err());
        assert!(validate_lines(&[line(1, 1, 100), line(1, 1, 100)], 0).is_err());
        assert!(validate_lines(&[line(1, 0, 100)], 0).is_err());
        assert!(validate_lines(&[line(1, -2, 100)], 0).is_err());
        assert!(validate_lines(&[line(1, MAX_QTY + 1, 100)], 0).is_err());
        assert!(validate_lines(&[line(1, 1, -100)], 0).is_err());
        assert!(validate_lines(&[line(1, 1, MAX_UNIT_COST + 100)], 0).is_err());
    }

    #[test]
    fn zero_cost_is_allowed_as_a_bonus_line() {
        assert_eq!(validate_lines(&[line(1, 4, 0)], 0).unwrap(), 0);
    }

    #[test]
    fn cost_precision_follows_the_currency() {
        assert!(validate_lines(&[line(1, 1, 150_050)], 0).is_err());
        assert!(validate_lines(&[line(1, 1, 150_050)], 2).is_ok());
        assert!(validate_lines(&[line(1, 1, 150_055)], 2).is_ok());
        assert!(validate_lines(&[line(1, 1, 150_055)], 1).is_err());
    }

    #[test]
    fn total_overflow_is_an_error_not_a_panic() {
        let lines: Vec<PurchaseLineDto> = (1..=250)
            .map(|id| line(id, MAX_QTY, MAX_UNIT_COST))
            .collect();
        assert!(validate_lines(&lines, 0).is_err());
    }

    #[test]
    fn text_fields_are_trimmed_and_bounded() {
        assert_eq!(
            clean(&Some("  F-1 ".into()), 10, "x").unwrap(),
            Some("F-1".into())
        );
        assert_eq!(clean(&Some("   ".into()), 10, "x").unwrap(), None);
        assert!(clean(&Some("a".repeat(11)), 10, "x").is_err());
    }
}
