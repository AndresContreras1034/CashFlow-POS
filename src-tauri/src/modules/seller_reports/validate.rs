//! Validación pura de un informe de devolución recibido del celular.

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;
use uuid::Uuid;

pub const REASONS: [&str; 5] = ["damaged", "expired", "order_error", "store_closed", "other"];
/// Informes por jornada y productos por informe: topes para no recibir basura.
pub const MAX_REPORTS_PER_WORKDAY: usize = 200;
pub const MAX_ITEMS: usize = 100;
pub const MAX_QUANTITY: i64 = 10_000;
pub const MAX_NOTE: usize = 500;
pub const MAX_STORE_NAME: usize = 150;
pub const MAX_PRODUCT_NAME: usize = 150;
pub const MAX_ID: usize = 100;

#[derive(Debug, Clone, PartialEq)]
pub struct ValidItem {
    pub product_id: Option<String>,
    pub name: String,
    pub quantity: i32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidReport {
    pub report_id: Uuid,
    pub created_at: DateTime<Utc>,
    pub report_date: NaiveDate,
    pub store_id: Option<String>,
    pub store_name: String,
    pub reason: String,
    pub note: Option<String>,
    pub items: Vec<ValidItem>,
}

/// Fuente de los informes dentro de la jornada. `None` = la jornada no trae el
/// campo (se importa igual que siempre). Acepta `returnReports` (contrato del
/// celular) y `return_reports` por tolerancia con el resto del archivo.
pub fn extract_reports(payload: &Value) -> Result<Option<&Vec<Value>>, String> {
    let Some(field) = payload
        .get("returnReports")
        .or_else(|| payload.get("return_reports"))
        .filter(|value| !value.is_null())
    else {
        return Ok(None);
    };
    field
        .as_array()
        .map(Some)
        .ok_or_else(|| "returnReports debe ser una lista".to_string())
}

fn pick<'a>(object: &'a Value, names: &[&str]) -> Option<&'a Value> {
    names
        .iter()
        .find_map(|name| object.get(*name).filter(|value| !value.is_null()))
}

/// Texto sin HTML ni caracteres de control (salvo saltos de línea y tabulador).
fn clean(value: &str, label: &str, max: usize, required: bool) -> Result<Option<String>, String> {
    let text = value.trim();
    if text.is_empty() {
        return if required {
            Err(format!("{label} es obligatorio"))
        } else {
            Ok(None)
        };
    }
    if text.chars().count() > max {
        return Err(format!("{label} admite hasta {max} caracteres"));
    }
    if text.contains(['<', '>']) {
        return Err(format!("{label} no puede llevar etiquetas HTML"));
    }
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err(format!("{label} tiene caracteres no permitidos"));
    }
    Ok(Some(text.to_string()))
}

fn text_field(
    object: &Value,
    names: &[&str],
    label: &str,
    max: usize,
    required: bool,
) -> Result<Option<String>, String> {
    match pick(object, names) {
        None if required => Err(format!("{label} es obligatorio")),
        None => Ok(None),
        Some(Value::String(text)) => clean(text, label, max, required),
        Some(_) => Err(format!("{label} debe ser texto")),
    }
}

