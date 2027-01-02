//! Forma del archivo de jornada (WorkdayExport v1) y su validación.

use std::collections::HashSet;

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;

use crate::modules::sales::models::PaymentMethod;

#[derive(Debug, Deserialize)]
pub(super) struct WorkdaySale {
    pub(super) id: String,
    pub(super) invoice: String,
    pub(super) created_at: String,
    #[serde(default)]
    pub(super) customer_key: Option<String>,
    #[serde(default)]
    pub(super) observations: Option<String>,
    pub(super) status: String,
    pub(super) subtotal: i64,
    pub(super) discount: i64,
    pub(super) tax: i64,
    pub(super) total: i64,
    pub(super) items: Vec<WorkdaySaleItem>,
    pub(super) payments: Vec<WorkdaySalePayment>,
    /// Número local de la venta en el celular (campo opcional, estable). Un valor
    /// que no sea un entero ≥ 1 se ignora: nunca invalida la venta.
    #[serde(default, deserialize_with = "lenient_local_id")]
    pub(super) local_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdaySaleItem {
    pub(super) barcode: String,
    pub(super) quantity: i32,
    /// Línea fraccionaria (venta de «Caja»): milésimas de unidad, con `quantity: 0` como
    /// centinela. Se guarda sin interpretar (puede venir mal formado) y se valida en
    /// `effective_milli`: un valor ilegible rechaza la venta con motivo, nunca se ignora.
    #[serde(default)]
    pub(super) quantity_milli: Option<Value>,
    pub(super) unit_price: i64,
    pub(super) discount: i64,
    pub(super) tax: i64,
    pub(super) subtotal: i64,
}

/// Por qué la cantidad de una línea no se puede leer.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum QuantityProblem {
    /// Ni `quantity` entera positiva ni `quantity_milli` (mensaje histórico).
    Missing,
    /// `quantity_milli` presente pero mal formado o fuera de 1..=100 000 000.
    Invalid,
}

impl WorkdaySaleItem {
    /// Cantidad en milésimas: `quantity_milli` (entero 1..=`QTY_MAX_MILLI`) si viene, si no
    /// `quantity × 1000`. Con `quantity_milli` y una `quantity` positiva que no lo
    /// acompaña (`quantity × 1000 ≠ quantity_milli`) la línea es ambigua y se rechaza.
    /// Un `quantity_milli` múltiplo de 1000 es una línea entera.
    pub(super) fn effective_milli(&self) -> Result<i64, QuantityProblem> {
        use crate::types::quantity::{QTY_MAX_MILLI, QTY_SCALE};
        match &self.quantity_milli {
            None | Some(Value::Null) => {
                if self.quantity > 0 {
                    Ok(i64::from(self.quantity) * QTY_SCALE)
                } else {
                    Err(QuantityProblem::Missing)
                }
            }
            Some(value) => {
                let milli = value
                    .as_i64()
                    .filter(|milli| (1..=QTY_MAX_MILLI).contains(milli))
                    .ok_or(QuantityProblem::Invalid)?;
                if self.quantity != 0 && i64::from(self.quantity) * QTY_SCALE != milli {
                    return Err(QuantityProblem::Invalid);
                }
                Ok(milli)
            }
        }
    }
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdaySalePayment {
    /// Ausente o `null` = sin método (cobro «Pagado»): se trata como efectivo no declarado.
    /// Un texto que no sea un método conocido sí invalida la venta.
    #[serde(default)]
    pub(super) method: Option<PaymentMethod>,
    pub(super) amount: i64,
    /// `false` = el vendedor no eligió método (cobro «Pagado»): se guarda como
    /// efectivo con `method_source = 'default'`. Ausente o ilegible = método elegido.
    #[serde(default, deserialize_with = "lenient_bool")]
    pub(super) declared: Option<bool>,
}

impl WorkdaySalePayment {
    /// Método con el que se guarda el pago (efectivo si no traía método).
    pub(super) fn stored_method(&self) -> PaymentMethod {
        self.method.unwrap_or(PaymentMethod::Cash)
    }

    /// Valor de `sale_payments.method_source` para este pago.
    pub(super) fn method_source(&self) -> &'static str {
        if self.declared == Some(false) || self.method.is_none() {
            "default"
        } else {
            "explicit"
        }
    }
}

