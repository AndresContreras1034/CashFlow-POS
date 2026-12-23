//! «Antes → ahora» de una edición, en un formato que la pantalla pinta tal cual.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapItem {
    pub barcode: String,
    pub name: String,
    pub quantity: i64,
    pub unit_price: i64,
    pub discount: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    pub total: i64,
    pub discount: i64,
    pub notes: Option<String>,
    /// Parte pagada ahora.
    pub paid: i64,
    /// Parte fiada.
    pub credit: i64,
    pub items: Vec<SnapItem>,
}

impl Snapshot {
    /// Une las líneas del mismo producto (suma cantidades y descuentos).
    pub fn merged(mut self) -> Self {
        let mut merged: Vec<SnapItem> = Vec::new();
        for item in self.items.drain(..) {
            match merged.iter_mut().find(|known| known.barcode == item.barcode) {
                Some(known) => {
                    known.quantity += item.quantity;
                    known.discount += item.discount;
                }
                None => merged.push(item),
            }
        }
        self.items = merged;
        self
    }

    /// Lee un `previous` del celular (`SaleStateSnapshot`); `None` si no tiene la forma esperada.
    pub fn from_phone(value: &Value) -> Option<Self> {
        let items = value
            .get("items")?
            .as_array()?
            .iter()
            .filter_map(|item| {
                Some(SnapItem {
                    barcode: item.get("barcode")?.as_str()?.to_string(),
                    name: item.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                    quantity: item.get("quantity")?.as_i64()?,
                    unit_price: item.get("unit_price").and_then(Value::as_i64).unwrap_or(0),
                    discount: item.get("discount").and_then(Value::as_i64).unwrap_or(0),
                })
            })
            .collect();
        Some(
            Self {
                total: value.get("total")?.as_i64()?,
                discount: value.get("discount").and_then(Value::as_i64).unwrap_or(0),
                notes: value
                    .get("notes")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .filter(|note| !note.trim().is_empty()),
                paid: value.get("paid").and_then(Value::as_i64).unwrap_or(0),
                credit: value.get("credit").and_then(Value::as_i64).unwrap_or(0),
                items,
            }
            .merged(),
        )
    }
}

fn label(item: &SnapItem) -> String {
    if item.name.trim().is_empty() {
        item.barcode.clone()
    } else {
        item.name.clone()
    }
}

/// Qué cambió. Solo aparecen los campos que cambian:
/// `{ "items": [{barcode,name,kind,before,after}], "fields": {total:{before,after},…}, "summary": [texto] }`.
pub fn diff(before: &Snapshot, after: &Snapshot) -> Value {
    let mut items = Vec::new();
    let mut summary = Vec::new();
    for old in &before.items {
        match after.items.iter().find(|new| new.barcode == old.barcode) {
            None => {
                summary.push(format!("{}: se quitó ({} uds)", label(old), old.quantity));
                items.push(json!({
                    "barcode": old.barcode, "name": label(old), "kind": "removed",
                    "before": { "quantity": old.quantity, "unit_price": old.unit_price, "discount": old.discount },
                    "after": null
                }));
            }
            Some(new) => {
                if (new.quantity, new.unit_price, new.discount) != (old.quantity, old.unit_price, old.discount) {
                    if new.quantity != old.quantity {
                        summary.push(format!("{}: {} → {} uds", label(old), old.quantity, new.quantity));
                    } else {
                        summary.push(format!("{}: cambió el descuento o el precio", label(old)));
                    }
                    items.push(json!({
                        "barcode": old.barcode, "name": label(old), "kind": "changed",
                        "before": { "quantity": old.quantity, "unit_price": old.unit_price, "discount": old.discount },
                        "after": { "quantity": new.quantity, "unit_price": new.unit_price, "discount": new.discount }
                    }));
                }
            }
        }
    }
    for new in &after.items {
        if !before.items.iter().any(|old| old.barcode == new.barcode) {
            summary.push(format!("{}: se añadió ({} uds)", label(new), new.quantity));
            items.push(json!({
                "barcode": new.barcode, "name": label(new), "kind": "added",
                "before": null,
                "after": { "quantity": new.quantity, "unit_price": new.unit_price, "discount": new.discount }
            }));
        }
    }
    let mut fields = serde_json::Map::new();
    let mut scalar = |key: &str, old: i64, new: i64, text: &str| {
        if old != new {
            fields.insert(key.to_string(), json!({ "before": old, "after": new }));
            summary.push(format!("{text} cambió"));
        }
    };
    scalar("total", before.total, after.total, "El total");
    scalar("discount", before.discount, after.discount, "El descuento");
    scalar("paid", before.paid, after.paid, "Lo pagado");
    scalar("credit", before.credit, after.credit, "El fiado");
    if before.notes != after.notes {
        fields.insert("notes".to_string(), json!({ "before": before.notes, "after": after.notes }));
        summary.push("Las notas cambiaron".to_string());
    }
    json!({ "items": items, "fields": fields, "summary": summary })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(code: &str, qty: i64) -> SnapItem {
        SnapItem { barcode: code.into(), name: code.into(), quantity: qty, unit_price: 100, discount: 0 }
    }

    fn snap(items: Vec<SnapItem>, total: i64) -> Snapshot {
        Snapshot { total, discount: 0, notes: None, paid: total, credit: 0, items }
    }

    #[test]
    fn reports_changed_added_removed_and_totals() {
        let before = snap(vec![item("A", 6), item("B", 1)], 700);
        let after = snap(vec![item("A", 4), item("C", 2)], 600);
        let changes = diff(&before, &after);
        let kinds: Vec<&str> = changes["items"].as_array().unwrap().iter().map(|i| i["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["changed", "removed", "added"]);
        assert_eq!(changes["fields"]["total"]["after"], 600);
        assert_eq!(changes["fields"]["paid"]["before"], 700);
        assert!(changes["summary"][0].as_str().unwrap().contains("6 → 4"));
    }

    #[test]
    fn identical_states_produce_nothing() {
        let state = snap(vec![item("A", 6)], 600);
        let changes = diff(&state, &state.clone());
        assert!(changes["items"].as_array().unwrap().is_empty());
        assert!(changes["summary"].as_array().unwrap().is_empty());
    }

    #[test]
    fn merges_repeated_products() {
        let merged = snap(vec![item("A", 2), item("A", 3)], 500).merged();
        assert_eq!(merged.items.len(), 1);
        assert_eq!(merged.items[0].quantity, 5);
    }
}