pub fn validate_report(raw: &Value) -> Result<ValidReport, String> {
    if !raw.is_object() {
        return Err("El informe no es un objeto".to_string());
    }
    let id_text = text_field(raw, &["id"], "id", 36, true)?.unwrap_or_default();
    let report_id = Uuid::parse_str(&id_text).map_err(|_| "id no es un UUID válido".to_string())?;

    let created =
        text_field(raw, &["createdAt", "created_at"], "createdAt", 40, true)?.unwrap_or_default();
    let created_at = DateTime::parse_from_rfc3339(&created)
        .map_err(|_| "createdAt no es una fecha ISO 8601 válida".to_string())?
        .with_timezone(&Utc);
    let date = text_field(raw, &["reportDate", "report_date"], "reportDate", 10, true)?
        .unwrap_or_default();
    let report_date = NaiveDate::parse_from_str(&date, "%Y-%m-%d")
        .map_err(|_| "reportDate debe ser AAAA-MM-DD".to_string())?;

    let store_id = text_field(raw, &["storeId", "store_id"], "storeId", MAX_ID, false)?;
    let store_name = text_field(
        raw,
        &["storeName", "store_name"],
        "storeName",
        MAX_STORE_NAME,
        true,
    )?
    .unwrap_or_default();

    let reason = text_field(raw, &["reason"], "reason", 20, true)?.unwrap_or_default();
    if !REASONS.contains(&reason.as_str()) {
        return Err(format!("El motivo «{reason}» no es válido"));
    }
    let note = text_field(raw, &["note"], "note", MAX_NOTE, false)?;
    if reason == "other" && note.is_none() {
        return Err("La nota es obligatoria cuando el motivo es «other»".to_string());
    }

    let items_raw = pick(raw, &["items"])
        .and_then(Value::as_array)
        .ok_or_else(|| "items debe ser una lista".to_string())?;
    if items_raw.is_empty() {
        return Err("El informe necesita al menos un producto".to_string());
    }
    if items_raw.len() > MAX_ITEMS {
        return Err(format!("El informe admite hasta {MAX_ITEMS} productos"));
    }
    let mut items = Vec::with_capacity(items_raw.len());
    for (index, item) in items_raw.iter().enumerate() {
        if !item.is_object() {
            return Err(format!("items[{index}] no es un objeto"));
        }
        let path = format!("items[{index}]");
        let name = text_field(
            item,
            &["name"],
            &format!("{path}.name"),
            MAX_PRODUCT_NAME,
            true,
        )?
        .unwrap_or_default();
        let product_id = text_field(
            item,
            &["productId", "product_id"],
            &format!("{path}.productId"),
            MAX_ID,
            false,
        )?;
        let quantity = pick(item, &["quantity"])
            .and_then(Value::as_i64)
            .filter(|quantity| (1..=MAX_QUANTITY).contains(quantity))
            .ok_or_else(|| {
                format!("{path}.quantity debe ser un entero entre 1 y {MAX_QUANTITY}")
            })?;
        items.push(ValidItem {
            product_id,
            name,
            quantity: quantity as i32,
        });
    }
    Ok(ValidReport {
        report_id,
        created_at,
        report_date,
        store_id,
        store_name,
        reason,
        note,
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn good() -> Value {
        json!({
            "id": "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11",
            "createdAt": "2026-12-22T10:00:00-05:00",
            "reportDate": "2026-12-22",
            "storeId": "TDA:5",
            "storeName": "Tienda La Esquina",
            "reason": "damaged",
            "note": "Llegaron rotas",
            "items": [{ "productId": "7700000000043", "name": "Gomitas 80 g", "quantity": 3 }]
        })
    }

    #[test]
    fn accepts_the_agreed_shape() {
        let report = validate_report(&good()).unwrap();
        assert_eq!(report.items[0].quantity, 3);
        assert_eq!(report.store_id.as_deref(), Some("TDA:5"));
    }

    #[test]
    fn optional_fields_may_be_missing() {
        let mut value = good();
        value.as_object_mut().unwrap().remove("storeId");
        value.as_object_mut().unwrap().remove("note");
        value["items"][0]
            .as_object_mut()
            .unwrap()
            .remove("productId");
        assert!(validate_report(&value).is_ok());
    }

    #[test]
    fn rejects_bad_data() {
        let cases: Vec<(&str, Value)> = vec![
            ("id", json!("no-uuid")),
            ("createdAt", json!("ayer")),
            ("reportDate", json!("22/12/2026")),
            ("reason", json!("robo")),
            ("storeName", json!("  ")),
            ("note", json!("<b>hola</b>")),
            ("items", json!([])),
            ("items", json!([{ "name": "x", "quantity": 0 }])),
            ("items", json!([{ "name": "x", "quantity": 1.5 }])),
            ("items", json!([{ "name": "x", "quantity": 10001 }])),
            ("items", json!([{ "name": "x", "quantity": "2" }])),
            ("items", json!([{ "name": "", "quantity": 2 }])),
            ("note", json!("x".repeat(501))),
        ];
        for (field, value) in cases {
            let mut report = good();
            report[field] = value.clone();
            assert!(validate_report(&report).is_err(), "{field}={value}");
        }
    }

    #[test]
    fn other_reason_needs_a_note() {
        let mut report = good();
        report["reason"] = json!("other");
        report["note"] = json!("  ");
        assert!(validate_report(&report).unwrap_err().contains("nota"));
        report["note"] = json!("Cerrado por duelo");
        assert!(validate_report(&report).is_ok());
    }

    #[test]
    fn source_is_optional_and_must_be_a_list() {
        assert!(extract_reports(&json!({})).unwrap().is_none());
        assert!(extract_reports(&json!({ "returnReports": null }))
            .unwrap()
            .is_none());
        assert!(extract_reports(&json!({ "returnReports": {} })).is_err());
        assert_eq!(
            extract_reports(&json!({ "returnReports": [1] }))
                .unwrap()
                .unwrap()
                .len(),
            1
        );
    }
}
