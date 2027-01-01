//! Armado puro (sin base de datos) de la agenda: validación de un día,
//! archivo `agenda.json` que ve el celular y validación de resultados de entrega.

use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const MAX_ITEMS_PER_DAY: usize = 200;
pub const MAX_TEXT: usize = 300;
pub const MAX_RESULTS_PER_WORKDAY: usize = 500;
pub const MAX_NOTE: usize = 500;
/// Renglones por entrega que viajan; con más se avisa (`itemsTruncated`) y no se permite el parcial.
pub const MAX_DELIVERY_ITEMS: usize = 60;
/// Tamaño máximo de `agenda.json` antes de quitar detalle de pedidos (el celular rechaza > 512 KB).
pub const MAX_AGENDA_BYTES: usize = 400_000;
pub const REASONS: [&str; 5] = ["closed", "absent", "rejected", "no_stock", "other"];

// ───────────────────────── Un día de la plantilla ─────────────────────────

/// Lo que llega de la pantalla para un día (el orden de la lista es el orden del día).
#[derive(Debug, Clone, Deserialize)]
pub struct AgendaItemInput {
    pub id: Option<Uuid>,
    /// `visit` o `task`.
    pub kind: String,
    pub store_id: Option<i32>,
    pub text: Option<String>,
    #[serde(default = "yes")]
    pub active: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq)]
pub struct CleanItem {
    pub id: Uuid,
    pub kind: &'static str,
    pub store_id: Option<i32>,
    pub text: Option<String>,
    pub active: bool,
    pub position: i32,
}

/// Texto sin caracteres de control (salvo salto de línea y tabulador), recortado.
pub fn clean_text(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn validate_day(items: &[AgendaItemInput]) -> Result<Vec<CleanItem>, String> {
    if items.len() > MAX_ITEMS_PER_DAY {
        return Err(format!("Un día admite hasta {MAX_ITEMS_PER_DAY} elementos"));
    }
    let mut stores = HashSet::new();
    let mut ids = HashSet::new();
    let mut out = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let id = item.id.unwrap_or_else(Uuid::new_v4);
        if !ids.insert(id) {
            return Err("Un elemento aparece dos veces en el día".to_string());
        }
        let position = i32::try_from(index + 1).unwrap_or(i32::MAX);
        match item.kind.as_str() {
            "visit" => {
                let store = item.store_id.ok_or("Una visita necesita una tienda")?;
                if !stores.insert(store) {
                    return Err("Una tienda no puede estar dos veces el mismo día".to_string());
                }
                out.push(CleanItem { id, kind: "visit", store_id: Some(store), text: None, active: item.active, position });
            }
            "task" => {
                let text = clean_text(item.text.as_deref().unwrap_or_default());
                if text.is_empty() {
                    return Err("Un pendiente necesita texto".to_string());
                }
                if text.chars().count() > MAX_TEXT {
                    return Err(format!("Un pendiente admite hasta {MAX_TEXT} caracteres"));
                }
                out.push(CleanItem { id, kind: "task", store_id: None, text: Some(text), active: item.active, position });
            }
            _ => return Err("El tipo de elemento debe ser visita o pendiente".to_string()),
        }
    }
    Ok(out)
}

/// Copia de un día para pegarlo en otro: ids nuevos; con `skip_stores` omite visitas
/// a tiendas que el destino ya tiene.
pub fn copy_items(source: &[CleanItem], keep: &[CleanItem], skip_duplicates: bool) -> Vec<CleanItem> {
    let have: HashSet<i32> = keep.iter().filter_map(|i| i.store_id).collect();
    let mut out: Vec<CleanItem> = keep.to_vec();
    for item in source {
        if skip_duplicates && item.store_id.is_some_and(|s| have.contains(&s)) {
            continue;
        }
        out.push(CleanItem { id: Uuid::new_v4(), ..item.clone() });
    }
    for (i, item) in out.iter_mut().enumerate() {
        item.position = i32::try_from(i + 1).unwrap_or(i32::MAX);
    }
    out
}

// ───────────────────────── Archivo publicado ─────────────────────────

/// Un elemento de la plantilla, ya con el nombre de la tienda.
#[derive(Debug, Clone, PartialEq)]
pub struct TemplateEntry {
    pub id: Uuid,
    pub weekday: u8,
    pub kind: String,
    pub store_id: Option<i32>,
    pub store_name: Option<String>,
    pub text: Option<String>,
    pub position: i32,
}

