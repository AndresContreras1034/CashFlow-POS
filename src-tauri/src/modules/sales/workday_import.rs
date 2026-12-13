use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Postgres, Transaction};

use crate::{
    modules::{
        audit::{
            dto::NewAuditEvent,
            models::{AuditCategory, AuditModule, AuditOutcome},
            repository as audit_repository,
        },
        inventory::{dto::StockOutDto, models::MovementType, repository as inventory_repository},
        sales::models::PaymentMethod,
    },
    types::money::tax_included_in,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkdaySalesImportReport {
    pub export_id: String,
    pub device_id: String,
    pub imported: Vec<ImportedSale>,
    pub rejected: Vec<RejectedSale>,
    #[serde(default)]
    pub replayed: bool,
    /// La jornada venía firmada por un celular vinculado.
    #[serde(default)]
    pub signed: bool,
    #[serde(default)]
    pub device_fingerprint: Option<String>,
    /// Contra qué se compararon los precios: `snapshot` (el inventario que
    /// se envió a ese celular), `current_catalog` o `unknown_snapshot`.
    #[serde(default)]
    pub price_reference: Option<String>,
    /// Líneas vendidas a un precio distinto del de referencia. No bloquean
    /// la importación: los precios pueden cambiar y hay ventas legítimas con
    /// otro precio, pero quedan a la vista y en la auditoría.
    #[serde(default)]
    pub price_warnings: Vec<PriceWarning>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PriceWarning {
    pub source_sale_id: String,
    pub source_invoice: String,
    pub barcode: String,
    pub quantity: i32,
    /// `None` si el producto no estaba en la lista de referencia.
    pub expected_price: Option<i64>,
    pub received_price: i64,
}

/// Precios contra los que se revisa cada línea vendida.
enum PriceReference {
    /// El inventario enviado al celular, por código de barras.
    Snapshot(HashMap<String, i64>),
    /// El catálogo actual, por variante.
    Current(HashMap<i32, i64>),
}

impl PriceReference {
    fn expected(&self, barcode: &str, variant_id: i32) -> Option<i64> {
        match self {
            Self::Snapshot(prices) => prices.get(barcode.trim()).copied(),
            Self::Current(prices) => prices.get(&variant_id).copied(),
        }
    }
}

async fn load_price_reference(
    tx: &mut Transaction<'_, Postgres>,
    payload: &Value,
) -> Result<(PriceReference, &'static str), sqlx::Error> {
    let snapshot_id = payload
        .get("catalog_snapshot_id")
        .and_then(Value::as_str)
        .and_then(|id| uuid::Uuid::parse_str(id.trim()).ok());
    if let Some(id) = snapshot_id {
        let prices: Option<sqlx::types::Json<HashMap<String, i64>>> =
            sqlx::query_scalar("SELECT prices FROM inventory_snapshots WHERE id = $1")
                .bind(id)
                .fetch_optional(&mut **tx)
                .await?;
        if let Some(prices) = prices {
            return Ok((PriceReference::Snapshot(prices.0), "snapshot"));
        }
    }
    let current: Vec<(i32, i64)> = sqlx::query_as("SELECT id, price FROM product_variants")
        .fetch_all(&mut **tx)
        .await?;
    let kind = if snapshot_id.is_some() {
        "unknown_snapshot"
    } else {
        "current_catalog"
    };
    Ok((PriceReference::Current(current.into_iter().collect()), kind))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportedSale {
    pub source_sale_id: String,
    pub source_invoice: String,
    pub sale_id: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RejectedSale {
    pub source_sale_id: String,
    pub reason: String,
}

#[derive(Debug, Deserialize)]
struct WorkdaySale {
    id: String,
    invoice: String,
    created_at: String,
    #[serde(default)]
    customer_key: Option<String>,
    #[serde(default)]
    observations: Option<String>,
    status: String,
    subtotal: i64,
    discount: i64,
    tax: i64,
    total: i64,
    items: Vec<WorkdaySaleItem>,
    payments: Vec<WorkdaySalePayment>,
}

#[derive(Debug, Deserialize)]
struct WorkdaySaleItem {
    barcode: String,
    quantity: i32,
    unit_price: i64,
    discount: i64,
    tax: i64,
    subtotal: i64,
}

#[derive(Debug, Deserialize)]
struct WorkdaySalePayment {
    method: PaymentMethod,
    amount: i64,
}

#[derive(Debug, Deserialize)]
struct WorkdayEnvelope {
    schema_version: i64,
    export_id: String,
    exported_at: String,
    source: WorkdaySource,
    worker: WorkdayWorker,
    #[serde(default)]
    route: Option<WorkdayRoute>,
    shift: WorkdayShift,
    #[serde(default)]
    cash: Option<WorkdayCash>,
    customers_registered: Vec<WorkdayCustomer>,
    visits: Vec<WorkdayVisit>,
    sales: Vec<Value>,
    #[serde(default)]
    summary: Option<WorkdaySummary>,
}

#[derive(Debug, Deserialize)]
struct WorkdaySource {
    application: String,
    device_id: String,
}

#[derive(Debug, Deserialize)]
struct WorkdayWorker {
    id: String,
    name: String,
    #[serde(default)]
    phone: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WorkdayRoute {
    id: String,
    name: String,
    stops: Vec<WorkdayStop>,
}

#[derive(Debug, Deserialize)]
struct WorkdayStop {
    sequence: i64,
    customer_key: String,
    customer_name: String,
    #[serde(default)]
    location: Option<GeoPoint>,
}

#[derive(Debug, Deserialize)]
struct WorkdayShift {
    id: String,
    opened_at: String,
    closed_at: String,
    timezone: String,
    start_location: Option<GeoPoint>,
    end_location: Option<GeoPoint>,
    #[serde(default)]
    breaks: Vec<WorkdayBreak>,
}

#[derive(Debug, Deserialize)]
struct WorkdayBreak {
    kind: String,
    started_at: String,
    ended_at: String,
}

#[derive(Debug, Deserialize)]
struct WorkdayCash {
    opening_amount: i64,
    closing_expected: i64,
    closing_counted: i64,
    notes: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WorkdayCustomer {
    key: String,
    registered_at: String,
    name: String,
    document_type: Option<String>,
    document_number: Option<String>,
    phone: Option<String>,
    email: Option<String>,
    address: Option<String>,
    #[serde(default)]
    city: Option<String>,
    location: Option<GeoPoint>,
    created_by_worker_id: String,
}

#[derive(Debug, Deserialize)]
struct WorkdayVisit {
    id: String,
    sequence: i64,
    planned_stop: Option<i64>,
    customer_key: Option<String>,
    customer_name: Option<String>,
    arrived_at: String,
    departed_at: Option<String>,
    checkin_method: String,
    location: Option<GeoPoint>,
    outcome: String,
    no_sale_reason: Option<String>,
    notes: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GeoPoint {
    latitude: f64,
    longitude: f64,
    #[serde(default)]
    accuracy_meters: Option<f64>,
    #[serde(default)]
    captured_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WorkdaySummary {
    visits_count: i64,
    sales_count: i64,
    sales_total: i64,
}

#[derive(Debug, sqlx::FromRow)]
struct VariantRecord {
    id: i32,
    cost: i64,
    stock: i32,
    allow_negative: bool,
}

/// Por qué no se importó una jornada. `Display` es el mensaje para el
/// usuario, sin detalle técnico; `detail()` es lo que va al log.
#[derive(Debug)]
pub enum WorkdayImportError {
    /// El archivo no tiene la forma esperada (campo faltante, fecha mal escrita...).
    InvalidFile(String),
    /// La versión del archivo es de una app del celular más nueva o desconocida.
    UnsupportedVersion(i64),
    /// Rechazada por la firma o la política de celulares; el mensaje ya es para el usuario.
    Rejected(String),
    /// El mismo export_id llegó antes con otro contenido.
    ExportIdReused {
        export_id: String,
    },
    /// Falló al guardar una parte concreta de la jornada.
    Store {
        what: String,
        source: sqlx::Error,
    },
    Database(sqlx::Error),
    Internal(String),
}

impl WorkdayImportError {
    /// Código corto que el usuario puede dictar a soporte para buscar en el log.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidFile(_) => "JOR-ARCHIVO",
            Self::UnsupportedVersion(_) => "JOR-VERSION",
            Self::Rejected(_) => "JOR-FIRMA",
            Self::ExportIdReused { .. } => "JOR-DUPLICADA",
            Self::Store { .. } | Self::Database(_) => "JOR-BD",
            Self::Internal(_) => "JOR-INTERNO",
        }
    }

    pub fn detail(&self) -> String {
        match self {
            Self::InvalidFile(detail) | Self::Rejected(detail) | Self::Internal(detail) => {
                detail.clone()
            }
            Self::UnsupportedVersion(version) => format!("schema_version no soportada: {version}"),
            Self::ExportIdReused { export_id } => {
                format!("export_id {export_id} ya fue usado con un contenido diferente")
            }
            Self::Store { what, source } => format!("No se pudo guardar {what}: {source}"),
            Self::Database(error) => error.to_string(),
        }
    }

    fn from_app(error: crate::errors::AppError) -> Self {
        match error {
            crate::errors::AppError::Database(error) => Self::Database(error),
            other => Self::Internal(other.to_string()),
        }
    }
}

impl std::fmt::Display for WorkdayImportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::InvalidFile(_) => {
                "El archivo no es una jornada válida o está incompleto. Vuelve a exportarla desde el celular."
            }
            Self::UnsupportedVersion(_) => {
                "La jornada viene de una versión de la app del celular que este programa no reconoce. Actualiza CashFlow en este PC."
            }
            Self::Rejected(message) => return write!(f, "{message}"),
            Self::ExportIdReused { .. } => {
                "Esta jornada ya se importó antes con un contenido distinto. No se importó nada para no mezclar ventas; revisa con el trabajador cuál es el archivo correcto."
            }
            Self::Store { .. } | Self::Database(_) | Self::Internal(_) => {
                "No se pudo guardar la jornada y no se importó nada. Inténtalo de nuevo; si se repite, contacta a soporte."
            }
        };
        write!(f, "{message} (código {})", self.code())
    }
}

impl std::error::Error for WorkdayImportError {}

impl From<String> for WorkdayImportError {
    fn from(detail: String) -> Self {
        Self::InvalidFile(detail)
    }
}

impl From<sqlx::Error> for WorkdayImportError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

enum ImportSaleError {
    Rejected(String),
    Database(sqlx::Error),
}

fn validate_workday_envelope(workday: &WorkdayEnvelope) -> Result<(), String> {
    if workday.schema_version != 1 {
        return Err(format!(
            "schema_version no soportada: {}",
            workday.schema_version
        ));
    }
    validate_non_empty(&workday.export_id, "export_id")?;
    validate_iso(&workday.exported_at, "exported_at")?;
    validate_non_empty(&workday.source.application, "source.application")?;
    validate_non_empty(&workday.source.device_id, "source.device_id")?;
    validate_non_empty(&workday.worker.id, "worker.id")?;
    validate_non_empty(&workday.worker.name, "worker.name")?;
    validate_optional_text(workday.worker.phone.as_deref(), "worker.phone")?;

    validate_non_empty(&workday.shift.id, "shift.id")?;
    validate_non_empty(&workday.shift.timezone, "shift.timezone")?;
    let opened = parse_iso(&workday.shift.opened_at, "shift.opened_at")?;
    let closed = parse_iso(&workday.shift.closed_at, "shift.closed_at")?;
    if closed <= opened {
        return Err("shift.closed_at debe ser posterior a shift.opened_at".to_string());
    }
    validate_geo(
        workday.shift.start_location.as_ref(),
        "shift.start_location",
    )?;
    validate_geo(workday.shift.end_location.as_ref(), "shift.end_location")?;
    for (index, item) in workday.shift.breaks.iter().enumerate() {
        let path = format!("shift.breaks[{index}]");
        if !matches!(item.kind.as_str(), "lunch" | "rest" | "other") {
            return Err(format!("{path}.kind no es válido"));
        }
        let started = parse_iso(&item.started_at, &format!("{path}.started_at"))?;
        let ended = parse_iso(&item.ended_at, &format!("{path}.ended_at"))?;
        if ended <= started {
            return Err(format!("{path}.ended_at debe ser posterior a started_at"));
        }
    }

    let mut customer_keys = HashSet::new();
    for (index, customer) in workday.customers_registered.iter().enumerate() {
        let path = format!("customers_registered[{index}]");
        validate_non_empty(&customer.key, &format!("{path}.key"))?;
        if !customer_keys.insert(customer.key.as_str()) {
            return Err(format!("Cliente repetido: {}", customer.key));
        }
        validate_non_empty(&customer.name, &format!("{path}.name"))?;
        validate_non_empty(
            &customer.created_by_worker_id,
            &format!("{path}.created_by_worker_id"),
        )?;
        parse_iso(&customer.registered_at, &format!("{path}.registered_at"))?;
        for (field, value) in [
            ("document_type", customer.document_type.as_deref()),
            ("document_number", customer.document_number.as_deref()),
            ("phone", customer.phone.as_deref()),
            ("email", customer.email.as_deref()),
            ("address", customer.address.as_deref()),
            ("city", customer.city.as_deref()),
        ] {
            validate_optional_text(value, &format!("{path}.{field}"))?;
        }
        if customer.document_type.is_some() != customer.document_number.is_some() {
            return Err(format!(
                "{path}: document_type y document_number deben venir juntos"
            ));
        }
        validate_geo(customer.location.as_ref(), &format!("{path}.location"))?;
    }

    let mut stop_numbers = HashSet::new();
    if let Some(route) = &workday.route {
        validate_non_empty(&route.id, "route.id")?;
        validate_non_empty(&route.name, "route.name")?;
        for (index, stop) in route.stops.iter().enumerate() {
            let path = format!("route.stops[{index}]");
            if stop.sequence < 1 {
                return Err(format!("{path}.sequence debe ser positivo"));
            }
            validate_non_empty(&stop.customer_key, &format!("{path}.customer_key"))?;
            validate_non_empty(&stop.customer_name, &format!("{path}.customer_name"))?;
            validate_geo(stop.location.as_ref(), &format!("{path}.location"))?;
            stop_numbers.insert(stop.sequence);
        }
    }

    let mut visit_ids = HashSet::new();
    for (index, visit) in workday.visits.iter().enumerate() {
        let path = format!("visits[{index}]");
        validate_non_empty(&visit.id, &format!("{path}.id"))?;
        if !visit_ids.insert(visit.id.as_str()) {
            return Err(format!("Visita repetida: {}", visit.id));
        }
        if visit.sequence < 1 {
            return Err(format!("{path}.sequence debe ser positivo"));
        }
        if visit.planned_stop.is_some_and(|stop| stop < 1) {
            return Err(format!("{path}.planned_stop debe ser positivo o null"));
        }
        if let Some(stop) = visit.planned_stop {
            if !stop_numbers.contains(&stop) {
                return Err(format!(
                    "Visita {}: la parada {stop} no existe en la ruta",
                    visit.id
                ));
            }
        }
        let arrived = parse_iso(&visit.arrived_at, &format!("{path}.arrived_at"))?;
        if let Some(departed_at) = &visit.departed_at {
            let departed = parse_iso(departed_at, &format!("{path}.departed_at"))?;
            if departed < arrived {
                return Err(format!(
                    "Visita {}: la salida es anterior a la llegada",
                    visit.id
                ));
            }
        }
        if !matches!(visit.checkin_method.as_str(), "gps" | "manual") {
            return Err(format!("{path}.checkin_method no es válido"));
        }
        if !matches!(
            visit.outcome.as_str(),
            "invoiced" | "closed" | "no_sale" | "not_found" | "rescheduled"
        ) {
            return Err(format!("{path}.outcome no es válido"));
        }
        if visit.no_sale_reason.as_deref().is_some_and(|reason| {
            !matches!(
                reason,
                "closed" | "has_stock" | "price" | "owner_absent" | "other"
            )
        }) {
            return Err(format!("{path}.no_sale_reason no es válido"));
        }
        validate_optional_text(
            visit.customer_key.as_deref(),
            &format!("{path}.customer_key"),
        )?;
        validate_optional_text(
            visit.customer_name.as_deref(),
            &format!("{path}.customer_name"),
        )?;
        validate_optional_text(visit.notes.as_deref(), &format!("{path}.notes"))?;
        validate_geo(visit.location.as_ref(), &format!("{path}.location"))?;
        if let Some(customer_key) = visit.customer_key.as_deref() {
            if !known_customer_key(customer_key, &customer_keys) {
                return Err(format!(
                    "Visita {}: cliente desconocido {customer_key}",
                    visit.id
                ));
            }
        }
    }

    for (index, raw_sale) in workday.sales.iter().enumerate() {
        let Some(sale) = raw_sale.as_object() else {
            continue;
        };
        let visit_id = sale.get("visit_id").and_then(Value::as_str);
        if let Some(visit_id) = visit_id {
            if !visit_ids.contains(visit_id) {
                return Err(format!(
                    "Venta {}: la visita {visit_id} no existe",
                    index + 1
                ));
            }
        }
        if let Some(customer_key) = sale.get("customer_key").and_then(Value::as_str) {
            if !known_customer_key(customer_key, &customer_keys) {
                return Err(format!(
                    "Venta {}: cliente desconocido {customer_key}",
                    index + 1
                ));
            }
        }
    }

    if let Some(cash) = &workday.cash {
        if cash.opening_amount < 0 || cash.closing_expected < 0 || cash.closing_counted < 0 {
            return Err("Los importes de cash deben ser enteros no negativos".to_string());
        }
        validate_optional_text(cash.notes.as_deref(), "cash.notes")?;
    }
    if let Some(summary) = &workday.summary {
        if summary.visits_count < 0 || summary.sales_count < 0 || summary.sales_total < 0 {
            return Err("summary solo admite enteros no negativos".to_string());
        }
    }
    Ok(())
}

fn known_customer_key(key: &str, registered: &HashSet<&str>) -> bool {
    registered.contains(key)
        || key.split_once(':').is_some_and(|(kind, number)| {
            (2..=5).contains(&kind.len())
                && kind.bytes().all(|byte| byte.is_ascii_uppercase())
                && !number.is_empty()
                && !number.chars().any(char::is_whitespace)
        })
}

fn validate_non_empty(value: &str, path: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        Err(format!("{path} falta o no es válido"))
    } else {
        Ok(())
    }
}

fn validate_optional_text(value: Option<&str>, path: &str) -> Result<(), String> {
    if value.is_some_and(|text| text.trim().is_empty()) {
        Err(format!("{path} debe ser texto no vacío o null"))
    } else {
        Ok(())
    }
}

fn parse_iso(value: &str, path: &str) -> Result<DateTime<Utc>, String> {
    DateTime::parse_from_rfc3339(value)
        .map(|date| date.with_timezone(&Utc))
        .map_err(|_| format!("{path} no es una fecha ISO con zona horaria"))
}

fn validate_iso(value: &str, path: &str) -> Result<(), String> {
    parse_iso(value, path).map(|_| ())
}

fn validate_geo(point: Option<&GeoPoint>, path: &str) -> Result<(), String> {
    let Some(point) = point else {
        return Ok(());
    };
    if !point.latitude.is_finite()
        || !(-90.0..=90.0).contains(&point.latitude)
        || !point.longitude.is_finite()
        || !(-180.0..=180.0).contains(&point.longitude)
    {
        return Err(format!("{path} no es una coordenada válida"));
    }
    if point
        .accuracy_meters
        .is_some_and(|accuracy| !accuracy.is_finite() || accuracy < 0.0)
    {
        return Err(format!("{path}.accuracy_meters no es válido"));
    }
    if let Some(captured_at) = &point.captured_at {
        validate_iso(captured_at, &format!("{path}.captured_at"))?;
    }
    Ok(())
}

impl From<sqlx::Error> for ImportSaleError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

#[derive(Debug, Serialize)]
pub struct InventorySnapshot {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub schema_version: u8,
    /// El celular lo devuelve como `catalog_snapshot_id` en cada jornada,
    /// para revisar los precios contra exactamente esta lista.
    pub snapshot_id: uuid::Uuid,
    pub generated_on: String,
    /// Jornadas ya incluidas en estas existencias; el celular no las descuenta otra vez.
    pub applied_shift_ids: Vec<String>,
    pub products: Vec<SnapshotProduct>,
    pub skipped_without_barcode: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SnapshotProduct {
    pub barcode: String,
    pub name: String,
    pub stock: i32,
    pub price: i64,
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
    let applied_shift_ids: Vec<String> = sqlx::query_scalar(
        "SELECT shift_id FROM workday_sales_imports
         WHERE jsonb_array_length(COALESCE(result->'rejected', '[]'::JSONB)) = 0
         ORDER BY id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let products: Vec<SnapshotProduct> = sqlx::query_as(
        "SELECT btrim(v.barcode) AS barcode,
                concat_ws(' · ', p.name, NULLIF(
                    (SELECT string_agg(value, ' ' ORDER BY key) FROM jsonb_each_text(v.attributes)),
                    '')) AS name,
                v.stock, v.price
         FROM product_variants v
         JOIN products p ON p.id = v.product_id
         WHERE v.is_active AND p.is_active AND NULLIF(btrim(v.barcode), '') IS NOT NULL
         ORDER BY name",
    )
    .fetch_all(&mut *tx)
    .await?;
    let skipped_without_barcode: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM product_variants v
         JOIN products p ON p.id = v.product_id
         WHERE v.is_active AND p.is_active AND NULLIF(btrim(v.barcode), '') IS NULL",
    )
    .fetch_one(&mut *tx)
    .await?;
    let snapshot_id = record_snapshot_prices(&mut tx, &products).await?;
    tx.commit().await?;
    Ok(InventorySnapshot {
        kind: "inventory_snapshot",
        schema_version: 1,
        snapshot_id,
        generated_on,
        applied_shift_ids,
        products,
        skipped_without_barcode,
    })
}

pub async fn import_workday_sales(
    pool: &PgPool,
    file: Value,
) -> Result<WorkdaySalesImportReport, WorkdayImportError> {
    let result = import_workday_sales_inner(pool, file).await;
    match &result {
        Ok(report) => tracing::info!(
            export_id = %report.export_id,
            device_id = %report.device_id,
            imported = report.imported.len(),
            rejected = report.rejected.len(),
            replayed = report.replayed,
            "Jornada importada"
        ),
        Err(error) => tracing::warn!(
            code = error.code(),
            detail = %error.detail(),
            "Importación de jornada rechazada"
        ),
    }
    result
}

async fn import_workday_sales_inner(
    pool: &PgPool,
    file: Value,
) -> Result<WorkdaySalesImportReport, WorkdayImportError> {
    let opened = super::workday_signature::open(file).map_err(WorkdayImportError::Rejected)?;
    let decision = {
        let mut conn = pool.acquire().await?;
        super::workday_devices::evaluate(&mut conn, opened)
            .await
            .map_err(WorkdayImportError::from_app)?
    };
    if !decision.inspection.accepted {
        return Err(WorkdayImportError::Rejected(decision.inspection.message));
    }
    let signed = decision.inspection.signed;
    let device_fingerprint = decision.inspection.fingerprint.clone();
    let payload = decision.payload;
    let schema_version = payload
        .get("schema_version")
        .and_then(Value::as_i64)
        .ok_or_else(|| "schema_version falta o no es un entero".to_string())?;
    if schema_version != 1 {
        return Err(WorkdayImportError::UnsupportedVersion(schema_version));
    }
    let envelope: WorkdayEnvelope = serde_json::from_value(payload.clone())
        .map_err(|error| format!("El JSON no cumple el esquema WorkdayExport v1: {error}"))?;
    validate_workday_envelope(&envelope)?;

    let export_id = required_string(&payload, "export_id", "raíz")?;
    let source = payload
        .get("source")
        .and_then(Value::as_object)
        .ok_or_else(|| "source falta o no es un objeto".to_string())?;
    let device_id = source
        .get("device_id")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "source.device_id falta o no es válido".to_string())?
        .to_string();
    let source_application = source
        .get("application")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "source.application falta o no es válido".to_string())?
        .to_string();
    let worker = payload
        .get("worker")
        .and_then(Value::as_object)
        .ok_or_else(|| "worker falta o no es un objeto".to_string())?;
    let worker_id = worker
        .get("id")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "worker.id falta o no es válido".to_string())?
        .to_string();
    let worker_name = worker
        .get("name")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "worker.name falta o no es válido".to_string())?
        .to_string();
    if worker_name.chars().count() > 100 {
        return Err("worker.name supera los 100 caracteres permitidos"
            .to_string()
            .into());
    }
    let customers = payload
        .get("customers_registered")
        .and_then(Value::as_array)
        .ok_or_else(|| "customers_registered falta o no es una lista".to_string())?;
    let sales = payload
        .get("sales")
        .and_then(Value::as_array)
        .ok_or_else(|| "sales falta o no es una lista".to_string())?;

    let canonical_payload = serde_json::to_vec(&payload)
        .map_err(|error| WorkdayImportError::InvalidFile(format!("JSON inválido: {error}")))?;
    let payload_sha256 = hex::encode(Sha256::digest(canonical_payload));
    let mut tx = pool.begin().await?;
    let lock_key = format!("workday-export:{device_id}:{export_id}");
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(&lock_key)
        .execute(&mut *tx)
        .await?;

    let existing: Option<(String, Value)> = sqlx::query_as(
        "SELECT payload_sha256, result FROM workday_sales_imports
         WHERE device_id = $1 AND export_id = $2",
    )
    .bind(&device_id)
    .bind(&export_id)
    .fetch_optional(&mut *tx)
    .await?;
    let mut previously_imported = Vec::new();
    if let Some((existing_hash, result)) = existing {
        if existing_hash != payload_sha256 {
            return Err(WorkdayImportError::ExportIdReused { export_id });
        }
        let mut report: WorkdaySalesImportReport =
            serde_json::from_value(result).map_err(|error| {
                WorkdayImportError::Internal(format!("Reporte guardado ilegible: {error}"))
            })?;
        if report.rejected.is_empty() {
            report.replayed = true;
            tx.rollback().await?;
            return Ok(report);
        }
        // Quedaron ventas por fuera (por ejemplo, sin stock): se reintentan solo esas.
        previously_imported = report.imported;
    } else {
        sqlx::query(
            "INSERT INTO workday_sales_imports
                 (device_id, export_id, shift_id, worker_id, source_application, payload_sha256,
                  signature_status, device_fingerprint)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(&device_id)
        .bind(&export_id)
        .bind(&envelope.shift.id)
        .bind(&worker_id)
        .bind(&source_application)
        .bind(&payload_sha256)
        .bind(if signed { "signed" } else { "unsigned" })
        .bind(&device_fingerprint)
        .execute(&mut *tx)
        .await?;
    }

    // Serializa el registro de tiendas de un mismo celular.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("workday-device:{device_id}"))
        .execute(&mut *tx)
        .await?;
    for customer in &envelope.customers_registered {
        register_customer(&mut tx, &device_id, &worker_name, customer)
            .await
            .map_err(|error| WorkdayImportError::Store {
                what: format!("tienda {}", customer.name),
                source: error,
            })?;
    }
    for visit in &envelope.visits {
        insert_visit(&mut tx, &device_id, &export_id, &worker_id, visit)
            .await
            .map_err(|error| WorkdayImportError::Store {
                what: format!("visita {}", visit.id),
                source: error,
            })?;
    }

    let (tax_rate_bps, currency_decimals): (i32, i16) =
        sqlx::query_as("SELECT tax_rate_bps, currency_decimals FROM app_settings WHERE id = 1")
            .fetch_one(&mut *tx)
            .await?;
    let (price_reference, price_reference_kind) = load_price_reference(&mut tx, &payload).await?;
    let mut report = WorkdaySalesImportReport {
        export_id: export_id.clone(),
        device_id: device_id.clone(),
        imported: previously_imported.clone(),
        rejected: Vec::new(),
        replayed: false,
        signed,
        device_fingerprint: device_fingerprint.clone(),
        price_reference: Some(price_reference_kind.to_string()),
        price_warnings: Vec::new(),
    };
    let mut seen_sale_ids = HashSet::new();

    for raw_sale in sales {
        let source_sale_id = raw_sale
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("[sin id]")
            .to_string();
        let sale = match serde_json::from_value::<WorkdaySale>(raw_sale.clone()) {
            Ok(sale) => sale,
            Err(error) => {
                tracing::warn!(sale_id = %source_sale_id, error = %error, "Venta de jornada con formato inválido");
                report.rejected.push(RejectedSale {
                    source_sale_id,
                    reason: "La venta está incompleta o dañada en el archivo".to_string(),
                });
                continue;
            }
        };
        // Las anuladas en el celular no son ventas: se omiten sin marcarlas como error.
        if sale.status != "completed"
            || previously_imported
                .iter()
                .any(|imported| imported.source_sale_id == sale.id)
        {
            continue;
        }
        if sale.id.trim().is_empty() || sale.invoice.trim().is_empty() {
            report.rejected.push(RejectedSale {
                source_sale_id: sale.id,
                reason: "id e invoice son obligatorios".to_string(),
            });
            continue;
        }
        if !seen_sale_ids.insert(sale.id.clone()) {
            report.rejected.push(RejectedSale {
                source_sale_id: sale.id,
                reason: "El id de venta está repetido dentro del archivo".to_string(),
            });
            continue;
        }

        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("workday-sale:{}:{}", device_id, sale.id))
            .execute(&mut *tx)
            .await?;

        sqlx::query("SAVEPOINT workday_sale")
            .execute(&mut *tx)
            .await?;
        match import_one_sale(
            &mut tx,
            &device_id,
            &export_id,
            &worker_name,
            customers,
            &sale,
            tax_rate_bps,
            currency_decimals as u8,
            &price_reference,
        )
        .await
        {
            Ok((imported, warnings)) => {
                sqlx::query("RELEASE SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                report.imported.push(imported);
                report.price_warnings.extend(warnings);
            }
            Err(ImportSaleError::Rejected(reason)) => {
                sqlx::query("ROLLBACK TO SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("RELEASE SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                report.rejected.push(RejectedSale {
                    source_sale_id: sale.id,
                    reason,
                });
            }
            Err(ImportSaleError::Database(error)) => {
                return Err(WorkdayImportError::Store {
                    what: format!("venta {}", sale.id),
                    source: error,
                })
            }
        }
    }

    let serialized_report = serde_json::to_value(&report).map_err(|error| {
        WorkdayImportError::Internal(format!("Reporte no serializable: {error}"))
    })?;
    sqlx::query(
        "UPDATE workday_sales_imports SET result = $1
         WHERE device_id = $2 AND export_id = $3",
    )
    .bind(serialized_report)
    .bind(&device_id)
    .bind(&export_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(report)
}

#[allow(clippy::too_many_arguments)]
async fn import_one_sale(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    worker_name: &str,
    customers: &[Value],
    sale: &WorkdaySale,
    tax_rate_bps: i32,
    currency_decimals: u8,
    price_reference: &PriceReference,
) -> Result<(ImportedSale, Vec<PriceWarning>), ImportSaleError> {
    let mut price_warnings = Vec::new();
    let created_at = DateTime::parse_from_rfc3339(&sale.created_at)
        .map_err(|_| {
            ImportSaleError::Rejected("created_at no es una fecha ISO válida".to_string())
        })?
        .with_timezone(&Utc);
    if sale.items.is_empty() {
        return Err(ImportSaleError::Rejected(
            "La venta debe tener al menos un producto".to_string(),
        ));
    }
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM imported_workday_sales
         WHERE device_id = $1 AND source_sale_id = $2)",
    )
    .bind(device_id)
    .bind(&sale.id)
    .fetch_one(&mut **tx)
    .await?;
    if exists {
        return Err(ImportSaleError::Rejected(
            "Esta venta ya fue importada desde el dispositivo".to_string(),
        ));
    }
    let customer_id =
        resolve_customer_id(tx, device_id, customers, sale.customer_key.as_deref()).await?;

    let mut resolved = Vec::with_capacity(sale.items.len());
    let mut gross_total = 0_i64;
    let mut line_discounts = 0_i64;
    for item in &sale.items {
        if item.barcode.trim().is_empty() || item.quantity <= 0 {
            return Err(ImportSaleError::Rejected(
                "Cada producto debe tener barcode y cantidad positiva".to_string(),
            ));
        }
        if item.unit_price < 0 || item.discount < 0 || item.tax < 0 || item.subtotal < 0 {
            return Err(ImportSaleError::Rejected(
                "Los importes de producto no pueden ser negativos".to_string(),
            ));
        }
        let variant_id = resolve_variant(tx, &item.barcode).await?;
        let expected_price = price_reference.expected(&item.barcode, variant_id);
        if expected_price != Some(item.unit_price) {
            price_warnings.push(PriceWarning {
                source_sale_id: sale.id.clone(),
                source_invoice: sale.invoice.clone(),
                barcode: item.barcode.clone(),
                quantity: item.quantity,
                expected_price,
                received_price: item.unit_price,
            });
        }
        let imported_gross = item
            .unit_price
            .checked_mul(item.quantity as i64)
            .ok_or_else(|| {
                ImportSaleError::Rejected("Importe de producto fuera de rango".into())
            })?;
        if item.discount > imported_gross {
            return Err(ImportSaleError::Rejected(format!(
                "El descuento de {} supera el importe de la línea",
                item.barcode
            )));
        }
        let expected_subtotal = imported_gross - item.discount;
        if item.subtotal != expected_subtotal {
            return Err(ImportSaleError::Rejected(format!(
                "El subtotal de {} no coincide con cantidad × precio − descuento",
                item.barcode
            )));
        }
        gross_total = gross_total
            .checked_add(imported_gross)
            .ok_or_else(|| ImportSaleError::Rejected("Subtotal de venta fuera de rango".into()))?;
        line_discounts = line_discounts
            .checked_add(item.discount)
            .ok_or_else(|| ImportSaleError::Rejected("Descuento de venta fuera de rango".into()))?;
        resolved.push((item, variant_id));
    }

    let mut variant_ids: Vec<i32> = resolved.iter().map(|(_, variant_id)| *variant_id).collect();
    variant_ids.sort_unstable();
    variant_ids.dedup();
    let locked_variants: Vec<VariantRecord> = sqlx::query_as(
        "SELECT id, cost, stock, allow_negative
         FROM product_variants WHERE id = ANY($1) ORDER BY id FOR UPDATE",
    )
    .bind(&variant_ids)
    .fetch_all(&mut **tx)
    .await?;
    let variants: HashMap<i32, VariantRecord> = locked_variants
        .into_iter()
        .map(|variant| (variant.id, variant))
        .collect();

    let global_discount = sale
        .discount
        .checked_sub(line_discounts)
        .filter(|discount| *discount >= 0)
        .ok_or_else(|| {
            ImportSaleError::Rejected(
                "El descuento total es menor que la suma de descuentos por producto".to_string(),
            )
        })?;
    let subtotal_after_line_discounts = gross_total
        .checked_sub(line_discounts)
        .ok_or_else(|| ImportSaleError::Rejected("Descuento de venta fuera de rango".into()))?;
    if sale.subtotal != gross_total || sale.discount > subtotal_after_line_discounts {
        return Err(ImportSaleError::Rejected(
            "El subtotal o el descuento total no coinciden con los productos".to_string(),
        ));
    }
    let expected_total = sale
        .subtotal
        .checked_sub(sale.discount)
        .ok_or_else(|| ImportSaleError::Rejected("Total de venta fuera de rango".into()))?;
    if sale.total != expected_total || sale.total <= 0 {
        return Err(ImportSaleError::Rejected(
            "El total no coincide con subtotal − descuento".to_string(),
        ));
    }
    let expected_tax = tax_included_in(expected_total, tax_rate_bps, currency_decimals);
    let device_sent_tax = sale.tax != 0 || sale.items.iter().any(|item| item.tax != 0);
    if device_sent_tax && sale.tax != expected_tax {
        return Err(ImportSaleError::Rejected(format!(
            "El impuesto no coincide con el IVA incluido configurado (esperado {expected_tax})"
        )));
    }

    let discounts_after_global = allocate_proportionally(
        global_discount,
        &resolved
            .iter()
            .map(|(item, _)| item.subtotal)
            .collect::<Vec<_>>(),
    );
    let discounted_line_totals: Vec<i64> = resolved
        .iter()
        .zip(discounts_after_global)
        .map(|((item, _), discount)| item.subtotal - discount)
        .collect();
    let currency_step = 10_i64.pow(2_u32 - currency_decimals.min(2) as u32);
    let allocated_taxes =
        allocate_proportionally(expected_tax / currency_step, &discounted_line_totals)
            .into_iter()
            .map(|tax_units| tax_units * currency_step)
            .collect::<Vec<_>>();

    let mut payments_total = 0_i64;
    for payment in &sale.payments {
        if payment.amount <= 0 {
            return Err(ImportSaleError::Rejected(
                "Cada pago debe tener un monto positivo".to_string(),
            ));
        }
        payments_total = payments_total
            .checked_add(payment.amount)
            .ok_or_else(|| ImportSaleError::Rejected("Pagos fuera de rango".into()))?;
    }
    if sale.payments.is_empty() || payments_total != expected_total {
        return Err(ImportSaleError::Rejected(
            "Los pagos no suman el total de la venta".to_string(),
        ));
    }

    let mut quantities: HashMap<i32, i32> = HashMap::new();
    for (item, variant_id) in &resolved {
        let quantity = quantities.entry(*variant_id).or_default();
        *quantity = quantity.checked_add(item.quantity).ok_or_else(|| {
            ImportSaleError::Rejected("Cantidad de producto fuera de rango".into())
        })?;
    }
    for (variant_id, quantity) in quantities {
        let variant = variants.get(&variant_id).ok_or_else(|| {
            ImportSaleError::Rejected("Producto no disponible en el catálogo".into())
        })?;
        if !variant.allow_negative && variant.stock < quantity {
            return Err(ImportSaleError::Rejected(format!(
                "Stock insuficiente para la variante {variant_id}: disponible {}, solicitado {quantity}",
                variant.stock
            )));
        }
    }

    let sale_id: i32 = sqlx::query_scalar(
        "INSERT INTO sales
             (customer_id, subtotal, tax, discount, total, status, notes,
              created_by, created_at, gross_semantics)
         VALUES ($1, $2, $3, $4, $5, 'completed', $6, $7, $8, TRUE)
         RETURNING id",
    )
    .bind(customer_id)
    .bind(sale.subtotal)
    .bind(expected_tax)
    .bind(sale.discount)
    .bind(sale.total)
    .bind(&sale.observations)
    .bind(worker_name)
    .bind(created_at)
    .fetch_one(&mut **tx)
    .await?;

    for ((item, variant_id), line_tax) in resolved.iter().zip(allocated_taxes) {
        if device_sent_tax && item.tax != line_tax {
            return Err(ImportSaleError::Rejected(format!(
                "El impuesto de {} no coincide con el IVA recalculado",
                item.barcode
            )));
        }
        let variant = variants.get(variant_id).ok_or_else(|| {
            ImportSaleError::Rejected("Producto no disponible en el catálogo".to_string())
        })?;
        sqlx::query(
            "INSERT INTO sale_items
                 (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(sale_id)
        .bind(variant.id)
        .bind(item.quantity)
        .bind(item.unit_price)
        .bind((variant.cost > 0).then_some(variant.cost))
        .bind(item.discount)
        .bind(line_tax)
        .bind(item.subtotal)
        .execute(&mut **tx)
        .await?;

        inventory_repository::apply_stock_out(
            tx,
            StockOutDto {
                variant_id: variant.id,
                quantity: item.quantity,
                unit_cost: (variant.cost > 0).then_some(variant.cost),
                reason: None,
                notes: Some(format!("Importación móvil · venta {}", sale.id)),
                created_by: Some(worker_name.to_string()),
                sale_id: Some(sale_id),
            },
            MovementType::Sale,
        )
        .await
        .map_err(|error| {
            if matches!(error, sqlx::Error::RowNotFound) {
                ImportSaleError::Rejected(format!(
                    "No se pudo descontar el stock de {}",
                    item.barcode
                ))
            } else {
                ImportSaleError::Database(error)
            }
        })?;
    }

    for payment in &sale.payments {
        sqlx::query("INSERT INTO sale_payments (sale_id, method, amount) VALUES ($1, $2, $3)")
            .bind(sale_id)
            .bind(payment.method)
            .bind(payment.amount)
            .execute(&mut **tx)
            .await?;
    }

    sqlx::query(
        "INSERT INTO imported_workday_sales
             (device_id, source_sale_id, source_export_id, sale_id, source_invoice)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(device_id)
    .bind(&sale.id)
    .bind(export_id)
    .bind(sale_id)
    .bind(&sale.invoice)
    .execute(&mut **tx)
    .await?;

    audit_repository::insert_event(
        tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "import".to_string(),
            outcome: AuditOutcome::Success,
            actor: Some(worker_name.to_string()),
            entity_type: Some("sale".to_string()),
            entity_id: Some(sale_id.to_string()),
            summary: format!("Venta móvil {} importada", sale.id),
            changes: None,
            metadata: Some(json!({
                "device_id": device_id,
                "export_id": export_id,
                "source_sale_id": sale.id,
                "source_invoice": sale.invoice,
                "imported_by": crate::modules::auth::session::current_actor(),
                "price_warnings": price_warnings,
            })),
            error_message: None,
        },
    )
    .await?;

    Ok((
        ImportedSale {
            source_sale_id: sale.id.clone(),
            source_invoice: sale.invoice.clone(),
            sale_id,
        },
        price_warnings,
    ))
}

async fn resolve_customer_id(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    customers: &[Value],
    customer_key: Option<&str>,
) -> Result<Option<i32>, ImportSaleError> {
    let Some(key) = customer_key else {
        return Ok(None);
    };
    if key.trim().is_empty() {
        return Err(ImportSaleError::Rejected(
            "customer_key no puede estar vacío".to_string(),
        ));
    }

    if let Some(id) = linked_customer_id(tx, device_id, key).await? {
        return Ok(Some(id));
    }

    let customer = customers.iter().find(|customer| {
        customer
            .get("key")
            .and_then(Value::as_str)
            .is_some_and(|customer_key| customer_key == key)
    });
    let document = customer.and_then(|customer| {
        Some((
            customer.get("document_type")?.as_str()?.trim(),
            customer.get("document_number")?.as_str()?.trim(),
        ))
    });
    if let Some((document_type, document_number)) =
        document.filter(|(kind, number)| !kind.is_empty() && !number.is_empty())
    {
        return customer_id_by_document(tx, document_type, document_number)
            .await
            .map(Some);
    }

    if let Some((document_type, document_number)) = key.split_once(':') {
        if matches!(document_type, "CC" | "CE" | "NIT" | "PAS" | "TI")
            && !document_number.trim().is_empty()
        {
            return customer_id_by_document(tx, document_type, document_number.trim())
                .await
                .map(Some);
        }
    }
    Err(ImportSaleError::Rejected(format!(
        "No se pudo vincular el cliente {key} con un documento registrado en el servidor"
    )))
}

async fn linked_customer_id(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    key: &str,
) -> Result<Option<i32>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT customer_id FROM workday_customers
         WHERE device_id = $1 AND customer_key = $2",
    )
    .bind(device_id)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await
}

