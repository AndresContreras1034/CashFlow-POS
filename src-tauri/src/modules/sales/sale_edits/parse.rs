//! Lectura y validación de un elemento de `saleEdits[]`. Un elemento inválido no frena la
//! jornada: se rechaza con motivo (y, si trae un `id` utilizable, queda registrado).

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;

use crate::modules::fiados::service::MAX_AMOUNT;

pub const MAX_PER_WORKDAY: usize = 100;
const MAX_ID: usize = 100;
pub const MAX_NOTE: usize = 300;
pub const REASONS: [&str; 4] = ["error", "discount", "payment", "other"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCredit {
    pub id: String,
    pub amount: i64,
    pub due_date: Option<NaiveDate>,
    pub note: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedEdit {
    pub id: String,
    pub local_id: i64,
    pub revision: i32,
    pub edited_at: DateTime<Utc>,
    pub reason: String,
    pub note: Option<String>,
    pub sale_created_at: Option<DateTime<Utc>>,
    pub sale_total: Option<i64>,
    /// La venta completa, nueva (`sale`): se valida al aplicarla.
    pub sale: Value,
    pub credit: Option<ParsedCredit>,
}

/// Lo poco que se pudo leer de un elemento inválido.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invalid {
    pub id: Option<String>,
    pub local_id: Option<i64>,
    pub revision: Option<i32>,
    pub reason: String,
}

fn clean_text(value: Option<&Value>, label: &str, max: usize) -> Result<Option<String>, String> {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return Ok(None);
    };
    let text = value.as_str().ok_or_else(|| format!("{label} debe ser texto"))?.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().count() > max {
        return Err(format!("{label} admite hasta {max} caracteres"));
    }
    if text.contains(['<', '>']) || text.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Err(format!("{label} trae caracteres no permitidos"));
    }
    Ok(Some(text.to_string()))
}

/// Texto libre (notas): se sanea y se corta, nunca se rechaza (D-01).
fn free_text(value: Option<&Value>, label: &str, max: usize) -> Result<Option<String>, String> {
    match value.filter(|value| !value.is_null()) {
        None => Ok(None),
        Some(Value::String(text)) => Ok(crate::modules::free_text::clean(text, max)),
        Some(_) => Err(format!("{label} debe ser texto")),
    }
}

fn parse_credit(raw: &Value) -> Result<Option<ParsedCredit>, String> {
    if raw.is_null() {
        return Ok(None);
    }
    if !raw.is_object() {
        return Err("credit debe ser un objeto o null".to_string());
    }
    let id = clean_text(raw.get("id"), "credit.id", MAX_ID)?
        .ok_or_else(|| "credit.id falta".to_string())?;
    let amount = raw
        .get("amount")
        .and_then(Value::as_i64)
        .ok_or_else(|| "credit.amount debe ser un entero".to_string())?;
    if amount == 0 {
        // Un fiado en cero es «sin fiado».
        return Ok(None);
    }
    if !(1..=MAX_AMOUNT).contains(&amount) {
        return Err(format!("credit.amount debe estar entre 1 y {MAX_AMOUNT}"));
    }
    // Un vencimiento ilegible se ignora (D-03): nunca invalida la edición. El anterior a la venta lo descarta `apply`.
    let due_date = clean_text(raw.get("dueDate").or_else(|| raw.get("due_date")), "credit.dueDate", 10)
        .ok()
        .flatten()
        .and_then(|text| NaiveDate::parse_from_str(&text, "%Y-%m-%d").ok());
    Ok(Some(ParsedCredit {
        id,
        amount,
        due_date,
        note: free_text(raw.get("note"), "credit.note", 500)?,
    }))
}