/// Una entrega derivada (venta con día de entrega en una ruta del entregador).
#[derive(Debug, Clone, PartialEq)]
pub struct DeliveryEntry {
    pub sale_id: i32,
    pub weekday: u8,
    pub store_id: Option<i32>,
    pub store_name: Option<String>,
    pub sale_ref: String,
    /// Centavos por cobrar; `<= 0` no se publica.
    pub amount_due: i64,
    /// Fiado que se cobra al entregar.
    pub credit_id: Option<String>,
    /// Contacto y pedido (QOE-10); `None` = capacidad apagada o entrega lejana: no se escribe nada.
    pub detail: Option<DeliveryDetail>,
}

/// Un renglón del pedido tal como lo ve el entregador.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryItem {
    /// `sale_items.id` como texto: clave estable del renglón (la usa la entrega parcial).
    pub line_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product_id: Option<String>,
    pub name: String,
    /// Unidades enteras (hacia arriba, igual que `sale_items.quantity`).
    pub quantity: i64,
    /// Exacto en milésimas; solo si el renglón tiene fracción.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantity_milli: Option<i64>,
}

impl DeliveryItem {
    /// `milli` es `sale_items.quantity_milli` (siempre lleno: 082 lo rellena y un disparador lo mantiene).
    pub fn new(line_id: i32, product_id: Option<i32>, name: &str, milli: i64) -> Option<Self> {
        if milli <= 0 {
            return None;
        }
        let quantity = (milli + 999) / 1000;
        let name: String = name.trim().chars().take(120).collect();
        (!name.is_empty() && quantity <= 1_000_000).then(|| Self {
            line_id: line_id.to_string(),
            product_id: product_id.map(|p| p.to_string()),
            name,
            quantity,
            quantity_milli: (milli % 1000 != 0).then_some(milli),
        })
    }
}

/// Teléfono, dirección, coordenadas y renglones de una entrega (todo opcional).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DeliveryDetail {
    pub phone: Option<String>,
    pub address: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    /// `None` = sin detalle de renglones (entrega lejana o recortada).
    pub items: Option<Vec<DeliveryItem>>,
    /// El pedido tiene más renglones que [`MAX_DELIVERY_ITEMS`].
    pub items_truncated: bool,
    /// 0 = entrega de hoy, 1 = de mañana (no viaja): decide qué detalle se quita primero si el archivo crece.
    pub day_offset: u8,
}

