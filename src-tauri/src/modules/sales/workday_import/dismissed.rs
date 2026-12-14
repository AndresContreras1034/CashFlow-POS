//! Ventas que ya se descartaron, reconocidas por id o por contenido: al
//! restaurar un respaldo y volver a cerrar, el celular les cambia el id.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{Postgres, Transaction};

/// Lo que no cambia entre dos cierres de la misma venta. Se lee del JSON sin
/// validar, para reconocer también las ventas dañadas.
#[derive(Debug, PartialEq, Eq)]
struct SaleContent {
    local_id: String,
    created_at: DateTime<Utc>,
    total: String,
    lines: Vec<[String; 4]>,
}

fn content(sale: &Value) -> Option<SaleContent> {
    let id = sale.get("id")?.as_str()?;
    let created_at = DateTime::parse_from_rfc3339(sale.get("created_at")?.as_str()?).ok()?;
    let mut lines: Vec<[String; 4]> = sale
        .get("items")?
        .as_array()?
        .iter()
        .map(|item| {
            ["barcode", "quantity", "unit_price", "discount"]
                .map(|key| item.get(key).map_or_else(String::new, Value::to_string))
        })
        .collect();
    if lines.is_empty() {
        return None;
    }
    lines.sort_unstable();
    Some(SaleContent {
        local_id: id.rsplit('-').next().unwrap_or(id).to_string(),
        created_at: created_at.with_timezone(&Utc),
        total: sale.get("total")?.to_string(),
        lines,
    })
}

#[derive(sqlx::FromRow)]
struct Dismissal {
    source_sale_id: String,
    export_id: String,
    reason: String,
    sale: Option<Value>,
}

pub(super) struct Dismissed(Vec<Dismissal>);

pub(super) struct Match<'a> {
    pub(super) reason: &'a str,
    /// Se reconoció por su contenido, con otro id.
    pub(super) by_content: bool,
}

impl Dismissed {
    pub(super) async fn load(
        tx: &mut Transaction<'_, Postgres>,
        device_id: &str,
    ) -> Result<Self, sqlx::Error> {
        sqlx::query_as(
            "SELECT d.source_sale_id, d.export_id, d.reason,
                    (SELECT item FROM jsonb_array_elements(i.payload -> 'sales') AS item
                     WHERE item ->> 'id' = d.source_sale_id LIMIT 1) AS sale
             FROM workday_sale_dismissals d
             JOIN workday_sales_imports i USING (device_id, export_id)
             WHERE d.device_id = $1",
        )
        .bind(device_id)
        .fetch_all(&mut **tx)
        .await
        .map(Self)
    }

    pub(super) fn find(&self, export_id: &str, sale: &Value) -> Option<Match<'_>> {
        let id = sale.get("id").and_then(Value::as_str).unwrap_or("[sin id]");
        if let Some(found) = self.0.iter().find(|item| item.source_sale_id == id) {
            return Some(Match {
                reason: &found.reason,
                by_content: false,
            });
        }
        let wanted = content(sale)?;
        self.0
            .iter()
            .filter(|item| item.export_id != export_id)
            .find(|item| item.sale.as_ref().and_then(content).as_ref() == Some(&wanted))
            .map(|found| Match {
                reason: &found.reason,
                by_content: true,
            })
    }
}
