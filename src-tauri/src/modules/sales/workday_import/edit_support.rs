//! Puente para las ediciones de ventas (`sales::sale_edits`, paso P3).
//!
//! Reutiliza `prepare_sale` (las MISMAS validaciones y el MISMO cálculo que la importación:
//! subtotal, descuento, total exacto, pagos + fiado = total, IVA calculado por el servidor,
//! partición de presentaciones y avisos de precio/unidades) y devuelve el resultado como
//! datos propios, listos para reemplazar las líneas de una venta ya guardada.
//! No escribe nada.

use super::*;

/// Una línea tal como queda guardada en `sale_items` (unidades base).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlannedLine {
    pub variant_id: i32,
    pub quantity: i32,
    /// Cantidad exacta en milésimas (entera = `quantity × 1000`).
    pub quantity_milli: i64,
    pub unit_price: i64,
    pub unit_cost: Option<i64>,
    pub discount: i64,
    pub tax: i64,
    pub subtotal: i64,
}

/// Una presentación vendida (`sale_presentation_lines`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlannedPresentation {
    pub presentation_id: i32,
    pub quantity: i32,
    pub units_each: i32,
    pub unit_price: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlannedPayment {
    pub method: crate::modules::sales::models::PaymentMethod,
    pub amount: i64,
    pub method_source: &'static str,
}

/// La venta nueva, validada y calculada.
#[derive(Debug)]
pub(crate) struct EditPlan {
    pub subtotal: i64,
    pub discount: i64,
    pub total: i64,
    pub tax: i64,
    pub notes: Option<String>,
    pub lines: Vec<PlannedLine>,
    pub presentations: Vec<PlannedPresentation>,
    pub payments: Vec<PlannedPayment>,
    pub price_warnings: Vec<PriceWarning>,
    pub units_warnings: Vec<UnitsWarning>,
}

pub(crate) enum PlanError {
    /// El dato de la edición no vale (o falta algo en el servidor): no se aplica.
    Rejected(String),
    Database(sqlx::Error),
}

impl From<sqlx::Error> for PlanError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

fn from_import(error: ImportSaleError) -> PlanError {
    match error {
        ImportSaleError::Rejected(reason)
        | ImportSaleError::Retryable(reason)
        | ImportSaleError::CustomerMissing(reason)
        | ImportSaleError::AlreadyReceived(reason) => PlanError::Rejected(reason),
        ImportSaleError::Database(error) => PlanError::Database(error),
    }
}

/// Valida y calcula la venta nueva de una edición. `sale_json` tiene la forma de una venta
/// de jornada (`id`, `invoice`, `created_at`, `subtotal`, `discount`, `tax`, `total`, `items`,
/// `payments`). `export_id` es la jornada ORIGINAL de la venta (así la venta misma nunca se
/// toma por un duplicado recibido en otra jornada). `price_payload` es la jornada que trae
/// la edición (para comparar precios con el inventario que tenía el celular).
pub(crate) async fn plan_edit(
    tx: &mut Transaction<'_, Postgres>,
    device_id: &str,
    export_id: &str,
    price_payload: &Value,
    sale_json: Value,
    credit_amount: i64,
    fractional_enabled: bool,
) -> Result<EditPlan, PlanError> {
    let sale: WorkdaySale = serde_json::from_value(sale_json).map_err(|_| {
        PlanError::Rejected("La edición está incompleta o dañada en el archivo".to_string())
    })?;
    if sale.status != "completed" {
        return Err(PlanError::Rejected(
            "Una edición debe dejar la venta completada".to_string(),
        ));
    }
    if sale.items.is_empty() {
        return Err(PlanError::Rejected(
            "La venta debe tener al menos un producto".to_string(),
        ));
    }
    let created_at = parse_sale_created_at(&sale).map_err(from_import)?;
    let (tax_rate_bps, currency_decimals): (i32, i16) =
        sqlx::query_as("SELECT tax_rate_bps, currency_decimals FROM app_settings WHERE id = 1")
            .fetch_one(&mut **tx)
            .await?;
    let (price_reference, _) = load_price_reference(tx, price_payload).await?;
    let prepared = prepare_sale(
        tx,
        device_id,
        export_id,
        &[],
        &sale,
        created_at,
        tax_rate_bps,
        currency_decimals as u8,
        &price_reference,
        credit_amount,
        fractional_enabled,
    )
    .await
    .map_err(from_import)?;
    let PreparedSale {
        resolved,
        quantities_milli,
        targets,
        variants,
        expected_tax,
        allocated_taxes,
        price_warnings,
        units_warnings,
        ..
    } = prepared;

    let mut lines = Vec::new();
    let mut presentations = Vec::new();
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
            PlanError::Rejected("Producto no disponible en el catálogo".to_string())
        })?;
        let stored = if whole {
            presentation_calc::split_sale_line(units, target.units, item.unit_price, item.discount)
                .map_err(|_| {
                    PlanError::Rejected(format!(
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
            lines.push(PlannedLine {
                variant_id: variant.id,
                quantity: line.quantity,
                quantity_milli: if whole { i64::from(line.quantity) * QTY_SCALE } else { qty_milli },
                unit_price: line.unit_price,
                unit_cost: (variant.cost > 0).then_some(variant.cost),
                discount: line.discount,
                tax,
                subtotal: line.subtotal,
            });
        }
        if let Some(presentation_id) = target.presentation_id {
            presentations.push(PlannedPresentation {
                presentation_id,
                quantity: units,
                units_each: target.units,
                unit_price: item.unit_price,
            });
        }
    }
    let payments = sale
        .payments
        .iter()
        .map(|payment| PlannedPayment {
            method: payment.stored_method(),
            amount: payment.amount,
            method_source: payment.method_source(),
        })
        .collect();
    Ok(EditPlan {
        subtotal: sale.subtotal,
        discount: sale.discount,
        total: sale.total,
        tax: expected_tax,
        notes: sale.observations.as_deref().map(crate::modules::free_text::sanitize).filter(|text| !text.trim().is_empty()),
        lines,
        presentations,
        payments,
        price_warnings,
        units_warnings,
    })
}
