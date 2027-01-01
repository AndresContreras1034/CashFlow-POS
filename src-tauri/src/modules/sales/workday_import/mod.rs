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
        inventory::{dto::StockOutMilliDto, repository as inventory_repository},
    },
    types::money::tax_included_in,
};

mod applied;
mod cash;
mod dismissed;
mod edit_support;
mod error;
mod open_credit;
mod pending;
mod schema;
mod snapshot;

use crate::modules::seller_reports::import::{
    import_from_payload, ReportSource, ReturnReportsOutcome,
};
pub use open_credit::{open_credit_sale_ids, snapshot_field_with as open_credit_field_with, OPEN_CREDIT_ENABLED};
pub use applied::{applied_progress, snapshot_field_with, DeviceProgress, APPLIED_THROUGH_ENABLED};
pub use cash::{list_workday_cash, WorkdayCashRow};
pub(crate) use edit_support::{plan_edit, EditPlan, PlanError, PlannedLine};
pub use error::WorkdayImportError;
pub use pending::{dismiss_sale, list_pending_sales, retry_import, retry_import_with, PendingSale};
use schema::*;
use crate::modules::sales::repository::allocate_proportionally;
use crate::modules::presentations::calc as presentation_calc;
use crate::types::quantity::{format_qty, line_amount_checked, QtyError, QTY_SCALE};
pub use snapshot::{inventory_snapshot, InventorySnapshot, SnapshotProduct};