pub fn parse_edit(raw: &Value) -> Result<ParsedEdit, Invalid> {
    let id = raw
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty() && id.chars().count() <= MAX_ID)
        .map(str::to_string);
    let local_id = raw.get("localId").and_then(Value::as_i64).filter(|n| *n >= 1);
    let revision = raw
        .get("revision")
        .and_then(Value::as_i64)
        .filter(|n| (1..=10_000).contains(n))
        .and_then(|n| i32::try_from(n).ok());
    let invalid = |reason: &str| Invalid {
        id: id.clone(),
        local_id,
        revision,
        reason: reason.to_string(),
    };
    if !raw.is_object() {
        return Err(invalid("La edición no es un objeto"));
    }
    let Some(id_value) = id.clone() else {
        return Err(invalid("id falta o no es válido"));
    };
    let Some(local) = local_id else {
        return Err(invalid("localId debe ser un entero ≥ 1"));
    };
    let Some(rev) = revision else {
        return Err(invalid("revision debe ser un entero ≥ 1"));
    };
    let edited_at = raw
        .get("editedAt")
        .and_then(Value::as_str)
        .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
        .map(|date| date.with_timezone(&Utc))
        .ok_or_else(|| invalid("editedAt debe ser una fecha y hora RFC 3339"))?;
    let reason = raw
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|reason| REASONS.contains(reason))
        .ok_or_else(|| invalid("reason debe ser error, discount, payment u other"))?
        .to_string();
    let note = free_text(raw.get("note"), "note", MAX_NOTE).map_err(|text| invalid(&text))?;
    let sale = raw
        .get("sale")
        .filter(|sale| sale.is_object())
        .cloned()
        .ok_or_else(|| invalid("sale falta o no es un objeto"))?;
    let credit = parse_credit(raw.get("credit").unwrap_or(&Value::Null)).map_err(|text| invalid(&text))?;
    // Coherencia (opcional): un valor ilegible se ignora, nunca invalida la edición.
    let sale_created_at = raw
        .get("saleCreatedAt")
        .and_then(Value::as_str)
        .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
        .map(|date| date.with_timezone(&Utc));
    let sale_total = raw.get("saleTotal").and_then(Value::as_i64).filter(|n| *n >= 0);
    Ok(ParsedEdit {
        id: id_value,
        local_id: local,
        revision: rev,
        edited_at,
        reason,
        note,
        sale_created_at,
        sale_total,
        sale,
        credit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn good() -> Value {
        json!({
            "id": "e1", "localId": 118, "baseRevision": 0, "revision": 1,
            "editedAt": "2026-12-23T08:15:00-05:00", "reason": "error", "note": "Eran 4",
            "saleCreatedAt": "2026-12-22T09:41:07-05:00", "saleTotal": 1000,
            "sale": { "total": 10 }, "credit": null
        })
    }

    #[test]
    fn reads_a_good_edit() {
        let edit = parse_edit(&good()).unwrap();
        assert_eq!((edit.id.as_str(), edit.local_id, edit.revision), ("e1", 118, 1));
        assert_eq!(edit.sale_total, Some(1000));
        assert!(edit.credit.is_none());
    }

    #[test]
    fn unreadable_coherence_fields_are_ignored() {
        let mut raw = good();
        raw["saleCreatedAt"] = json!("ayer");
        raw["saleTotal"] = json!("mucho");
        let edit = parse_edit(&raw).unwrap();
        assert_eq!((edit.sale_created_at, edit.sale_total), (None, None));
    }

    #[test]
    fn bad_elements_explain_why() {
        let mut raw = good();
        raw["revision"] = json!(0);
        assert!(parse_edit(&raw).unwrap_err().reason.contains("revision"));
        let mut raw = good();
        raw["reason"] = json!("capricho");
        assert_eq!(parse_edit(&raw).unwrap_err().id.as_deref(), Some("e1"));
        let mut raw = good();
        raw["credit"] = json!({ "id": "c1", "amount": -5 });
        assert!(parse_edit(&raw).unwrap_err().reason.contains("credit.amount"));
        assert!(parse_edit(&json!("x")).is_err());
    }

    #[test]
    fn zero_credit_means_no_credit() {
        let mut raw = good();
        raw["credit"] = json!({ "id": "c1", "amount": 0 });
        assert!(parse_edit(&raw).unwrap().credit.is_none());
    }
}