impl DeliveryDetail {
    /// Deja solo lo publicable: teléfono 7–20 caracteres, dirección ≤ 200, coordenadas en rango y
    /// **ambas o ninguna**.
    pub fn clean(mut self) -> Self {
        self.phone = self.phone.map(|p| p.trim().to_string()).filter(|p| (7..=20).contains(&p.chars().count()));
        self.address = self
            .address
            .map(|a| a.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|a| !a.is_empty())
            .map(|a| a.chars().take(200).collect());
        let valid = matches!((self.latitude, self.longitude), (Some(la), Some(lo))
            if la.is_finite() && lo.is_finite() && (-90.0..=90.0).contains(&la) && (-180.0..=180.0).contains(&lo));
        if !valid {
            self.latitude = None;
            self.longitude = None;
        }
        if let Some(items) = self.items.as_mut() {
            if items.len() > MAX_DELIVERY_ITEMS {
                items.truncate(MAX_DELIVERY_ITEMS);
                self.items_truncated = true;
            }
        }
        self
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PublishedItem {
    pub id: String,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sale_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sale_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount_due: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit_id: Option<String>,
    // ── Detalle de entrega (QOE-10): solo con la capacidad `deliveryDetail`; ausente = igual que siempre.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latitude: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub longitude: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<DeliveryItem>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub items_truncated: bool,
    pub position: i32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgendaFile {
    pub version: u8,
    pub worker_id: String,
    pub role: &'static str,
    /// Rol de cada día (`"1"`..`"7"` → seller|deliverer|both). Solo con la capacidad `rolePerDay` y al
    /// menos una fila: ausente, el archivo queda igual que antes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub day_roles: Option<BTreeMap<String, &'static str>>,
    pub updated_at: String,
    pub weeks: BTreeMap<String, Vec<PublishedItem>>,
    /// Decisiones del administrador sobre las devoluciones que declaró este trabajador.
    /// Campo aditivo: sin decisiones no se escribe y el archivo queda igual que antes.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub return_validations: Vec<ReturnValidation>,
    /// Qué pasó con las ediciones de ventas que envió este trabajador (paso P3).
    /// Campo aditivo: sin ediciones no se escribe y el archivo queda igual que antes.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sale_edit_decisions: Vec<SaleEditDecision>,
    /// Qué pasó con los resultados de entrega que este trabajador envió y el PC no pudo guardar (H-05).
    /// Campo aditivo: sin rechazos no se escribe y el archivo queda igual que antes.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub delivery_result_states: Vec<DeliveryResultState>,
    /// Invitación del relé para vincularse solo (`{url, link_code}`). Solo con la capacidad
    /// `relayAutoLink` encendida, relé activo y celular sin vincular; ausente en cualquier otro caso.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay: Option<crate::modules::drive_sync::relay::auto::RelayLink>,
    /// Qué entiende este PC (`fiados`, `saleEdits`, …). Siempre se publica, también
    /// a trabajadores sin tareas: sin él, el celular lo da todo por apagado.
    pub capabilities: super::capabilities::Capabilities,
}

/// Una decisión sobre un informe de devolución (`returnReports[].id` del celular).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReturnValidation {
    pub report_id: String,
    /// `accepted`, `rejected` o `adjusted`.
    pub status: String,
    /// Unidades aceptadas en total (rechazada = 0).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted_qty: Option<i64>,
    /// Aceptado exacto en milésimas; solo si alguna línea tiene fracción (aditivo: el campo
    /// entero de arriba queda como piso).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted_qty_milli: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Cuándo decidió el administrador (RFC 3339, UTC).
    pub at: String,
    /// Unidades aceptadas por línea, solo cuando se ajustó.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<ReturnValidationItem>,
    /// Venta (número local del celular) a la que quedó atribuida. Solo con enlace `linked`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sale_local_id: Option<i64>,
    /// `pending` | `linked` | `mismatch` (ausente = `none`, sin venta).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// Ya existe la devolución de dinero (solo se escribe cuando es `true`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub money_returned: Option<bool>,
    /// De dónde viene la decisión: ausente = el administrador validó el informe;
    /// `import` = el PC rechazó el informe al recibir la jornada (H-10), `note` trae el motivo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}

/// Decisión del PC sobre una edición de venta (`saleEdits[].id` del celular).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SaleEditDecision {
    pub edit_id: String,
    /// `sales[].local_id` de la venta editada (la de ese mismo celular).
    pub sale_local_id: i64,
    pub revision: i32,
    /// `applied` | `en_revision` | `orphan` | `rejected` | `superseded`.
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Cuándo se decidió (o se recibió, si aún está pendiente); RFC 3339, UTC.
    pub at: String,
}

/// Estado de un resultado de entrega (`deliveryResults[].id` del celular) que el PC no pudo guardar.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryResultState {
    pub result_id: String,
    /// Venta del PC a la que apuntaba el resultado, si se pudo leer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sale_id: Option<i64>,
    /// `rejected` (el PC no lo guardó; `note` trae el motivo) o `resolved` (el administrador lo resolvió).
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Cuándo se recibió o se resolvió; RFC 3339, UTC.
    pub at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReturnValidationItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product_id: Option<String>,
    pub name: String,
    pub quantity: i32,
    pub accepted_qty: i32,
    /// Solo en líneas con fracción (declarado / aceptado exactos, en milésimas).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantity_milli: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accepted_qty_milli: Option<i64>,
}

/// Id estable de una entrega: la misma venta en el mismo día da siempre el mismo UUID
/// (así el archivo no cambia entre publicaciones y el celular reconoce la parada).
pub fn delivery_uuid(worker_id: &str, sale_id: i32, weekday: u8) -> Uuid {
    let digest = Sha256::digest(format!("agenda-delivery:{worker_id}:{sale_id}:{weekday}").as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes)
}

/// Entregas primero (por su orden de ruta) y después la plantilla; posiciones 1..n por día.
pub fn build_file(
    worker_id: &str,
    role: &'static str,
    updated_at: DateTime<Utc>,
    template: &[TemplateEntry],
    deliveries: &[DeliveryEntry],
) -> AgendaFile {
    let mut weeks: BTreeMap<String, Vec<PublishedItem>> =
        (1..=7).map(|d| (d.to_string(), Vec::new())).collect();
    for delivery in deliveries.iter().filter(|d| (1..=7).contains(&d.weekday)) {
        let list = weeks.entry(delivery.weekday.to_string()).or_default();
        list.push(PublishedItem {
            id: delivery_uuid(worker_id, delivery.sale_id, delivery.weekday).to_string(),
            kind: "delivery",
            store_id: delivery.store_id.map(|s| s.to_string()),
            store_name: delivery.store_name.clone(),
            text: None,
            sale_id: Some(delivery.sale_id.to_string()),
            sale_ref: Some(delivery.sale_ref.clone()),
            amount_due: (delivery.amount_due > 0).then_some(delivery.amount_due),
            credit_id: delivery.credit_id.clone().filter(|_| delivery.amount_due > 0),
            phone: delivery.detail.as_ref().and_then(|d| d.phone.clone()),
            address: delivery.detail.as_ref().and_then(|d| d.address.clone()),
            latitude: delivery.detail.as_ref().and_then(|d| d.latitude),
            longitude: delivery.detail.as_ref().and_then(|d| d.longitude),
            items: delivery.detail.as_ref().and_then(|d| d.items.clone()),
            items_truncated: delivery.detail.as_ref().is_some_and(|d| d.items_truncated),
            position: 0,
        });
    }
    let mut ordered: Vec<&TemplateEntry> = template.iter().filter(|t| (1..=7).contains(&t.weekday)).collect();
    ordered.sort_by_key(|t| (t.weekday, t.position, t.id));
    for entry in ordered {
        let visit = entry.kind == "visit";
        weeks.entry(entry.weekday.to_string()).or_default().push(PublishedItem {
            id: entry.id.to_string(),
            kind: if visit { "visit" } else { "task" },
            store_id: if visit { entry.store_id.map(|s| s.to_string()) } else { None },
            store_name: if visit { entry.store_name.clone() } else { None },
            text: if visit { None } else { entry.text.clone() },
            sale_id: None,
            sale_ref: None,
            amount_due: None,
            credit_id: None,
            phone: None,
            address: None,
            latitude: None,
            longitude: None,
            items: None,
            items_truncated: false,
            position: 0,
        });
    }
    for list in weeks.values_mut() {
        for (i, item) in list.iter_mut().enumerate() {
            item.position = i32::try_from(i + 1).unwrap_or(i32::MAX);
        }
    }
    AgendaFile {
        version: 1,
        worker_id: worker_id.to_string(),
        role,
        day_roles: None,
        updated_at: updated_at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        weeks,
        return_validations: Vec::new(),
        sale_edit_decisions: Vec::new(),
        delivery_result_states: Vec::new(),
        relay: None,
        capabilities: super::capabilities::current(),
    }
}

/// JSON del archivo y su huella (sin `updatedAt`, para que no cambie sin cambios reales).
pub fn render(file: &AgendaFile) -> (Vec<u8>, String) {
    let mut value = serde_json::to_value(file).unwrap_or(Value::Null);
    let bytes = serde_json::to_vec_pretty(&value).unwrap_or_default();
    if let Some(map) = value.as_object_mut() {
        map.remove("updatedAt");
    }
    (bytes, hex::encode(Sha256::digest(value.to_string().as_bytes())))
}

// ───────────────────────── Resultados de entrega ─────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct ValidResult {
    pub id: Uuid,
    pub sale_id: i32,
    pub status: &'static str,
    pub reason: Option<&'static str>,
    pub note: Option<String>,
    pub at: DateTime<Utc>,
    pub collected: Option<i64>,
    /// Entrega parcial (QOE-10): lo entregado por renglón. Solo con `status = delivered`.
    pub partial: Option<Vec<PartialLine>>,
}