impl WorkdaySale {
    /// Número local de la venta: el `local_id` del archivo o, en archivos viejos,
    /// el sufijo numérico del id (`sale-<jornada>-<n>`), igual que el relleno de
    /// la migración 076. `None` si no hay ninguno de los dos.
    pub(super) fn source_local_id(&self) -> Option<i64> {
        self.local_id.or_else(|| local_id_from_sale_id(&self.id))
    }
}

/// Sufijo numérico (1–15 dígitos, ≥ 1) de un id de venta del celular.
pub(super) fn local_id_from_sale_id(sale_id: &str) -> Option<i64> {
    let (_, tail) = sale_id.rsplit_once('-')?;
    if tail.is_empty() || tail.len() > 15 || !tail.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    tail.parse::<i64>().ok().filter(|number| *number >= 1)
}

fn lenient_local_id<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(value.as_i64().filter(|number| *number >= 1))
}

fn lenient_bool<'de, D>(deserializer: D) -> Result<Option<bool>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(value.as_bool())
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayEnvelope {
    pub(super) schema_version: i64,
    pub(super) export_id: String,
    pub(super) exported_at: String,
    pub(super) source: WorkdaySource,
    pub(super) worker: WorkdayWorker,
    #[serde(default)]
    pub(super) route: Option<WorkdayRoute>,
    pub(super) shift: WorkdayShift,
    #[serde(default)]
    pub(super) cash: Option<WorkdayCash>,
    pub(super) customers_registered: Vec<WorkdayCustomer>,
    pub(super) visits: Vec<WorkdayVisit>,
    pub(super) sales: Vec<Value>,
    #[serde(default)]
    pub(super) summary: Option<WorkdaySummary>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdaySource {
    pub(super) application: String,
    pub(super) device_id: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayWorker {
    pub(super) id: String,
    pub(super) name: String,
    #[serde(default)]
    pub(super) phone: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayRoute {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) stops: Vec<WorkdayStop>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayStop {
    pub(super) sequence: i64,
    pub(super) customer_key: String,
    pub(super) customer_name: String,
    #[serde(default)]
    pub(super) location: Option<GeoPoint>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayShift {
    pub(super) id: String,
    pub(super) opened_at: String,
    pub(super) closed_at: String,
    pub(super) timezone: String,
    pub(super) start_location: Option<GeoPoint>,
    pub(super) end_location: Option<GeoPoint>,
    #[serde(default)]
    pub(super) breaks: Vec<WorkdayBreak>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayBreak {
    pub(super) kind: String,
    pub(super) started_at: String,
    pub(super) ended_at: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayCash {
    pub(super) opening_amount: i64,
    pub(super) closing_expected: i64,
    pub(super) closing_counted: i64,
    pub(super) notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayCustomer {
    pub(super) key: String,
    pub(super) registered_at: String,
    pub(super) name: String,
    pub(super) document_type: Option<String>,
    pub(super) document_number: Option<String>,
    pub(super) phone: Option<String>,
    pub(super) email: Option<String>,
    pub(super) address: Option<String>,
    #[serde(default)]
    pub(super) city: Option<String>,
    /// Opcionales (celular nuevo): quien atiende, barrio/referencia y tipo de negocio.
    #[serde(default)]
    pub(super) contact_name: Option<String>,
    #[serde(default)]
    pub(super) neighborhood: Option<String>,
    #[serde(default)]
    pub(super) business_type: Option<String>,
    pub(super) location: Option<GeoPoint>,
    pub(super) created_by_worker_id: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdayVisit {
    pub(super) id: String,
    pub(super) sequence: i64,
    pub(super) planned_stop: Option<i64>,
    pub(super) customer_key: Option<String>,
    pub(super) customer_name: Option<String>,
    pub(super) arrived_at: String,
    pub(super) departed_at: Option<String>,
    pub(super) checkin_method: String,
    pub(super) location: Option<GeoPoint>,
    pub(super) outcome: String,
    pub(super) no_sale_reason: Option<String>,
    pub(super) notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct GeoPoint {
    pub(super) latitude: f64,
    pub(super) longitude: f64,
    #[serde(default)]
    pub(super) accuracy_meters: Option<f64>,
    #[serde(default)]
    pub(super) captured_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkdaySummary {
    pub(super) visits_count: i64,
    pub(super) sales_count: i64,
    pub(super) sales_total: i64,
}

pub(super) fn validate_workday_envelope(workday: &WorkdayEnvelope) -> Result<(), String> {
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
            ("contact_name", customer.contact_name.as_deref()),
            ("neighborhood", customer.neighborhood.as_deref()),
            ("business_type", customer.business_type.as_deref()),
        ] {
            // Ciudad vacía: dato que no se llenó; hay jornadas ya selladas que lo traen así.
            let value = value.filter(|text| field != "city" || !text.trim().is_empty());
            validate_optional_text(value, &format!("{path}.{field}"))?;
        }
        for (field, value) in [
            ("contact_name", customer.contact_name.as_deref()),
            ("neighborhood", customer.neighborhood.as_deref()),
            ("business_type", customer.business_type.as_deref()),
        ] {
            if value.is_some_and(|text| text.trim().chars().count() > 150) {
                return Err(format!("{path}.{field} supera 150 caracteres"));
            }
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

pub(super) fn known_customer_key(key: &str, registered: &HashSet<&str>) -> bool {
    registered.contains(key)
        || key.split_once(':').is_some_and(|(kind, number)| {
            (2..=5).contains(&kind.len())
                && kind.bytes().all(|byte| byte.is_ascii_uppercase())
                && !number.is_empty()
                && !number.chars().any(char::is_whitespace)
        })
}

pub(super) fn validate_non_empty(value: &str, path: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        Err(format!("{path} falta o no es válido"))
    } else {
        Ok(())
    }
}

pub(super) fn validate_optional_text(value: Option<&str>, path: &str) -> Result<(), String> {
    if value.is_some_and(|text| text.trim().is_empty()) {
        Err(format!("{path} debe ser texto no vacío o null"))
    } else {
        Ok(())
    }
}

pub(super) fn parse_iso(value: &str, path: &str) -> Result<DateTime<Utc>, String> {
    DateTime::parse_from_rfc3339(value)
        .map(|date| date.with_timezone(&Utc))
        .map_err(|_| format!("{path} no es una fecha ISO con zona horaria"))
}

pub(super) fn validate_iso(value: &str, path: &str) -> Result<(), String> {
    parse_iso(value, path).map(|_| ())
}

pub(super) fn validate_geo(point: Option<&GeoPoint>, path: &str) -> Result<(), String> {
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

#[cfg(test)]
mod quantity_tests {
    use super::*;
    use serde_json::json;

    fn item(value: Value) -> WorkdaySaleItem {
        let mut base = json!({
            "barcode": "770", "quantity": 1, "unit_price": 1000,
            "discount": 0, "tax": 0, "subtotal": 1000
        });
        for (key, field) in value.as_object().unwrap() {
            base[key] = field.clone();
        }
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn la_linea_entera_vieja_no_cambia() {
        assert_eq!(item(json!({"quantity": 3})).effective_milli(), Ok(3000));
        assert_eq!(item(json!({"quantity_milli": null})).effective_milli(), Ok(1000));
    }

    #[test]
    fn la_linea_fraccionaria_usa_el_centinela_cero() {
        assert_eq!(item(json!({"quantity": 0, "quantity_milli": 500})).effective_milli(), Ok(500));
        assert_eq!(item(json!({"quantity": 0, "quantity_milli": 100_000_000})).effective_milli(), Ok(100_000_000));
        assert_eq!(item(json!({"quantity": 0, "quantity_milli": 1})).effective_milli(), Ok(1));
    }

    #[test]
    fn un_multiplo_de_mil_es_una_linea_entera() {
        assert_eq!(item(json!({"quantity": 0, "quantity_milli": 2000})).effective_milli(), Ok(2000));
        assert_eq!(item(json!({"quantity": 2, "quantity_milli": 2000})).effective_milli(), Ok(2000));
    }

    #[test]
    fn sin_cantidad_valida_se_rechaza_con_el_motivo_historico() {
        assert_eq!(item(json!({"quantity": 0})).effective_milli(), Err(QuantityProblem::Missing));
        assert_eq!(item(json!({"quantity": -2})).effective_milli(), Err(QuantityProblem::Missing));
    }

    #[test]
    fn un_quantity_milli_mal_formado_nunca_se_ignora() {
        for bad in [json!(0), json!(-5), json!(100_000_001), json!(0.5), json!("500"), json!(true), json!([500])] {
            let line = item(json!({"quantity": 0, "quantity_milli": bad.clone()}));
            assert_eq!(line.effective_milli(), Err(QuantityProblem::Invalid), "{bad}");
        }
    }

    #[test]
    fn una_cantidad_entera_distinta_de_la_fraccion_es_ambigua() {
        assert_eq!(item(json!({"quantity": 1, "quantity_milli": 500})).effective_milli(), Err(QuantityProblem::Invalid));
    }
}