/// Inicio de los motivos de `skipped` que además sacan la venta del panel.
pub const ALREADY_RECEIVED: &str = "Ya recibida en otra jornada";
pub const DISMISSED: &str = "Descartada en el computador";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, sqlx::FromRow)]
pub struct NegativeStock {
    pub barcode: String,
    pub name: String,
    pub stock: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkdaySalesImportReport {
    pub export_id: String,
    pub device_id: String,
    pub imported: Vec<ImportedSale>,
    pub rejected: Vec<RejectedSale>,
    /// Ventas que no se importan sin ser un error (anuladas en el celular).
    #[serde(default)]
    pub skipped: Vec<SkippedSale>,
    #[serde(default)]
    pub replayed: bool,
    /// Ventas que entraron en ESTA pasada (un reintento repite en `imported` las de antes).
    #[serde(default)]
    pub new_sale_ids: Vec<i32>,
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
    /// Presentaciones vendidas cuyas unidades actuales difieren de las de ventas
    /// anteriores: el stock se descontó con las actuales y conviene revisarlo.
    #[serde(default)]
    pub units_warnings: Vec<UnitsWarning>,
    /// Productos de las ventas recién guardadas que quedaron en negativo.
    #[serde(default)]
    pub negative_stock: Vec<NegativeStock>,
    /// Informes de devolución del vendedor que venían en la jornada (opcional).
    #[serde(default)]
    pub return_reports: ReturnReportsOutcome,
    /// Fiados y abonos que traía la jornada (`creditSales` / `creditPayments`, opcionales).
    #[serde(default)]
    pub credit: crate::modules::fiados::import::CreditOutcome,
    /// Ediciones de ventas (`saleEdits` y bloques `edit`): qué se aplicó, quedó en revisión o se rechazó.
    /// Solo se escribe cuando la jornada trajo alguna: sin ellas el reporte queda igual que antes.
    #[serde(default, skip_serializing_if = "crate::modules::sales::sale_edits::SaleEditsOutcome::is_empty")]
    pub sale_edits: crate::modules::sales::sale_edits::SaleEditsOutcome,
    /// Resultados de entrega que traía la jornada (`deliveryResults`): guardados, repetidos y rechazados
    /// (estos últimos quedan en «Resultados por resolver»). Solo se escribe si la jornada trajo alguno.
    #[serde(default, skip_serializing_if = "crate::modules::agenda::results::ResultsOutcome::is_empty")]
    pub delivery_results: crate::modules::agenda::results::ResultsOutcome,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PriceWarning {
    pub source_sale_id: String,
    pub source_invoice: String,
    pub barcode: String,
    /// Nombre del producto o de la presentación (para que el aviso no muestre solo un código de barras).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub product_name: Option<String>,
    pub quantity: i32,
    /// Línea fraccionaria: la cantidad exacta en milésimas (`quantity` es su techo).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quantity_milli: Option<i64>,
    /// `None` si el producto no estaba en la lista de referencia.
    pub expected_price: Option<i64>,
    pub received_price: i64,
}

/// Una presentación se vendió con unas unidades distintas a las de ventas anteriores
/// (alguien cambió las unidades). No bloquea la importación, pero queda a la vista.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnitsWarning {
    pub source_sale_id: String,
    pub source_invoice: String,
    pub barcode: String,
    pub quantity: i32,
    /// Unidades por presentación con las que se descontó el stock ahora.
    pub current_units: i32,
    /// Otra cantidad de unidades con la que ya se vendió antes.
    pub previous_units: i32,
}

/// Precios contra los que se revisa cada línea vendida.
enum PriceReference {
    /// El inventario enviado al celular, por código de barras.
    Snapshot(HashMap<String, i64>),
    /// El catálogo actual: por variante y por presentación.
    Current {
        variants: HashMap<i32, i64>,
        presentations: HashMap<i32, i64>,
    },
}

impl PriceReference {
    fn expected(&self, barcode: &str, target: &Target) -> Option<i64> {
        match self {
            Self::Snapshot(prices) => prices.get(barcode.trim()).copied(),
            Self::Current {
                variants,
                presentations,
            } => match target.presentation_id {
                Some(id) => presentations.get(&id).copied(),
                None => variants.get(&target.variant_id).copied(),
            },
        }
    }
}

/// A qué producto apunta el código de una línea: una variante (`units == 1`)
/// o una presentación suya (caja, media caja...) con `units` unidades base.
#[derive(Debug, Clone, Copy)]
struct Target {
    variant_id: i32,
    units: i32,
    presentation_id: Option<i32>,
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
    let current_presentations: Vec<(i32, i64)> =
        sqlx::query_as("SELECT id, price FROM product_presentations")
            .fetch_all(&mut **tx)
            .await?;
    let kind = if snapshot_id.is_some() {
        "unknown_snapshot"
    } else {
        "current_catalog"
    };
    Ok((
        PriceReference::Current {
            variants: current.into_iter().collect(),
            presentations: current_presentations.into_iter().collect(),
        },
        kind,
    ))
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
    /// `true`: falta algo en el servidor (stock, producto, cliente); se
    /// arregla y se vuelve a cargar el mismo archivo. `false`: el dato del
    /// archivo es inválido y reimportarlo no cambia nada.
    #[serde(default = "retryable_by_default")]
    pub retryable: bool,
    /// Veces que se intentó la venta cuando falta su cliente `TDA:<id>` (H-18). Tras
    /// [`MAX_CUSTOMER_RETRIES`] deja de ser reintentable y queda en «Ventas por resolver» hasta que
    /// el administrador cree el cliente o la descarte. Los reportes anteriores no lo traen (0).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub attempts: u32,
}

/// Intentos máximos de una venta cuyo cliente `TDA:<id>` no existe en el PC (H-18).
pub const MAX_CUSTOMER_RETRIES: u32 = 5;

fn is_zero(value: &u32) -> bool {
    *value == 0
}

/// Los reportes guardados antes de existir el campo se reintentaban siempre.
fn retryable_by_default() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkippedSale {
    pub source_sale_id: String,
    pub reason: String,
}

#[derive(Debug, sqlx::FromRow)]
struct VariantRecord {
    id: i32,
    cost: i64,
}

enum ImportSaleError {
    /// Dato inválido en el archivo: rechazo definitivo.
    Rejected(String),
    /// Falta algo en el servidor: se puede reintentar.
    Retryable(String),
    /// El cliente `TDA:<id>` de la venta no existe en el PC (H-18): se reintenta con límite de intentos.
    CustomerMissing(String),
    /// Ya entró con otro id (el celular volvió a cerrar tras restaurar).
    AlreadyReceived(String),
    Database(sqlx::Error),
}

impl From<sqlx::Error> for ImportSaleError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

pub async fn import_workday_sales(
    pool: &PgPool,
    file: Value,
) -> Result<WorkdaySalesImportReport, WorkdayImportError> {
    import_workday_sales_with(
        pool,
        file,
        crate::modules::agenda::capabilities::fractional_sales_enabled(),
    )
    .await
}

/// Igual que `import_workday_sales`, con la capacidad `fractionalSales` dada. La app usa la
/// constante de `agenda/capabilities.rs` (hoy apagada); las pruebas la encienden aquí.
#[doc(hidden)]
pub async fn import_workday_sales_with(
    pool: &PgPool,
    file: Value,
    fractional_enabled: bool,
) -> Result<WorkdaySalesImportReport, WorkdayImportError> {
    let result = import_workday_sales_inner(pool, file, fractional_enabled).await;
    // H-07: las ventas del celular bajaron existencias en el PC; los demás celulares deben enterarse.
    if result.as_ref().is_ok_and(|report| !report.replayed && !report.new_sale_ids.is_empty()) {
        // Las entregas de lo recién importado quedan programadas solas; si falla, la venta igual quedó importada.
        if let Ok(report) = &result {
            // Solo lo nuevo: reprogramar lo anterior deshacía un «Quitar entrega».
            if let Err(error) = crate::modules::deliveries::service::schedule(pool, Some(&report.new_sale_ids)).await {
                tracing::warn!(%error, "entregas sin programar tras importar");
            }
        }
        crate::modules::drive_sync::publish::stock_changed(pool, "importación de jornada");
    }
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
    fractional_enabled: bool,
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
    let fingerprint = decision.inspection.fingerprint.clone();
    process_workday(pool, decision.payload, signed, fingerprint, None, fractional_enabled).await
}

/// Importa una jornada cuyo origen ya se aceptó. `stored_sha256` llega al
/// reintentar: la base no conserva el orden de claves del archivo.
async fn process_workday(
    pool: &PgPool,
    mut payload: Value,
    signed: bool,
    device_fingerprint: Option<String>,
    stored_sha256: Option<String>,
    fractional_enabled: bool,
) -> Result<WorkdaySalesImportReport, WorkdayImportError> {
    // D-01: PostgreSQL no guarda U+0000 en JSONB; un NUL dentro de cualquier texto libre tumbaba la jornada entera
    // al guardar el archivo recibido. La firma ya se verificó sobre el original: aquí se quita de los textos.
    crate::modules::free_text::strip_nul(&mut payload);
    let schema_version = payload
        .get("schema_version")
        .and_then(Value::as_i64)
        .ok_or_else(|| "schema_version falta o no es un entero".to_string())?;
    if schema_version != 1 {
        return Err(WorkdayImportError::UnsupportedVersion(schema_version));
    }
    // Antes de escribir nada: una jornada hecha con el inventario de OTRA base no entra (ni ventas, ni
    // fiados, ni visitas, ni devoluciones).
    check_base_identity(pool, &payload).await?;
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

    let canonical_payload = serde_json::to_vec(&without_base_id(&payload))
        .map_err(|error| WorkdayImportError::InvalidFile(format!("JSON inválido: {error}")))?;
    let payload_sha256 =
        stored_sha256.unwrap_or_else(|| hex::encode(Sha256::digest(canonical_payload)));
    let mut tx = pool.begin().await?;
    // Solo en esta transacción: las ventas de ruta pueden dejar stock negativo.
    sqlx::query("SELECT set_config('cashflow.route_import', 'on', TRUE)")
        .execute(&mut *tx)
        .await?;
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
    let mut previously_skipped = HashSet::new();
    let mut previous_attempts: HashMap<String, u32> = HashMap::new();
    if let Some((existing_hash, result)) = existing {
        if existing_hash != payload_sha256 {
            return Err(WorkdayImportError::ExportIdReused { export_id });
        }
        let mut report: WorkdaySalesImportReport =
            serde_json::from_value(result).map_err(|error| {
                WorkdayImportError::Internal(format!("Reporte guardado ilegible: {error}"))
            })?;
        if !report.rejected.iter().any(|rejected| rejected.retryable) {
            report.replayed = true;
            // Lo importado antes de la migración 046 no guardó el archivo y el
            // panel no lo mostraba: es el mismo contenido (mismo hash).
            sqlx::query(
                "UPDATE workday_sales_imports SET payload = $3
                 WHERE device_id = $1 AND export_id = $2 AND payload IS NULL",
            )
            .bind(&device_id)
            .bind(&export_id)
            .bind(&payload)
            .execute(&mut *tx)
            .await?;
            register_worker(&mut tx, &worker_id, &worker_name).await?;
            tx.commit().await?;
            return Ok(report);
        }
        // Quedaron ventas por fuera que se pueden arreglar (por ejemplo, sin
        // stock): se reintentan solo esas.
        previous_attempts = report
            .rejected
            .iter()
            .map(|rejected| (rejected.source_sale_id.clone(), rejected.attempts))
            .collect();
        previously_imported = report.imported;
        previously_skipped = report
            .skipped
            .into_iter()
            .map(|item| item.source_sale_id)
            .collect();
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

    // Serializa las importaciones de un mismo celular (tiendas y ventas) hasta
    // el final de la transacción. No se toma un candado por venta: se acumulan
    // y un archivo grande agota la tabla de candados de PostgreSQL.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("workday-device:{device_id}"))
        .execute(&mut *tx)
        .await?;
    register_worker(&mut tx, &worker_id, &worker_name).await?;
    let delivery_results =
        crate::modules::agenda::results::import_from_payload(&mut tx, &device_id, &export_id, &worker_id, &worker_name, &payload).await;
    for customer in &envelope.customers_registered {
        register_customer(&mut tx, &device_id, &worker_id, &worker_name, customer)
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

    // Informes de devolución del vendedor: aviso opcional, uno inválido no frena la jornada.
    let return_reports = import_from_payload(
        &mut tx,
        &ReportSource {
            device_id: &device_id,
            export_id: &export_id,
            worker_id: &worker_id,
            worker_name: &worker_name,
        },
        &payload,
    )
    .await?;

    let (tax_rate_bps, currency_decimals): (i32, i16) =
        sqlx::query_as("SELECT tax_rate_bps, currency_decimals FROM app_settings WHERE id = 1")
            .fetch_one(&mut *tx)
            .await?;
    let (price_reference, price_reference_kind) = load_price_reference(&mut tx, &payload).await?;
    let mut report = WorkdaySalesImportReport {
        export_id: export_id.clone(),
        device_id: device_id.clone(),
        imported: previously_imported.clone(),
        new_sale_ids: Vec::new(),
        rejected: Vec::new(),
        skipped: Vec::new(),
        replayed: false,
        signed,
        device_fingerprint: device_fingerprint.clone(),
        price_reference: Some(price_reference_kind.to_string()),
        price_warnings: Vec::new(),
        units_warnings: Vec::new(),
        negative_stock: Vec::new(),
        return_reports,
        credit: Default::default(),
        sale_edits: Default::default(),
        delivery_results,
    };
    let dismissed = dismissed::Dismissed::load(&mut tx, &device_id).await?;
    let credit_by_sale = crate::modules::fiados::import::credit_by_sale(&payload);
    let mut new_sale_ids: Vec<i32> = Vec::new();
    let mut seen_sale_ids = HashSet::new();

    // En orden de hora: el celular las manda de la más nueva a la más vieja y los números salían al revés.
    let mut ordered: Vec<&Value> = sales.iter().collect();
    ordered.sort_by_key(|sale| sale.get("created_at").and_then(Value::as_str));
    for raw_sale in ordered {
        let source_sale_id = raw_sale
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("[sin id]")
            .to_string();
        if previously_imported
            .iter()
            .any(|imported| imported.source_sale_id == source_sale_id)
        {
            continue;
        }
        if let Some(found) = dismissed.find(&export_id, raw_sale) {
            let reason = format!("{DISMISSED}: {}", found.reason);
            if found.by_content && !previously_skipped.contains(&source_sale_id) {
                audit_skipped(&mut tx, &device_id, &export_id, &source_sale_id, &reason).await?;
            }
            report.skipped.push(SkippedSale {
                source_sale_id,
                reason,
            });
            continue;
        }
        let sale = match serde_json::from_value::<WorkdaySale>(raw_sale.clone()) {
            Ok(sale) => sale,
            Err(error) => {
                tracing::warn!(sale_id = %source_sale_id, error = %error, "Venta de jornada con formato inválido");
                report.rejected.push(RejectedSale {
                    source_sale_id,
                    reason: "La venta está incompleta o dañada en el archivo".to_string(),
                    retryable: false,
                    attempts: 0,
                });
                continue;
            }
        };
        // Las anuladas en el celular no son ventas: se omiten sin marcarlas como error.
        if sale.status != "completed" {
            report.skipped.push(SkippedSale {
                source_sale_id: sale.id,
                reason: "Anulada en el celular: no se importa".to_string(),
            });
            continue;
        }
        if sale.id.trim().is_empty() || sale.invoice.trim().is_empty() {
            report.rejected.push(RejectedSale {
                source_sale_id: sale.id,
                reason: "id e invoice son obligatorios".to_string(),
                retryable: false,
                attempts: 0,
            });
            continue;
        }
        if !seen_sale_ids.insert(sale.id.clone()) {
            report.rejected.push(RejectedSale {
                source_sale_id: sale.id,
                reason: "El id de venta está repetido dentro del archivo".to_string(),
                retryable: false,
                attempts: 0,
            });
            continue;
        }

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
            credit_by_sale.get(&sale.id).copied().unwrap_or(0),
            fractional_enabled,
        )
        .await
        {
            Ok((imported, warnings, unit_warnings)) => {
                sqlx::query("RELEASE SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                new_sale_ids.push(imported.sale_id);
                report.new_sale_ids.push(imported.sale_id);
                report.imported.push(imported);
                report.price_warnings.extend(warnings);
                report.units_warnings.extend(unit_warnings);
            }
            Err(
                rejection @ (ImportSaleError::Rejected(_)
                | ImportSaleError::Retryable(_)
                | ImportSaleError::CustomerMissing(_)),
            ) => {
                let mut attempts = 0;
                let (reason, retryable) = match rejection {
                    ImportSaleError::Retryable(reason) => (reason, true),
                    ImportSaleError::CustomerMissing(reason) => {
                        attempts = previous_attempts.get(&sale.id).copied().unwrap_or(0) + 1;
                        if attempts >= MAX_CUSTOMER_RETRIES {
                            (
                                format!(
                                    "{reason} (se intentó {attempts} veces: crea el cliente en el PC o descarta la venta)"
                                ),
                                false,
                            )
                        } else {
                            (reason, true)
                        }
                    }
                    ImportSaleError::Rejected(reason) => (reason, false),
                    ImportSaleError::AlreadyReceived(_) | ImportSaleError::Database(_) => {
                        unreachable!()
                    }
                };
                sqlx::query("ROLLBACK TO SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("RELEASE SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                report.rejected.push(RejectedSale {
                    source_sale_id: sale.id,
                    reason,
                    retryable,
                    attempts,
                });
            }
            Err(ImportSaleError::AlreadyReceived(reason)) => {
                sqlx::query("ROLLBACK TO SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("RELEASE SAVEPOINT workday_sale")
                    .execute(&mut *tx)
                    .await?;
                if !previously_skipped.contains(&sale.id) {
                    audit_skipped(&mut tx, &device_id, &export_id, &sale.id, &reason).await?;
                }
                report.skipped.push(SkippedSale {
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

    // Fiados del celular: DESPUÉS de las ventas, para no crear deuda de una venta que quedó fuera (al
    // reintentarla la jornada se vuelve a leer y el fiado entra una sola vez; los abonos que lleguen antes
    // esperan como «fiado no recibido»). Uno inválido no frena la jornada.
    let withheld = sales_without_record(&mut tx, &device_id, &export_id, &report).await?;
    report.credit = crate::modules::fiados::import::import_from_payload(
        &mut tx,
        &crate::modules::fiados::import::Source {
            device_id: &device_id,
            export_id: &export_id,
            worker_id: &worker_id,
            worker_name: &worker_name,
        },
        &payload,
        &withheld,
    )
    .await;

    // Informes que esperaban su venta (de esta o de una jornada anterior): ya puede enlazarse.
    crate::modules::seller_reports::link::link_pending(&mut tx, Some(&device_id)).await?;

    // Ediciones de ventas ya enviadas (`saleEdits`) y marca «Editada» de las hechas antes de enviar.
    // Van después de las ventas y los fiados: una venta y su edición pueden venir en la misma jornada.
    report.sale_edits = crate::modules::sales::sale_edits::import_from_payload(
        &mut tx,
        &crate::modules::sales::sale_edits::Source {
            device_id: &device_id,
            export_id: &export_id,
            worker_id: &worker_id,
            worker_name: &worker_name,
            fractional_enabled,
        },
        &payload,
    )
    .await;

    // D-06: un informe sobre una venta editada puede haber quedado `mismatch` hasta que llegó su edición.
    crate::modules::seller_reports::link::link_pending(&mut tx, Some(&device_id)).await?;

    report.negative_stock = sqlx::query_as(
        "SELECT DISTINCT btrim(COALESCE(v.barcode, '')) AS barcode, p.name, v.stock
         FROM sale_items i
         JOIN product_variants v ON v.id = i.variant_id
         JOIN products p ON p.id = v.product_id
         WHERE i.sale_id = ANY($1) AND v.stock < 0
         ORDER BY p.name, barcode",
    )
    .bind(&new_sale_ids)
    .fetch_all(&mut *tx)
    .await?;

    // ADM-01: el cuadre de caja del turno se guarda aparte (idempotente por celular y turno).
    // Una jornada sin `cash` (celulares viejos o null) no tiene fila y no cambia nada.
    if let Some(cash) = &envelope.cash {
        cash::store(
            &mut tx,
            &cash::CashSource {
                device_id: &device_id,
                export_id: &export_id,
                shift_id: &envelope.shift.id,
                worker_id: &worker_id,
                opened_at: &envelope.shift.opened_at,
                exported_at: &envelope.exported_at,
            },
            cash,
        )
        .await?;
    }

    let serialized_report = serde_json::to_value(&report).map_err(|error| {
        WorkdayImportError::Internal(format!("Reporte no serializable: {error}"))
    })?;
    sqlx::query(
        "UPDATE workday_sales_imports SET result = $1, payload = $4
         WHERE device_id = $2 AND export_id = $3",
    )
    .bind(serialized_report)
    .bind(&device_id)
    .bind(&export_id)
    .bind(&payload)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(report)
}

/// `base_id` (opcional, migración 102): ausente, `null` o vacío se acepta como siempre; presente y
/// distinto al de esta base rechaza el archivo completo. En un archivo firmado va dentro de `payload`,
/// así que la firma lo cubre.
async fn check_base_identity(pool: &PgPool, payload: &Value) -> Result<(), WorkdayImportError> {
    let claimed = match payload.get("base_id") {
        None | Some(Value::Null) => return Ok(()),
        Some(Value::String(text)) if text.trim().is_empty() => return Ok(()),
        Some(value) => value.as_str().map(str::trim).unwrap_or_default(),
    };
    let own: String = sqlx::query_scalar("SELECT base_id::TEXT FROM database_identity WHERE id = 1")
        .fetch_one(pool)
        .await?;
    if claimed.eq_ignore_ascii_case(&own) {
        Ok(())
    } else {
        Err(WorkdayImportError::OtherDatabase)
    }
}

/// La huella que identifica el contenido de una jornada no cuenta `base_id`: un celular que se actualiza
/// y reenvía la misma jornada (ahora con `base_id`) no es «el mismo export_id con otro contenido».
/// Conserva el orden de las claves.
fn without_base_id(payload: &Value) -> Value {
    match payload.as_object() {
        Some(map) if map.contains_key("base_id") => Value::Object(
            map.iter()
                .filter(|(key, _)| key.as_str() != "base_id")
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        ),
        _ => payload.clone(),
    }
}

/// Ventas que NO quedaron en el PC: su fiado no se guarda (no hay deuda sin venta). Incluye las
/// rechazadas o descartadas de esta jornada y de otras del mismo celular; nunca una que sí entró.
async fn sales_without_record(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    report: &WorkdaySalesImportReport,
) -> Result<HashSet<String>, sqlx::Error> {
    let mut candidates: Vec<String> = sqlx::query_scalar(
        "SELECT r.sale->>'source_sale_id'
           FROM workday_sales_imports i
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(i.result->'rejected', '[]'::JSONB)) AS r(sale)
          WHERE i.device_id = $1 AND i.export_id <> $2 AND r.sale->>'source_sale_id' IS NOT NULL
         UNION
         SELECT source_sale_id FROM workday_sale_dismissals WHERE device_id = $1 AND export_id <> $2",
    )
    .bind(device_id)
    .bind(export_id)
    .fetch_all(&mut **tx)
    .await?;
    candidates.extend(report.rejected.iter().map(|item| item.source_sale_id.clone()));
    candidates.extend(
        report
            .skipped
            .iter()
            .filter(|item| !item.reason.starts_with(ALREADY_RECEIVED))
            .map(|item| item.source_sale_id.clone()),
    );
    let recorded: HashSet<String> = sqlx::query_scalar(
        "SELECT source_sale_id FROM imported_workday_sales
          WHERE device_id = $1 AND source_sale_id = ANY($2)",
    )
    .bind(device_id)
    .bind(&candidates)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    Ok(candidates.into_iter().filter(|id| !recorded.contains(id)).collect())
}

/// Un vendedor nuevo queda registrado con el nombre que trae su celular. El
/// que solo tenía el ID como nombre (relleno de la migración 046) lo recupera;
/// un nombre puesto en el PC no se toca.
async fn register_worker(
    tx: &mut Transaction<'_, Postgres>,
    id: &str,
    name: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO field_workers (id, name) VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name
         WHERE field_workers.name = field_workers.id",
    )
    .bind(id)
    .bind(name)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Importa una venta de la jornada: comprobaciones previas, preparación y
/// validación (`prepare_sale`) e inserción (`insert_prepared_sale`).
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
    credit_amount: i64,
    fractional_enabled: bool,
) -> Result<(ImportedSale, Vec<PriceWarning>, Vec<UnitsWarning>), ImportSaleError> {
    let created_at = parse_sale_created_at(sale)?;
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
    let prepared = prepare_sale(
        tx,
        device_id,
        export_id,
        customers,
        sale,
        created_at,
        tax_rate_bps,
        currency_decimals,
        price_reference,
        credit_amount,
        fractional_enabled,
    )
    .await?;
    insert_prepared_sale(tx, device_id, export_id, worker_name, sale, prepared).await
}

fn parse_sale_created_at(sale: &WorkdaySale) -> Result<DateTime<Utc>, ImportSaleError> {
    DateTime::parse_from_rfc3339(&sale.created_at)
        .map(|date| date.with_timezone(&Utc))
        .map_err(|_| {
            ImportSaleError::Rejected("created_at no es una fecha ISO válida".to_string())
        })
}

/// Una venta ya validada contra el catálogo y los totales, lista para guardarse.
/// La reutilizan la importación y (más adelante) la aplicación de ediciones.
struct PreparedSale<'a> {
    created_at: DateTime<Utc>,
    customer_id: Option<i32>,
    resolved: Vec<(&'a WorkdaySaleItem, i32)>,
    /// Cantidad de cada línea de `resolved` en milésimas (entera = unidades × 1000).
    quantities_milli: Vec<i64>,
    targets: Vec<Target>,
    variants: HashMap<i32, VariantRecord>,
    expected_tax: i64,
    allocated_taxes: Vec<i64>,
    price_warnings: Vec<PriceWarning>,
    units_warnings: Vec<UnitsWarning>,
}

/// Resuelve cliente y productos, bloquea las variantes y valida importes, descuentos,
/// total y pagos (pagado + fiado = total). No inserta nada.
#[allow(clippy::too_many_arguments)]
async fn prepare_sale<'a>(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    customers: &[Value],
    sale: &'a WorkdaySale,
    created_at: DateTime<Utc>,
    tax_rate_bps: i32,
    currency_decimals: u8,
    price_reference: &PriceReference,
    credit_amount: i64,
    fractional_enabled: bool,
) -> Result<PreparedSale<'a>, ImportSaleError> {
    let mut price_warnings = Vec::new();
    let mut units_warnings = Vec::new();
    let customer_id =
        resolve_customer_id(tx, device_id, customers, sale.customer_key.as_deref()).await?;

    let mut resolved = Vec::with_capacity(sale.items.len());
    let mut targets: Vec<Target> = Vec::with_capacity(sale.items.len());
    let mut quantities_milli: Vec<i64> = Vec::with_capacity(sale.items.len());
    let mut gross_total = 0_i64;
    let mut line_discounts = 0_i64;
    for item in &sale.items {
        let quantity_milli = item.effective_milli();
        if item.barcode.trim().is_empty() || quantity_milli == Err(QuantityProblem::Missing) {
            return Err(ImportSaleError::Rejected(
                "Cada producto debe tener barcode y cantidad positiva".to_string(),
            ));
        }
        if item.unit_price < 0 || item.discount < 0 || item.tax < 0 || item.subtotal < 0 {
            return Err(ImportSaleError::Rejected(
                "Los importes de producto no pueden ser negativos".to_string(),
            ));
        }
        let target = resolve_target(tx, &item.barcode).await?;
        let variant_id = target.variant_id;
        let Ok(qty_milli) = quantity_milli else {
            let label = item_label(tx, &target).await?;
            return Err(ImportSaleError::Rejected(format!(
                "La cantidad de «{label}» no es válida (0,001 a 100 000)."
            )));
        };
        let whole = qty_milli % QTY_SCALE == 0;
        // Cantidad en unidades para lo entero; el techo para avisos de lo fraccionario.
        let units = ((qty_milli + QTY_SCALE - 1) / QTY_SCALE) as i32;
        if !whole {
            guard_fraction(tx, &target, qty_milli, fractional_enabled).await?;
        }
        if let Some(presentation_id) = target.presentation_id {
            // Si antes se vendió con otras unidades, alguien las cambió: el stock se
            // descuenta con las actuales y el celular pudo vender con las viejas.
            let previous: Option<i32> = sqlx::query_scalar(
                "SELECT units_each FROM sale_presentation_lines
                 WHERE presentation_id = $1 AND units_each <> $2
                 ORDER BY id DESC LIMIT 1",
            )
            .bind(presentation_id)
            .bind(target.units)
            .fetch_optional(&mut **tx)
            .await?;
            if let Some(previous_units) = previous {
                units_warnings.push(UnitsWarning {
                    source_sale_id: sale.id.clone(),
                    source_invoice: sale.invoice.clone(),
                    barcode: item.barcode.clone(),
                    quantity: units,
                    current_units: target.units,
                    previous_units,
                });
            }
        }
        let expected_price = price_reference.expected(&item.barcode, &target);
        if expected_price != Some(item.unit_price) {
            let product_name = item_label(tx, &target).await.ok();
            price_warnings.push(PriceWarning {
                source_sale_id: sale.id.clone(),
                source_invoice: sale.invoice.clone(),
                barcode: item.barcode.clone(),
                product_name,
                quantity: units,
                quantity_milli: (!whole).then_some(qty_milli),
                expected_price,
                received_price: item.unit_price,
            });
        }
        // Lo entero se calcula EXACTAMENTE como siempre; lo fraccionario con `line_amount`
        // (la misma función que el celular: i128, mitad lejos de cero, un solo redondeo).
        let imported_gross = if whole {
            item.unit_price.checked_mul(i64::from(units)).ok_or_else(|| {
                ImportSaleError::Rejected("Importe de producto fuera de rango".into())
            })?
        } else {
            line_amount_checked(item.unit_price, qty_milli, currency_decimals).map_err(|error| {
                ImportSaleError::Rejected(match error {
                    QtyError::ImporteCero => "Esa cantidad cuesta menos de la unidad mínima de la moneda; sube la cantidad.".to_string(),
                    _ => "Importe de producto fuera de rango".to_string(),
                })
            })?
        };
        if item.discount > imported_gross {
            return Err(ImportSaleError::Rejected(format!(
                "El descuento de {} supera el importe de la línea",
                item.barcode
            )));
        }
        let expected_subtotal = imported_gross - item.discount;
        if item.subtotal != expected_subtotal {
            return Err(ImportSaleError::Rejected(if whole {
                format!(
                    "El subtotal de {} no coincide con cantidad × precio − descuento",
                    item.barcode
                )
            } else {
                format!(
                    "El subtotal de {} no coincide con cantidad × precio − descuento (cantidad {})",
                    item.barcode,
                    format_qty(qty_milli)
                )
            }));
        }
        gross_total = gross_total
            .checked_add(imported_gross)
            .ok_or_else(|| ImportSaleError::Rejected("Subtotal de venta fuera de rango".into()))?;
        line_discounts = line_discounts
            .checked_add(item.discount)
            .ok_or_else(|| ImportSaleError::Rejected("Descuento de venta fuera de rango".into()))?;
        resolved.push((item, variant_id));
        quantities_milli.push(qty_milli);
        targets.push(target);
    }

    if let Some(invoice) = received_before(
        tx,
        device_id,
        export_id,
        sale,
        created_at,
        &resolved,
        &quantities_milli,
        &targets,
    )
    .await?
    {
        return Err(ImportSaleError::AlreadyReceived(format!(
            "{ALREADY_RECEIVED} (factura {invoice}): no se importa dos veces"
        )));
    }

    let mut variant_ids: Vec<i32> = resolved.iter().map(|(_, variant_id)| *variant_id).collect();
    variant_ids.sort_unstable();
    variant_ids.dedup();
    let locked_variants: Vec<VariantRecord> = sqlx::query_as(
        "SELECT id, cost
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
    // El celular no conoce la tasa de IVA: el impuesto (incluido en el total)
    // lo calcula el servidor con su configuración. El del archivo es
    // informativo y no se exige (contrato WorkdayExport v1).
    if sale.tax < 0 {
        return Err(ImportSaleError::Rejected(
            "El impuesto no puede ser negativo".to_string(),
        ));
    }
    let expected_tax = tax_included_in(expected_total, tax_rate_bps, currency_decimals);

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
    // Parte fiada de la venta (`creditSales[].saleId`): pagado + fiado = total.
    // Una venta toda fiada no trae pagos.
    let covered = payments_total
        .checked_add(credit_amount)
        .ok_or_else(|| ImportSaleError::Rejected("Pagos fuera de rango".into()))?;
    if (sale.payments.is_empty() && credit_amount == 0) || covered != expected_total {
        return Err(ImportSaleError::Rejected(
            "Los pagos no suman el total de la venta".to_string(),
        ));
    }

    Ok(PreparedSale {
        created_at,
        customer_id,
        resolved,
        quantities_milli,
        targets,
        variants,
        expected_tax,
        allocated_taxes,
        price_warnings,
        units_warnings,
    })
}

/// Guarda la venta, sus líneas, el descuento de stock, los pagos y su registro de importación.
async fn insert_prepared_sale(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    worker_name: &str,
    sale: &WorkdaySale,
    prepared: PreparedSale<'_>,
) -> Result<(ImportedSale, Vec<PriceWarning>, Vec<UnitsWarning>), ImportSaleError> {
    let PreparedSale {
        created_at,
        customer_id,
        resolved,
        quantities_milli,
        targets,
        variants,
        expected_tax,
        allocated_taxes,
        price_warnings,
        units_warnings,
    } = prepared;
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
    .bind(sale.observations.as_deref().map(crate::modules::free_text::sanitize).filter(|text| !text.trim().is_empty()))
    .bind(worker_name)
    .bind(created_at)
    .fetch_one(&mut **tx)
    .await?;

    for ((((item, variant_id), target), line_tax), qty_milli) in resolved
        .iter()
        .zip(&targets)
        .zip(allocated_taxes)
        .zip(&quantities_milli)
    {
        let qty_milli = *qty_milli;
        let whole = qty_milli % QTY_SCALE == 0;
        let units = ((qty_milli + QTY_SCALE - 1) / QTY_SCALE) as i32;
        let variant = variants.get(variant_id).ok_or_else(|| {
            ImportSaleError::Rejected("Producto no disponible en el catálogo".to_string())
        })?;
        // Producto normal (units == 1): una línea idéntica a la del archivo.
        // Presentación: líneas en unidades base cuya suma es exacta.
        // Fracción («Caja»): una sola línea con su cantidad en milésimas.
        let stored = if whole {
            presentation_calc::split_sale_line(units, target.units, item.unit_price, item.discount)
                .map_err(|_| {
                    ImportSaleError::Rejected(format!(
                        "No se pudo convertir la presentación de {} a unidades",
                        item.barcode
                    ))
                })?
        } else {
            vec![presentation_calc::StoredLine {
                quantity: units,
                unit_price: item.unit_price,
                discount: item.discount,
                subtotal: item.subtotal,
            }]
        };
        let line_taxes = if stored.len() == 1 {
            vec![line_tax]
        } else {
            allocate_proportionally(
                line_tax,
                &stored.iter().map(|line| line.subtotal).collect::<Vec<_>>(),
            )
        };
        for (line, tax) in stored.iter().zip(line_taxes) {
            sqlx::query(
                "INSERT INTO sale_items
                     (sale_id, variant_id, quantity, quantity_milli, unit_price, unit_cost, discount, tax, subtotal)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            )
            .bind(sale_id)
            .bind(variant.id)
            .bind(line.quantity)
            // Entera: NULL y el disparador la guarda como cantidad × 1000 (como siempre).
            .bind((!whole).then_some(qty_milli))
            .bind(line.unit_price)
            .bind((variant.cost > 0).then_some(variant.cost))
            .bind(line.discount)
            .bind(tax)
            .bind(line.subtotal)
            .execute(&mut **tx)
            .await?;

            // El stock baja UNA vez por línea guardada, en milésimas de la unidad base.
            inventory_repository::apply_route_sale_out_milli(
                tx,
                StockOutMilliDto {
                    variant_id: variant.id,
                    quantity_milli: if whole {
                        i64::from(line.quantity) * QTY_SCALE
                    } else {
                        qty_milli
                    },
                    unit_cost: (variant.cost > 0).then_some(variant.cost),
                    reason: None,
                    notes: Some(format!("Importación móvil · venta {}", sale.id)),
                    created_by: Some(worker_name.to_string()),
                    sale_id: Some(sale_id),
                    idempotency_key: None,
                },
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
        if let Some(presentation_id) = target.presentation_id {
            sqlx::query(
                "INSERT INTO sale_presentation_lines
                     (sale_id, presentation_id, presentation_name, quantity, units_each, unit_price)
                 SELECT $1, id, name, $3, $4, $5 FROM product_presentations WHERE id = $2",
            )
            .bind(sale_id)
            .bind(presentation_id)
            .bind(units)
            .bind(target.units)
            .bind(item.unit_price)
            .execute(&mut **tx)
            .await?;
        }
    }

    for payment in &sale.payments {
        sqlx::query(
            "INSERT INTO sale_payments (sale_id, method, amount, method_source)
             VALUES ($1, $2, $3, $4)",
        )
        .bind(sale_id)
        .bind(payment.stored_method())
        .bind(payment.amount)
        .bind(payment.method_source())
        .execute(&mut **tx)
        .await?;
    }

    sqlx::query(
        "INSERT INTO imported_workday_sales
             (device_id, source_sale_id, source_export_id, sale_id, source_invoice, source_local_id)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(device_id)
    .bind(&sale.id)
    .bind(export_id)
    .bind(sale_id)
    .bind(&sale.invoice)
    .bind(sale.source_local_id())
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
                "units_warnings": units_warnings,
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
        units_warnings,
    ))
}

/// Una venta que no se guardó porque ya se conocía queda a la vista en la auditoría.
async fn audit_skipped(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    source_sale_id: &str,
    reason: &str,
) -> Result<(), sqlx::Error> {
    audit_repository::insert_event(
        tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "skip_duplicate_mobile_sale".to_string(),
            outcome: AuditOutcome::Success,
            actor: crate::modules::auth::session::current_actor(),
            entity_type: Some("sale".to_string()),
            entity_id: Some(source_sale_id.to_string()),
            summary: format!("Venta móvil {source_sale_id} no guardada. {reason}"),
            changes: None,
            metadata: Some(json!({ "device_id": device_id, "export_id": export_id })),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

/// La factura de una venta de este celular, recibida en otra jornada, con la
/// misma hora, total, número local y productos. Al restaurar un respaldo y
/// volver a cerrar, el id y la factura cambian (llevan la hora del cierre),
/// pero eso no.
#[allow(clippy::too_many_arguments)]
async fn received_before(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    sale: &WorkdaySale,
    created_at: DateTime<Utc>,
    resolved: &[(&WorkdaySaleItem, i32)],
    quantities_milli: &[i64],
    targets: &[Target],
) -> Result<Option<String>, sqlx::Error> {
    let candidates: Vec<(i32, String)> = sqlx::query_as(
        "SELECT s.id, i.source_invoice
         FROM imported_workday_sales i
         JOIN sales s ON s.id = i.sale_id
         WHERE i.device_id = $1 AND i.source_export_id <> $2
           AND s.created_at = $3 AND s.total = $4
           AND regexp_replace(i.source_sale_id, '^.*-', '') = regexp_replace($5, '^.*-', '')",
    )
    .bind(device_id)
    .bind(export_id)
    .bind(created_at)
    .bind(sale.total)
    .bind(&sale.id)
    .fetch_all(&mut **tx)
    .await?;
    // Las líneas se comparan como quedan guardadas (unidades base).
    // En milésimas: dos líneas de 0,5 y 0,25 no deben chocar por su techo (1).
    let mut lines: Vec<(i32, i64, i64, i64)> = Vec::with_capacity(resolved.len());
    for (((item, variant_id), target), qty_milli) in
        resolved.iter().zip(targets).zip(quantities_milli)
    {
        if qty_milli % QTY_SCALE != 0 {
            lines.push((*variant_id, *qty_milli, item.unit_price, item.discount));
            continue;
        }
        let units = (qty_milli / QTY_SCALE) as i32;
        let stored = presentation_calc::split_sale_line(
            units,
            target.units,
            item.unit_price,
            item.discount,
        )
        .unwrap_or_default();
        lines.extend(stored.into_iter().map(|line| {
            (
                *variant_id,
                i64::from(line.quantity) * QTY_SCALE,
                line.unit_price,
                line.discount,
            )
        }));
    }
    lines.sort_unstable();
    for (sale_id, invoice) in candidates {
        let stored: Vec<(i32, i64, i64, i64)> = sqlx::query_as(
            "SELECT variant_id, quantity_milli, unit_price, discount FROM sale_items
             WHERE sale_id = $1 ORDER BY 1, 2, 3, 4",
        )
        .bind(sale_id)
        .fetch_all(&mut **tx)
        .await?;
        if stored == lines {
            return Ok(Some(invoice));
        }
    }
    Ok(None)
}

/// Nombre con el que se nombra una línea en un rechazo: la presentación o el producto.
async fn item_label(
    tx: &mut Transaction<'_, Postgres>,
    target: &Target,
) -> Result<String, sqlx::Error> {
    if let Some(presentation_id) = target.presentation_id {
        let name: Option<String> =
            sqlx::query_scalar("SELECT name FROM product_presentations WHERE id = $1")
                .bind(presentation_id)
                .fetch_optional(&mut **tx)
                .await?;
        if let Some(name) = name {
            return Ok(name);
        }
    }
    let name: Option<String> = sqlx::query_scalar(
        "SELECT p.name FROM product_variants v JOIN products p ON p.id = v.product_id
          WHERE v.id = $1",
    )
    .bind(target.variant_id)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(name.unwrap_or_else(|| format!("producto {}", target.variant_id)))
}

/// Una línea con fracción solo entra si el PC la admite (capacidad `fractionalSales`), el
/// código es de la variante (no de una presentación) y la variante tiene la casilla «Caja».
/// Rechaza SOLO esa venta (como un subtotal inválido); el resto de la jornada sigue.
/// Reintentable cuando lo arregla el administrador (casilla) o una actualización (capacidad).
async fn guard_fraction(
    tx: &mut Transaction<'_, Postgres>,
    target: &Target,
    qty_milli: i64,
    fractional_enabled: bool,
) -> Result<(), ImportSaleError> {
    let label = item_label(tx, target).await?;
    let shown = format_qty(qty_milli);
    if !fractional_enabled {
        return Err(ImportSaleError::Retryable(format!(
            "«{label}»: este PC aún no admite ventas por fracciones (cantidad {shown}). \
             La venta queda por resolver hasta que el PC se actualice."
        )));
    }
    if target.presentation_id.is_some() {
        return Err(ImportSaleError::Rejected(format!(
            "«{label}» solo se vende en cajas enteras."
        )));
    }
    let fractional: bool =
        sqlx::query_scalar("SELECT fractional FROM product_variants WHERE id = $1")
            .bind(target.variant_id)
            .fetch_one(&mut **tx)
            .await?;
    if !fractional {
        return Err(ImportSaleError::Retryable(format!(
            "«{label}» no se vende por fracciones (activa «Caja» en la variante): cantidad {shown}."
        )));
    }
    Ok(())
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
    // H-18: `TDA:<id>` es un cliente que el PC mandó en la ruta; si ya no existe (borrado, otra base) la
    // venta NO se guarda sin cliente en silencio: queda por resolver y se reintenta con límite.
    if let Some(id) = key.strip_prefix("TDA:").and_then(|id| id.parse::<i32>().ok()) {
        return Err(ImportSaleError::CustomerMissing(format!(
            "El cliente TDA:{id} no existe en el servidor"
        )));
    }
    // Tiendas de ruta creadas en el celular (`local:`) o `TDA:` sin número que no quedaron vinculadas a un
    // cliente: la venta entra sin cliente y la tienda queda en la jornada y en la visita.
    if is_route_store_key(key) {
        return Ok(None);
    }
    Err(ImportSaleError::Rejected(format!(
        "No se pudo vincular el cliente {key} con un documento registrado en el servidor"
    )))
}

fn is_route_store_key(key: &str) -> bool {
    key.split_once(':')
        .is_some_and(|(prefix, id)| matches!(prefix, "TDA" | "local") && !id.trim().is_empty())
}

async fn linked_customer_id(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    key: &str,
) -> Result<Option<i32>, sqlx::Error> {
    let linked: Option<i32> = sqlx::query_scalar(
        "SELECT customer_id FROM workday_customers
         WHERE device_id = $1 AND customer_key = $2",
    )
    .bind(device_id)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await?;
    if linked.is_some() {
        return Ok(linked);
    }
    // Tienda que el PC mandó en la ruta: la clave lleva el ID del cliente.
    let Some(id) = key
        .strip_prefix("TDA:")
        .and_then(|id| id.parse::<i32>().ok())
    else {
        return Ok(None);
    };
    // ADM-14: si ese cliente se fusionó en otro, la venta/visita va al que se conservó.
    sqlx::query_scalar(
        "SELECT COALESCE((SELECT m.kept_id FROM customer_merges m WHERE m.dropped_id = c.id), c.id)
           FROM customers c WHERE c.id = $1",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await
}

/// Crea el cliente de una tienda nueva, o lo reutiliza si ya llegó antes.
async fn register_customer(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    worker_id: &str,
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
            // «calle, barrio, municipio»: el municipio (city) siempre al final, como en municipios.ts.
            let address = [
                customer.address.as_deref(),
                customer.neighborhood.as_deref(),
                customer.city.as_deref(),
            ]
            .into_iter()
            .flatten()
            .map(str::trim)
            .collect::<Vec<_>>()
            .join(", ");
            let mut notes = String::from("Tienda registrada desde el celular");
            if let Some(contact) = customer.contact_name.as_deref() {
                notes.push_str(&format!(" · Contacto: {}", contact.trim()));
            }
            if let Some(kind) = customer.business_type.as_deref() {
                notes.push_str(&format!(" · Tipo de negocio: {}", kind.trim()));
            }
            sqlx::query_scalar(
                "INSERT INTO customers
                     (name, document_type, document_number, phone, email, address, notes, created_by,
                      latitude, longitude)
                 VALUES (btrim($1), $2, $3, $4, $5, NULLIF($6, ''), $7, $8, $9, $10)
                 RETURNING id",
            )
            .bind(customer.name.trim().chars().take(150).collect::<String>())
            .bind(document_type)
            .bind(document_number)
            .bind(customer.phone.as_deref())
            .bind(customer.email.as_deref())
            .bind(address)
            .bind(notes)
            .bind(worker_name)
            // El mapa de Clientes lee la ubicación de la ficha.
            .bind(customer.location.as_ref().map(|point| point.latitude))
            .bind(customer.location.as_ref().map(|point| point.longitude))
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
    // La tienda queda en la ruta de quien la creó, salvo que el administrador ya la haya asignado.
    sqlx::query(
        "INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, $2)
         ON CONFLICT (customer_id) DO NOTHING",
    )
    .bind(customer_id)
    .bind(worker_id)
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
    // H-06: la misma llegada (celular + tienda + hora) es una sola visita aunque otra jornada la
    // repita con otro `visit_id`. Si la copia que ya estaba no tenía salida, motivo o notas, se completan.
    sqlx::query(
        "UPDATE workday_visits
            SET departed_at = COALESCE(departed_at, $8::TIMESTAMPTZ),
                no_sale_reason = COALESCE(no_sale_reason, $10),
                notes = COALESCE(notes, $11)
          WHERE device_id = $1
            AND (visit_id = $2
                 OR (COALESCE(customer_id, 0) = COALESCE($5, 0)
                     AND COALESCE(customer_name, '') = COALESCE($6, '')
                     AND arrived_at = $7::TIMESTAMPTZ))
            AND (($8::TIMESTAMPTZ IS NOT NULL AND departed_at IS NULL)
                 OR ($10::TEXT IS NOT NULL AND no_sale_reason IS NULL)
                 OR ($11::TEXT IS NOT NULL AND notes IS NULL))",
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
    sqlx::query(
        "INSERT INTO workday_visits
             (device_id, visit_id, export_id, worker_id, customer_id, customer_name,
              arrived_at, departed_at, outcome, no_sale_reason, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7::TIMESTAMPTZ, $8::TIMESTAMPTZ, $9, $10, $11)
         ON CONFLICT DO NOTHING",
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
            ImportSaleError::Retryable(format!(
                "El cliente {document_type}:{document_number} no existe en el servidor"
            ))
        })
}

/// Un código identifica una variante (como siempre) o, si ninguna lo usa,
/// una presentación suya. Las variantes tienen prioridad: nada de lo ya
/// importado cambia de significado.
async fn resolve_target(
    tx: &mut Transaction<'_, Postgres>,
    barcode: &str,
) -> Result<Target, ImportSaleError> {
    // INV-06: prioridad barcode, luego sku y, solo si ninguno coincide, el id de la
    // variante. Un código numérico corto que casualmente es el id de OTRA variante
    // ya no vuelve ambigua la venta. Dos variantes con el mismo barcode (o sku)
    // siguen siendo ambiguas.
    let mut matches: Vec<i32> = sqlx::query_scalar(
        "SELECT id FROM product_variants WHERE barcode = $1 ORDER BY id",
    )
    .bind(barcode)
    .fetch_all(&mut **tx)
    .await?;
    if matches.is_empty() {
        matches = sqlx::query_scalar("SELECT id FROM product_variants WHERE sku = $1 ORDER BY id")
            .bind(barcode)
            .fetch_all(&mut **tx)
            .await?;
    }
    if matches.is_empty() {
        matches = sqlx::query_scalar("SELECT id FROM product_variants WHERE id::TEXT = $1 ORDER BY id")
            .bind(barcode)
            .fetch_all(&mut **tx)
            .await?;
    }
    match matches.as_slice() {
        [variant_id] => Ok(Target {
            variant_id: *variant_id,
            units: 1,
            presentation_id: None,
        }),
        [] => {
            let presentations: Vec<(i32, i32, i32)> = sqlx::query_as(
                "SELECT id, variant_id, units FROM product_presentations
                 WHERE barcode = $1 ORDER BY id",
            )
            .bind(barcode.trim())
            .fetch_all(&mut **tx)
            .await?;
            match presentations.as_slice() {
                [(id, variant_id, units)] => Ok(Target {
                    variant_id: *variant_id,
                    units: *units,
                    presentation_id: Some(*id),
                }),
                [] => Err(ImportSaleError::Retryable(format!(
                    "Producto inexistente para el código {barcode}"
                ))),
                _ => Err(ImportSaleError::Retryable(format!(
                    "El código {barcode} identifica más de una presentación"
                ))),
            }
        }
        _ => Err(ImportSaleError::Retryable(format!(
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