/// Lo entregado de un renglón del pedido, en milésimas (1 unidad = 1000).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartialLine {
    pub line_id: i32,
    pub delivered_milli: i64,
}

fn parse_partial(obj: &serde_json::Map<String, Value>) -> Result<Option<Vec<PartialLine>>, String> {
    if obj.get("partial").and_then(Value::as_bool) != Some(true) {
        return Ok(None);
    }
    let invalid = || "Entrega parcial sin renglones válidos".to_string();
    let list = obj.get("items").and_then(Value::as_array).filter(|l| !l.is_empty() && l.len() <= MAX_DELIVERY_ITEMS).ok_or_else(invalid)?;
    let mut seen = HashSet::new();
    let mut lines = Vec::with_capacity(list.len());
    for raw in list {
        let line = raw.as_object().ok_or_else(invalid)?;
        let line_id = match line.get("lineId") {
            Some(Value::String(s)) => s.trim().parse::<i32>().ok(),
            Some(Value::Number(n)) => n.as_i64().and_then(|n| i32::try_from(n).ok()),
            _ => None,
        }
        .filter(|id| *id > 0)
        .ok_or_else(invalid)?;
        let delivered_milli = match line.get("deliveredMilli").filter(|v| !v.is_null()) {
            Some(v) => v.as_i64().filter(|n| (0..=1_000_000_000).contains(n)).ok_or_else(invalid)?,
            None => line
                .get("delivered")
                .and_then(Value::as_i64)
                .filter(|n| (0..=1_000_000).contains(n))
                .ok_or_else(invalid)?
                * 1000,
        };
        if !seen.insert(line_id) {
            return Err("Renglón repetido en la entrega parcial".to_string());
        }
        lines.push(PartialLine { line_id, delivered_milli });
    }
    Ok(Some(lines))
}