/// Crea el cliente de una tienda nueva, o lo reutiliza si ya llegó antes.
async fn register_customer(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    worker_name: &str,
    customer: &WorkdayCustomer,
) -> Result<(), sqlx::Error> {
    if linked_customer_id(tx, device_id, &customer.key)
        .await?
        .is_some()
    {
        return Ok(());
    }
    let document_type = customer.document_type.as_deref().map(str::trim);
    let document_number = customer.document_number.as_deref().map(str::trim);
    let existing: Option<i32> = sqlx::query_scalar(
        "SELECT id FROM customers WHERE document_type = $1 AND document_number = $2",
    )
    .bind(document_type)
    .bind(document_number)
    .fetch_optional(&mut **tx)
    .await?;
    let customer_id = match existing {
        Some(id) => id,
        None => {
            let address = [customer.address.as_deref(), customer.city.as_deref()]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(", ");
            sqlx::query_scalar(
                "INSERT INTO customers
                     (name, document_type, document_number, phone, email, address, notes, created_by)
                 VALUES (btrim($1), $2, $3, $4, $5, NULLIF($6, ''), $7, $8)
                 RETURNING id",
            )
            .bind(customer.name.trim().chars().take(150).collect::<String>())
            .bind(document_type)
            .bind(document_number)
            .bind(customer.phone.as_deref())
            .bind(customer.email.as_deref())
            .bind(address)
            .bind("Tienda registrada desde el celular")
            .bind(worker_name)
            .fetch_one(&mut **tx)
            .await?
        }
    };
    sqlx::query(
        "INSERT INTO workday_customers
             (device_id, customer_key, customer_id, latitude, longitude)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(device_id)
    .bind(&customer.key)
    .bind(customer_id)
    .bind(customer.location.as_ref().map(|point| point.latitude))
    .bind(customer.location.as_ref().map(|point| point.longitude))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn insert_visit(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    worker_id: &str,
    visit: &WorkdayVisit,
) -> Result<(), sqlx::Error> {
    let customer_id = match visit.customer_key.as_deref() {
        Some(key) => linked_customer_id(tx, device_id, key).await?,
        None => None,
    };
    sqlx::query(
        "INSERT INTO workday_visits
             (device_id, visit_id, export_id, worker_id, customer_id, customer_name,
              arrived_at, departed_at, outcome, no_sale_reason, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7::TIMESTAMPTZ, $8::TIMESTAMPTZ, $9, $10, $11)
         ON CONFLICT (device_id, visit_id) DO NOTHING",
    )
    .bind(device_id)
    .bind(&visit.id)
    .bind(export_id)
    .bind(worker_id)
    .bind(customer_id)
    .bind(visit.customer_name.as_deref())
    .bind(&visit.arrived_at)
    .bind(visit.departed_at.as_deref())
    .bind(&visit.outcome)
    .bind(visit.no_sale_reason.as_deref())
    .bind(visit.notes.as_deref())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn customer_id_by_document(
    tx: &mut Transaction<'_, Postgres>,
    document_type: &str,
    document_number: &str,
) -> Result<i32, ImportSaleError> {
    sqlx::query_scalar("SELECT id FROM customers WHERE document_type = $1 AND document_number = $2")
        .bind(document_type)
        .bind(document_number)
        .fetch_optional(&mut **tx)
        .await
        .map_err(ImportSaleError::Database)?
        .ok_or_else(|| {
            ImportSaleError::Rejected(format!(
                "El cliente {document_type}:{document_number} no existe en el servidor"
            ))
        })
}

async fn resolve_variant(
    tx: &mut Transaction<'_, Postgres>,
    barcode: &str,
) -> Result<i32, ImportSaleError> {
    let matches: Vec<i32> = sqlx::query_scalar(
        "SELECT id
         FROM product_variants
         WHERE barcode = $1 OR sku = $1 OR id::TEXT = $1
         ORDER BY id",
    )
    .bind(barcode)
    .fetch_all(&mut **tx)
    .await?;
    match matches.as_slice() {
        [variant_id] => Ok(*variant_id),
        [] => Err(ImportSaleError::Rejected(format!(
            "Producto inexistente para el código {barcode}"
        ))),
        _ => Err(ImportSaleError::Rejected(format!(
            "El código {barcode} identifica más de una variante"
        ))),
    }
}

fn required_string(value: &Value, key: &str, path: &str) -> Result<String, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("{path}.{key} falta o no es válido"))
}

fn allocate_proportionally(amount: i64, weights: &[i64]) -> Vec<i64> {
    let total_weight: i128 = weights.iter().map(|weight| (*weight).max(0) as i128).sum();
    if amount <= 0 || total_weight == 0 {
        return vec![0; weights.len()];
    }
    let mut shares = Vec::with_capacity(weights.len());
    let mut remainders = Vec::with_capacity(weights.len());
    let mut allocated = 0_i64;
    for (index, weight) in weights.iter().enumerate() {
        let numerator = amount as i128 * (*weight).max(0) as i128;
        let share = (numerator / total_weight) as i64;
        allocated += share;
        shares.push(share);
        remainders.push((index, numerator % total_weight));
    }
    remainders.sort_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    for (index, _) in remainders.into_iter().take((amount - allocated) as usize) {
        shares[index] += 1;
    }
    shares
}

#[cfg(test)]
mod import_error_tests {
    use super::WorkdayImportError;

    #[test]
    fn user_messages_hide_technical_detail_and_carry_a_code() {
        let invalid = WorkdayImportError::from(
            "visits[3].arrived_at no es una fecha ISO con zona horaria".to_string(),
        );
        let shown = invalid.to_string();
        assert!(!shown.contains("visits[3]"), "{shown}");
        assert!(shown.contains("JOR-ARCHIVO"));
        assert!(invalid.detail().contains("visits[3].arrived_at"));

        let database = WorkdayImportError::Store {
            what: "visita v-1".to_string(),
            source: sqlx::Error::PoolTimedOut,
        };
        let shown = database.to_string();
        assert!(
            shown.contains("no se importó nada") && shown.contains("JOR-BD"),
            "{shown}"
        );
        assert!(!shown.to_lowercase().contains("pool"), "{shown}");
        assert!(database.detail().contains("visita v-1"));

        let version = WorkdayImportError::UnsupportedVersion(2);
        assert!(version.to_string().contains("JOR-VERSION"));
        assert!(version.detail().contains('2'));
    }

    #[test]
    fn signature_rejections_are_shown_as_written() {
        let rejected = WorkdayImportError::Rejected("Este celular fue revocado.".to_string());
        assert_eq!(rejected.to_string(), "Este celular fue revocado.");
        assert_eq!(rejected.code(), "JOR-FIRMA");
    }
}