/// Lista opcional `deliveryResults` de la jornada. `None`: la jornada no la trae.
pub fn extract_results(payload: &Value) -> Result<Option<&Vec<Value>>, String> {
    let Some(field) = payload
        .get("deliveryResults")
        .or_else(|| payload.get("delivery_results"))
        .filter(|v| !v.is_null())
    else {
        return Ok(None);
    };
    field.as_array().map(Some).ok_or_else(|| "deliveryResults debe ser una lista".to_string())
}

pub fn validate_result(raw: &Value, now: DateTime<Utc>) -> Result<ValidResult, String> {
    let obj = raw.as_object().ok_or("El resultado no es un objeto")?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s.trim()).ok())
        .ok_or("El id del resultado no es un UUID válido")?;
    let sale_id = match obj.get("saleId").or_else(|| obj.get("sale_id")) {
        Some(Value::String(s)) => s.trim().parse::<i32>().ok(),
        Some(Value::Number(n)) => n.as_i64().and_then(|n| i32::try_from(n).ok()),
        _ => None,
    }
    .filter(|id| *id > 0)
    .ok_or("saleId no corresponde a una venta")?;
    let status = match obj.get("status").and_then(Value::as_str) {
        Some("delivered") => "delivered",
        Some("not_delivered") => "not_delivered",
        _ => return Err("status debe ser delivered o not_delivered".to_string()),
    };
    let reason = match obj.get("reason").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => {
            let text = v.as_str().ok_or("El motivo no es válido")?;
            let known: Option<&'static str> = REASONS.iter().copied().find(|known| *known == text);
            Some(known.ok_or("El motivo no es válido")?)
        }
    };
    let note = match obj.get("note").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => {
            let text = clean_text(v.as_str().ok_or("La nota debe ser texto")?);
            if text.chars().count() > MAX_NOTE {
                return Err(format!("La nota admite hasta {MAX_NOTE} caracteres"));
            }
            (!text.is_empty()).then_some(text)
        }
    };
    let at = obj
        .get("at")
        .and_then(Value::as_str)
        .and_then(|s| DateTime::parse_from_rfc3339(s.trim()).ok())
        .map(|d| d.with_timezone(&Utc))
        .ok_or("La fecha (at) no es válida")?;
    if at > now + Duration::days(1) {
        return Err("La fecha del resultado está en el futuro".to_string());
    }
    let collected = match obj.get("collected").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => {
            let n = v.as_i64().filter(|n| (0..=1_000_000_000_000).contains(n)).ok_or("collected debe ser un entero en centavos, sin negativos")?;
            Some(n)
        }
    };
    // Cobrar algo que no se entregó no tiene sentido: se descarta, no se rechaza el resultado.
    let (reason, collected) = if status == "delivered" { (None, collected) } else { (reason, None) };
    // Solo una entrega puede ser parcial; con «no entregado» se descarta (como `collected`).
    let partial = if status == "delivered" { parse_partial(obj)? } else { None };
    Ok(ValidResult { id, sale_id, status, reason, note, at, collected, partial })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn visit(store: i32) -> AgendaItemInput {
        AgendaItemInput { id: None, kind: "visit".into(), store_id: Some(store), text: None, active: true }
    }

    fn task(text: &str) -> AgendaItemInput {
        AgendaItemInput { id: None, kind: "task".into(), store_id: None, text: Some(text.into()), active: true }
    }

    #[test]
    fn el_dia_se_valida_y_numera() {
        let clean = validate_day(&[visit(5), task("  cobrar a X  "), visit(7)]).unwrap();
        assert_eq!(clean.iter().map(|i| i.position).collect::<Vec<_>>(), [1, 2, 3]);
        assert_eq!(clean[1].text.as_deref(), Some("cobrar a X"));
        assert!(validate_day(&[visit(5), visit(5)]).is_err());
        assert!(validate_day(&[task("   ")]).is_err());
        assert!(validate_day(&[AgendaItemInput { kind: "x".into(), ..task("a") }]).is_err());
        assert!(validate_day(&[AgendaItemInput { store_id: None, ..visit(1) }]).is_err());
    }

    #[test]
    fn copiar_un_dia_da_ids_nuevos_y_no_repite_tiendas() {
        let src = validate_day(&[visit(1), visit(2), task("a")]).unwrap();
        let dest = validate_day(&[visit(2)]).unwrap();
        let merged = copy_items(&src, &dest, true);
        assert_eq!(merged.len(), 3); // la 2 ya estaba
        assert_eq!(merged[0].id, dest[0].id);
        assert!(src.iter().all(|s| merged.iter().all(|m| m.id != s.id)));
        assert_eq!(merged.iter().map(|i| i.position).collect::<Vec<_>>(), [1, 2, 3]);
        let replaced = copy_items(&src, &[], true);
        assert_eq!(replaced.len(), 3);
    }

    fn entry(weekday: u8, kind: &str, store: Option<i32>, pos: i32) -> TemplateEntry {
        TemplateEntry {
            id: Uuid::new_v4(), weekday, kind: kind.into(), store_id: store,
            store_name: store.map(|s| format!("T{s}")),
            text: (kind == "task").then(|| "llevar muestras".to_string()), position: pos,
        }
    }

    #[test]
    fn el_archivo_tiene_siete_dias_entregas_primero_y_sin_datos_de_mas() {
        let at = "2026-12-22T10:00:00Z".parse().unwrap();
        let tpl = [entry(1, "visit", Some(4), 2), entry(1, "task", None, 1), entry(3, "visit", Some(4), 1)];
        let del = [DeliveryEntry { sale_id: 9, weekday: 1, store_id: Some(4), store_name: Some("T4".into()), sale_ref: "#9".into(), amount_due: 12_500, credit_id: None, detail: None },
                   DeliveryEntry { sale_id: 10, weekday: 2, store_id: None, store_name: None, sale_ref: "#10".into(), amount_due: 0, credit_id: None, detail: None }];
        let file = build_file("ana", "deliverer", at, &tpl, &del);
        assert_eq!(file.weeks.keys().cloned().collect::<Vec<_>>(), ["1", "2", "3", "4", "5", "6", "7"]);
        let monday = &file.weeks["1"];
        assert_eq!(monday.iter().map(|i| i.kind).collect::<Vec<_>>(), ["delivery", "task", "visit"]);
        assert_eq!(monday.iter().map(|i| i.position).collect::<Vec<_>>(), [1, 2, 3]);
        assert_eq!(monday[0].amount_due, Some(12_500));
        assert_eq!(file.weeks["2"][0].amount_due, None);
        let (bytes, _) = render(&file);
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(json["role"], "deliverer");
        assert_eq!(json["updatedAt"], "2026-12-22T10:00:00Z");
        assert_eq!(json["weeks"]["1"][0]["saleId"], "9");
        assert!(json["weeks"]["1"][1].get("storeId").is_none());
        // Un mismo cliente en dos días.
        assert_eq!(json["weeks"]["1"][2]["storeId"], "4");
        assert_eq!(json["weeks"]["3"][0]["storeId"], "4");
        let text = String::from_utf8(bytes).unwrap();
        for forbidden in ["salary", "cost", "sueldo", "payroll"] {
            assert!(!text.to_lowercase().contains(forbidden));
        }
    }

    #[test]
    fn la_huella_ignora_la_fecha_y_el_id_de_entrega_es_estable() {
        let a = build_file("ana", "seller", "2026-12-22T10:00:00Z".parse().unwrap(), &[], &[]);
        let b = build_file("ana", "seller", "2026-12-23T10:00:00Z".parse().unwrap(), &[], &[]);
        assert_eq!(render(&a).1, render(&b).1);
        assert_ne!(render(&a).0, render(&b).0);
        assert_eq!(delivery_uuid("ana", 9, 1), delivery_uuid("ana", 9, 1));
        assert_ne!(delivery_uuid("ana", 9, 1), delivery_uuid("ana", 9, 2));
        assert_eq!(delivery_uuid("ana", 9, 1).get_version_num(), 5);
    }

    fn now() -> DateTime<Utc> {
        "2026-12-22T12:00:00Z".parse().unwrap()
    }

    fn raw() -> Value {
        json!({ "id": Uuid::new_v4().to_string(), "saleId": "42", "status": "delivered",
                "at": "2026-12-22T10:00:00-05:00", "collected": 5000 })
    }

    #[test]
    fn resultado_valido_y_variantes() {
        let ok = validate_result(&raw(), now()).unwrap();
        assert_eq!((ok.sale_id, ok.status, ok.collected), (42, "delivered", Some(5000)));
        let mut not = raw();
        not["status"] = json!("not_delivered");
        not["reason"] = json!("closed");
        not["note"] = json!("  tienda cerrada \u{0007}");
        let v = validate_result(&not, now()).unwrap();
        assert_eq!((v.reason, v.note.as_deref(), v.collected), (Some("closed"), Some("tienda cerrada"), None));
        let mut numeric = raw();
        numeric["saleId"] = json!(42);
        assert_eq!(validate_result(&numeric, now()).unwrap().sale_id, 42);
    }

    #[test]
    fn resultados_invalidos() {
        let bad = |f: fn(&mut Value)| {
            let mut v = raw();
            f(&mut v);
            validate_result(&v, now()).is_err()
        };
        assert!(bad(|v| v["id"] = json!("no-uuid")));
        assert!(bad(|v| v["saleId"] = json!("abc")));
        assert!(bad(|v| v["saleId"] = json!("-3")));
        assert!(bad(|v| v["status"] = json!("maybe")));
        assert!(bad(|v| v["reason"] = json!("sueño")));
        assert!(bad(|v| v["at"] = json!("ayer")));
        assert!(bad(|v| v["at"] = json!("2027-12-22T10:00:00Z")));
        assert!(bad(|v| v["collected"] = json!(-1)));
        assert!(bad(|v| v["collected"] = json!(1.5)));
        assert!(bad(|v| v["note"] = json!("x".repeat(501))));
        assert!(validate_result(&json!("texto"), now()).is_err());
    }

    fn partial_raw() -> Value {
        let mut v = raw();
        v["partial"] = json!(true);
        v["items"] = json!([{ "lineId": "9911", "delivered": 2 }, { "lineId": 9912, "delivered": 0, "deliveredMilli": 1500 }]);
        v
    }

    #[test]
    fn la_entrega_parcial_se_lee_y_se_valida() {
        let ok = validate_result(&partial_raw(), now()).unwrap();
        assert_eq!(
            ok.partial,
            Some(vec![PartialLine { line_id: 9911, delivered_milli: 2000 }, PartialLine { line_id: 9912, delivered_milli: 1500 }]),
            "deliveredMilli manda sobre delivered"
        );
        // Sin `partial:true` los renglones se ignoran: es una entrega completa de siempre.
        let mut full = partial_raw();
        full["partial"] = json!(false);
        assert_eq!(validate_result(&full, now()).unwrap().partial, None);
        // No entregado: se descarta el parcial en vez de rechazar el resultado.
        let mut not = partial_raw();
        not["status"] = json!("not_delivered");
        assert_eq!(validate_result(&not, now()).unwrap().partial, None);
        let bad = |f: fn(&mut Value)| {
            let mut v = partial_raw();
            f(&mut v);
            validate_result(&v, now()).unwrap_err()
        };
        assert!(bad(|v| v["items"] = json!([])).contains("sin renglones válidos"));
        assert!(bad(|v| v.as_object_mut().unwrap().remove("items").map(|_| ()).unwrap()).contains("sin renglones válidos"));
        assert!(bad(|v| v["items"] = json!([{ "lineId": "x", "delivered": 1 }])).contains("sin renglones válidos"));
        assert!(bad(|v| v["items"] = json!([{ "lineId": "1", "delivered": -1 }])).contains("sin renglones válidos"));
        assert!(bad(|v| v["items"] = json!([{ "lineId": "1", "delivered": 1.5 }])).contains("sin renglones válidos"));
        assert!(bad(|v| v["items"] = json!([{ "lineId": "1", "delivered": 1 }, { "lineId": 1, "delivered": 2 }])).contains("repetido"));
        let many: Vec<Value> = (1..=61).map(|i| json!({ "lineId": i.to_string(), "delivered": 0 })).collect();
        let mut over = partial_raw();
        over["items"] = Value::Array(many);
        assert!(validate_result(&over, now()).is_err());
    }

    #[test]
    fn el_detalle_se_limpia_y_solo_se_escribe_lo_valido() {
        let item = |n: i32| DeliveryItem::new(n, Some(7), "Arroz", 3000).unwrap();
        let detail = DeliveryDetail {
            phone: Some("123".into()),
            address: Some("  Calle 1  # 2-01,   Centro ".into()),
            latitude: Some(4.6),
            longitude: None,
            items: Some((1..=61).map(item).collect()),
            items_truncated: false,
            day_offset: 0,
        }
        .clean();
        assert_eq!(detail.phone, None, "teléfono corto no se publica");
        assert_eq!(detail.address.as_deref(), Some("Calle 1 # 2-01, Centro"));
        assert_eq!((detail.latitude, detail.longitude), (None, None), "coordenadas a medias no se publican");
        assert_eq!(detail.items.as_ref().map(Vec::len), Some(60));
        assert!(detail.items_truncated);
        let both = DeliveryDetail { latitude: Some(4.6), longitude: Some(-74.1), ..Default::default() }.clean();
        assert_eq!((both.latitude, both.longitude), (Some(4.6), Some(-74.1)));
        assert_eq!(DeliveryDetail { latitude: Some(95.0), longitude: Some(0.0), ..Default::default() }.clean().latitude, None);
    }

    #[test]
    fn un_renglon_trae_unidades_enteras_y_milesimas_solo_si_hay_fraccion() {
        let whole = DeliveryItem::new(1, None, " Arroz ", 3000).unwrap();
        assert_eq!((whole.quantity, whole.quantity_milli, whole.name.as_str()), (3, None, "Arroz"));
        let frac = DeliveryItem::new(2, Some(5), "Aceite", 2500).unwrap();
        assert_eq!((frac.quantity, frac.quantity_milli), (3, Some(2500)), "la cantidad entera sube, como sale en la venta");
        assert!(DeliveryItem::new(3, None, "Algo", 0).is_none());
        assert!(DeliveryItem::new(4, None, "   ", 1000).is_none());
    }

    #[test]
    fn sin_detalle_el_archivo_no_cambia_y_con_detalle_viaja_en_la_entrega() {
        let at = "2026-12-22T10:00:00Z".parse().unwrap();
        let plain = DeliveryEntry { sale_id: 9, weekday: 1, store_id: Some(4), store_name: Some("T4".into()), sale_ref: "#9".into(), amount_due: 100, credit_id: None, detail: None };
        let text = String::from_utf8(render(&build_file("ana", "deliverer", at, &[], std::slice::from_ref(&plain))).0).unwrap();
        for key in ["phone", "address", "latitude", "longitude", "items", "itemsTruncated"] {
            assert!(!text.contains(key), "{key} no debe aparecer sin detalle");
        }
        let detail = DeliveryDetail {
            phone: Some("3000000001".into()),
            address: Some("Calle 1".into()),
            latitude: Some(4.60971),
            longitude: Some(-74.08175),
            items: Some(vec![DeliveryItem::new(9911, Some(47), "Arroz", 3000).unwrap(), DeliveryItem::new(9912, None, "Aceite", 2500).unwrap()]),
            items_truncated: false,
            day_offset: 0,
        }
        .clean();
        let with = DeliveryEntry { detail: Some(detail), ..plain };
        let json: Value = serde_json::from_slice(&render(&build_file("ana", "deliverer", at, &[], &[with])).0).unwrap();
        let entry = &json["weeks"]["1"][0];
        assert_eq!(entry["phone"], "3000000001");
        assert_eq!(entry["latitude"], 4.60971);
        assert_eq!(entry["items"][0], json!({ "lineId": "9911", "productId": "47", "name": "Arroz", "quantity": 3 }));
        assert_eq!(entry["items"][1], json!({ "lineId": "9912", "name": "Aceite", "quantity": 3, "quantityMilli": 2500 }));
    }

    #[test]
    fn el_campo_es_opcional() {
        assert_eq!(extract_results(&json!({})).unwrap(), None);
        assert_eq!(extract_results(&json!({"deliveryResults": null})).unwrap(), None);
        assert!(extract_results(&json!({"deliveryResults": 3})).is_err());
        assert_eq!(extract_results(&json!({"deliveryResults": []})).unwrap().map(Vec::len), Some(0));
    }
}
