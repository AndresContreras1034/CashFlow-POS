use std::collections::{HashMap, HashSet};

use calamine::{open_workbook, Data, DataType, Reader, Xlsx};
use serde_json::{json, Map, Value as JsonValue};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};
use crate::modules::inventory::dto::{ImportRowResult, ImportSummaryDto};
use crate::modules::inventory::export::{
    CAJA_HEADER, IMPORT_HEADERS, PROVEEDOR_HEADER, VARIANT_ID_HEADER,
};
use crate::types::quantity::{parse_qty, QtyError, QTY_SCALE};

/// Máximo de filas que se devuelven a la interfaz (errores y omitidas primero).
/// Devolver 20.000 filas congelaba React al renderizar la tabla.
const MAX_RESULT_ROWS: usize = 500;

/// Filas por sentencia INSERT ... UNNEST.
const BATCH_SIZE: usize = 5_000;

// ============================================================
// PARSEO DEL ARCHIVO
// ============================================================

struct ParsedRow {
    row_number: usize,
    product_name: String,
    brand: Option<String>,
    category_name: String,
    description: Option<String>,
    sku: Option<String>,
    barcode: Option<String>,
    price: i64,
    cost: i64,
    /// Existencias en milésimas (1 unidad = 1000). Entero × 1000 si la variante no es «Caja».
    stock_milli: i64,
    stock_min: i32,
    attributes: JsonValue,
    allow_negative: bool,
    /// Casilla «Caja».
    fractional: bool,
    /// Columna «Proveedor»: nombres escritos en la fila (vacío = no se toca nada).
    suppliers: Vec<String>,
    /// Columna «ID variante» de una exportación.
    variant_id: Option<i32>,
    /// La exportación traía existencias en negativo: solo vale si la fila es un producto que ya existe.
    negative_stock: bool,
}

enum RowOutcome {
    Ok(ParsedRow),
    Error {
        row_number: usize,
        product_name: String,
        message: String,
    },
}

fn norm(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .chars()
        .map(|character| match character {
            'á' => 'a',
            'é' => 'e',
            'í' => 'i',
            'ó' => 'o',
            'ú' | 'ü' => 'u',
            other => other,
        })
        .collect()
}

fn validate_headers(header: &[Data]) -> Result<(), AppError> {
    for (index, expected) in IMPORT_HEADERS.iter().enumerate() {
        let found = header
            .get(index)
            .map(ToString::to_string)
            .unwrap_or_default();
        if norm(&found) != norm(expected) {
            return Err(AppError::validation(&format!(
                "Encabezado incorrecto en la columna {}: se esperaba «{}» y se encontró «{}». Descarga la plantilla para ver el formato.",
                index + 1,
                expected,
                found.trim()
            )));
        }
    }
    Ok(())
}

fn to_i32(value: f64) -> Option<i32> {
    if value.fract() == 0.0 && value >= i32::MIN as f64 && value <= i32::MAX as f64 {
        Some(value as i32)
    } else {
        None
    }
}

fn to_cents(value: f64) -> Option<i64> {
    let cents = (value * 100.0).round();
    if (0.0..=9.0e15).contains(&cents) {
        Some(cents as i64)
    } else {
        None
    }
}

struct ParsedFile {
    rows: Vec<RowOutcome>,
    /// El archivo trae la columna «Proveedor»: las filas de productos que ya existen no son error,
    /// solo aportan el proveedor.
    has_supplier_column: bool,
}

/// "La 14; Mayorista Centro" -> nombres sin repetir.
fn parse_suppliers(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    raw.split([';', '\n'])
        .map(str::trim)
        .filter(|name| !name.is_empty() && seen.insert(name.to_lowercase()))
        .map(str::to_string)
        .collect()
}

fn parse_workbook(path: &str) -> Result<ParsedFile, AppError> {
    let mut workbook: Xlsx<_> = open_workbook(path)
        .map_err(|e| AppError::validation(&format!("No se pudo abrir el archivo: {}", e)))?;

    let sheet_name = workbook
        .sheet_names()
        .iter()
        .find(|n| n.eq_ignore_ascii_case("PRODUCTOS"))
        .cloned()
        .or_else(|| workbook.sheet_names().first().cloned())
        .ok_or_else(|| AppError::validation("El archivo no tiene hojas"))?;

    let range = workbook.worksheet_range(&sheet_name).map_err(|e| {
        AppError::validation(&format!("No se pudo leer la hoja '{}': {}", sheet_name, e))
    })?;
    let mut source_rows = range.rows().enumerate();
    let (_, header) = source_rows
        .next()
        .ok_or_else(|| AppError::validation("La hoja está vacía"))?;
    validate_headers(header)?;

    // La columna «Caja» es opcional: solo se lee si su encabezado es exactamente ese. Un archivo
    // viejo (o una exportación anterior, donde esa posición era «Estado del stock») se ignora.
    let has_caja = header
        .get(IMPORT_HEADERS.len())
        .is_some_and(|cell| norm(&cell.to_string()) == norm(CAJA_HEADER));
    let supplier_column = IMPORT_HEADERS.len() + 1;
    let has_supplier_column = has_caja
        && header
            .get(supplier_column)
            .is_some_and(|cell| norm(&cell.to_string()) == norm(PROVEEDOR_HEADER));
    let id_column = header
        .iter()
        .position(|cell| norm(&cell.to_string()) == norm(VARIANT_ID_HEADER));

    let mut rows = Vec::new();
    for (index, row) in source_rows {
        let row_number = index + 1;
        if row.iter().all(|c| c.is_empty()) {
            continue;
        }
        let cells: &[Data] = if has_caja {
            row
        } else {
            &row[..row.len().min(IMPORT_HEADERS.len())]
        };
        let exported_id: Option<i32> = id_column
            .filter(|_| has_supplier_column)
            .and_then(|column| row.get(column))
            .and_then(|cell| cell.to_string().trim().parse().ok());
        let negative_stock =
            exported_id.is_some() && row.get(8).and_then(|cell| cell.get_float()).is_some_and(|v| v < 0.0);
        let without_negative: Vec<Data>;
        let cells = if negative_stock {
            let mut copy = cells.to_vec();
            copy[8] = Data::Float(0.0);
            without_negative = copy;
            &without_negative[..]
        } else {
            cells
        };
        rows.push(match parse_row(cells, row_number) {
            Ok(mut parsed) => {
                if has_supplier_column {
                    parsed.suppliers = row
                        .get(supplier_column)
                        .map(|cell| parse_suppliers(&cell.to_string()))
                        .unwrap_or_default();
                    parsed.variant_id = exported_id;
                    parsed.negative_stock = negative_stock;
                }
                RowOutcome::Ok(parsed)
            }
            Err((product_name, message)) => RowOutcome::Error {
                row_number,
                product_name,
                message,
            },
        });
    }

    Ok(ParsedFile {
        rows,
        has_supplier_column,
    })
}

/// Stock de una fila «Caja»: hasta 3 decimales (número de Excel o texto con coma/punto).
fn fractional_stock_milli(cell: &Data) -> Result<i64, &'static str> {
    const INVALID: &str = "Stock inválido o faltante";
    const TOO_MANY_DECIMALS: &str = "El stock admite como máximo 3 decimales";
    const MAX_STOCK_MILLI: i64 = i32::MAX as i64 * QTY_SCALE;

    if let Some(value) = cell.get_float() {
        if !value.is_finite() || value < 0.0 {
            return Err(INVALID);
        }
        let scaled = value * 1000.0;
        let rounded = scaled.round();
        if (scaled - rounded).abs() > 1e-6 {
            return Err(TOO_MANY_DECIMALS);
        }
        if rounded > MAX_STOCK_MILLI as f64 {
            return Err("Stock fuera de rango");
        }
        return Ok(rounded as i64);
    }
    let text = cell.to_string();
    let text = text.trim();
    if text.is_empty() {
        return Err(INVALID);
    }
    match parse_qty(text, true) {
        Ok(milli) => Ok(milli),
        Err(QtyError::CantidadCero) => Ok(0),
        Err(QtyError::MasDe3Decimales) => Err(TOO_MANY_DECIMALS),
        Err(_) => Err(INVALID),
    }
}

fn parse_row(row: &[Data], row_number: usize) -> Result<ParsedRow, (String, String)> {
    let get_str = |index: usize| -> Option<String> {
        row.get(index).and_then(|cell| {
            let value = cell.to_string().trim().to_string();
            if value.is_empty() {
                None
            } else {
                Some(value)
            }
        })
    };
    let get_num = |index: usize| -> Result<Option<f64>, ()> {
        match row.get(index) {
            None => Ok(None),
            Some(cell) if cell.is_empty() => Ok(None),
            Some(cell) => {
                if let Some(value) = cell.get_float() {
                    return if value.is_finite() {
                        Ok(Some(value))
                    } else {
                        Err(())
                    };
                }
                let text = cell.to_string();
                let text = text.trim();
                if text.is_empty() {
                    Ok(None)
                } else if text.chars().all(|character| character.is_ascii_digit()) {
                    text.parse::<f64>().map(Some).map_err(|_| ())
                } else {
                    Err(())
                }
            }
        }
    };

    let product_name = get_str(0).ok_or_else(|| {
        (
            "(sin nombre)".to_string(),
            "Falta el nombre del producto".to_string(),
        )
    })?;
    let fail = |message: &str| (product_name.clone(), message.to_string());
    let category_name = get_str(2).ok_or_else(|| fail("Falta la categoría"))?;
    // Columna opcional 13 «Caja» (Sí/No); vacío o ausente = No.
    let fractional = match get_str(IMPORT_HEADERS.len())
        .map(|value| norm(&value))
        .as_deref()
    {
        None => false,
        Some("no") | Some("false") | Some("0") => false,
        Some("si") | Some("yes") | Some("true") | Some("1") => true,
        Some(_) => return Err(fail("«Caja» debe ser Sí o No")),
    };

    let price = match get_num(6) {
        Ok(Some(value)) if value >= 0.0 => {
            to_cents(value).ok_or_else(|| fail("Precio fuera de rango"))?
        }
        _ => return Err(fail("Precio inválido o faltante")),
    };
    let cost = match get_num(7) {
        Ok(None) => 0,
        Ok(Some(value)) if value >= 0.0 => {
            to_cents(value).ok_or_else(|| fail("Costo fuera de rango"))?
        }
        _ => return Err(fail("Costo inválido")),
    };
    let stock_milli: i64 = if fractional {
        match row.get(8) {
            Some(cell) if !cell.is_empty() => match fractional_stock_milli(cell) {
                Ok(milli) => milli,
                Err(message) => return Err(fail(message)),
            },
            _ => return Err(fail("Stock inválido o faltante")),
        }
    } else {
        match get_num(8) {
            Ok(Some(value)) if value >= 0.0 => {
                let units =
                    to_i32(value).ok_or_else(|| fail("El stock debe ser un número entero"))?;
                i64::from(units) * QTY_SCALE
            }
            _ => return Err(fail("Stock inválido o faltante")),
        }
    };
    let stock_min = match get_num(9) {
        Ok(None) => 0,
        Ok(Some(value)) if value >= 0.0 => {
            to_i32(value).ok_or_else(|| fail("El stock mínimo debe ser un número entero"))?
        }
        _ => return Err(fail("Stock mínimo inválido")),
    };

    let attributes_raw = get_str(10).unwrap_or_default();
    let attributes = parse_attributes(&attributes_raw);
    let declared_attributes = attributes_raw
        .split(['\n', ';'])
        .filter(|pair| !pair.trim().is_empty())
        .count();
    let parsed_attributes = attributes.as_object().map(|map| map.len()).unwrap_or(0);
    if declared_attributes != parsed_attributes {
        return Err(fail(
            "Atributos mal formados: usa «Clave: Valor» separados por «;» o salto de línea",
        ));
    }

    let allow_negative = match get_str(11).map(|value| norm(&value)).as_deref() {
        None => true,
        Some("no") | Some("false") | Some("0") => false,
        Some("si") | Some("yes") | Some("true") | Some("1") => true,
        Some(_) => return Err(fail("«Permitir stock negativo» debe ser Sí o No")),
    };

    // Excel convierte un código largo en «7,70123E+12»: guardado así, el lector nunca lo encuentra.
    if get_str(5).is_some_and(|code| scientific(&code)) {
        return Err(fail(
            "El código de barras llegó en notación científica: da formato de texto a la columna y vuelve a copiarlo",
        ));
    }

    Ok(ParsedRow {
        row_number,
        product_name,
        brand: get_str(1),
        category_name,
        description: get_str(3),
        sku: get_str(4),
        barcode: get_str(5),
        price,
        cost,
        stock_milli,
        stock_min,
        attributes,
        allow_negative,
        fractional,
        suppliers: Vec::new(),
        variant_id: None,
        negative_stock: false,
    })
}

/// "Color: Dorado; Talla: M" o multilínea -> {"Color":"Dorado","Talla":"M"}
fn parse_attributes(raw: &str) -> JsonValue {
    let mut map = Map::new();
    for pair in raw.split(['\n', ';']) {
        let pair = pair.trim();
        if pair.is_empty() {
            continue;
        }
        if let Some((k, v)) = pair.split_once(':') {
            let (k, v) = (k.trim(), v.trim());
            if !k.is_empty() && !v.is_empty() {
                map.insert(k.to_string(), JsonValue::String(v.to_string()));
            }
        }
    }
    JsonValue::Object(map)
}

/// Clave canónica de un objeto de atributos (independiente del orden de las claves).
fn attrs_key(value: &JsonValue) -> String {
    match value {
        JsonValue::Object(map) => {
            let mut entries: Vec<(&String, &JsonValue)> = map.iter().collect();
            entries.sort_by(|a, b| a.0.cmp(b.0));
            entries
                .iter()
                .map(|(key, value)| format!("{}={}", key, value))
                .collect::<Vec<_>>()
                .join("\u{1}")
        }
        other => other.to_string(),
    }
}

// ============================================================
// EJECUCIÓN (compartida por preview y execute)
//
// Estrategia:
//   1. Parsear el Excel una vez (en un hilo bloqueante).
//   2. Precargar de PostgreSQL, en pocas consultas con = ANY($1), todo lo
//      que hace falta para validar: SKUs, códigos de barras, categorías,
//      productos por nombre y atributos de variantes de esos productos.
//   3. Validar las 20.000 filas EN MEMORIA (sin SQL por fila).
//   4. Solo en "execute" y sin errores: insertar por lotes con UNNEST.
//      El preview no escribe nada.
// ============================================================

struct NewProduct {
    key: String,
    category_key: String,
    name: String,
    description: Option<String>,
    brand: Option<String>,
}

struct AcceptedVariant {
    product_key: String,
    attributes: JsonValue,
    sku: Option<String>,
    barcode: Option<String>,
    price: i64,
    cost: i64,
    stock_milli: i64,
    stock_min: i32,
    allow_negative: bool,
    fractional: bool,
    supplier_keys: Vec<String>,
}

struct ExistingVariant {
    id: i32,
    attributes_key: String,
    sku: Option<String>,
    barcode: Option<String>,
    active: bool,
}

/// La variante ya guardada a la que corresponde una fila: por ID de la exportación, SKU, código de
/// barras o, en último caso, atributos; siempre dentro del mismo producto.
fn find_existing<'a>(
    existing: &'a HashMap<String, Vec<ExistingVariant>>,
    row: &ParsedRow,
) -> Option<&'a ExistingVariant> {
    let candidates = existing.get(&row.product_name.trim().to_lowercase())?;
    let by_id = row
        .variant_id
        .and_then(|id| candidates.iter().find(|v| v.id == id));
    let by_sku = || {
        let sku = row.sku.as_ref()?.trim().to_lowercase();
        candidates.iter().find(|v| {
            v.sku
                .as_ref()
                .is_some_and(|s| s.trim().to_lowercase() == sku)
        })
    };
    let by_barcode = || {
        let code = row.barcode.as_ref()?.trim();
        candidates
            .iter()
            .find(|v| v.barcode.as_deref().is_some_and(|b| b.trim() == code))
    };
    // Con SKU o código propios que no coinciden, la fila es otra presentación, no la existente.
    let by_attributes = || {
        if row.sku.is_some() || row.barcode.is_some() {
            return None;
        }
        let key = attrs_key(&row.attributes);
        candidates.iter().find(|v| v.attributes_key == key)
    };
    by_id
        .or_else(by_sku)
        .or_else(by_barcode)
        .or_else(by_attributes)
}

async fn load_existing_variants(
    conn: &mut PgConnection,
    products: &HashMap<String, i32>,
) -> Result<HashMap<String, Vec<ExistingVariant>>, AppError> {
    let mut existing: HashMap<String, Vec<ExistingVariant>> = HashMap::new();
    if products.is_empty() {
        return Ok(existing);
    }
    // Por nombre y no por id: puede haber dos productos que se llamen igual.
    let names: Vec<&str> = products.keys().map(String::as_str).collect();
    type Stored = (i32, String, JsonValue, Option<String>, Option<String>, bool);
    let rows: Vec<Stored> = sqlx::query_as(
        "SELECT v.id, LOWER(TRIM(p.name)), v.attributes, v.sku, v.barcode, v.is_active AND p.is_active
         FROM product_variants v JOIN products p ON p.id = v.product_id
         WHERE LOWER(TRIM(p.name)) = ANY($1) ORDER BY 6 DESC, v.id",
    )
    .bind(&names)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::from)?;
    for (id, key, attributes, sku, barcode, active) in rows {
        existing.entry(key).or_default().push(ExistingVariant {
            id,
            attributes_key: attrs_key(&attributes),
            sku,
            barcode,
            active,
        });
    }
    Ok(existing)
}

struct Lookups {
    /// SKUs existentes en minúsculas (más los aceptados durante la validación).
    skus: HashSet<String>,
    /// Códigos de barras existentes (más los aceptados durante la validación).
    barcodes: HashSet<String>,
    /// Códigos exactos (barras O SKU) ya ocupados: un código de barras no puede ser el SKU de otra
    /// variante ni al revés (migración 102).
    codes: HashSet<String>,
    /// nombre de categoría normalizado -> id
    categories: HashMap<String, i32>,
    /// nombre de producto normalizado -> id
    products: HashMap<String, i32>,
    /// (producto normalizado, atributos canónicos) ya ocupados
    variant_attrs: HashSet<(String, String)>,
}

async fn load_lookups(conn: &mut PgConnection, rows: &[&ParsedRow]) -> Result<Lookups, AppError> {
    let sku_list: Vec<String> = rows
        .iter()
        .filter_map(|row| row.sku.as_ref().map(|sku| sku.to_lowercase()))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let barcode_list: Vec<String> = rows
        .iter()
        .filter_map(|row| row.barcode.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let product_key_list: Vec<String> = rows
        .iter()
        .map(|row| row.product_name.trim().to_lowercase())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let mut skus = HashSet::new();
    if !sku_list.is_empty() {
        let found: Vec<String> = sqlx::query_scalar(
            "SELECT LOWER(sku) FROM product_variants WHERE LOWER(sku) = ANY($1)",
        )
        .bind(&sku_list)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::from)?;
        skus.extend(found);
    }

    let mut barcodes = HashSet::new();
    if !barcode_list.is_empty() {
        let found: Vec<String> =
            sqlx::query_scalar("SELECT barcode FROM product_variants WHERE barcode = ANY($1)")
                .bind(&barcode_list)
                .fetch_all(&mut *conn)
                .await
                .map_err(AppError::from)?;
        barcodes.extend(found);
    }

    let code_list: Vec<String> = rows
        .iter()
        .flat_map(|row| [row.sku.as_deref(), row.barcode.as_deref()])
        .flatten()
        .map(|code| code.trim().to_string())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut codes = HashSet::new();
    if !code_list.is_empty() {
        let found: Vec<String> = sqlx::query_scalar(
            "SELECT btrim(barcode, E' \\t\\r\\n') FROM product_variants
              WHERE barcode IS NOT NULL AND btrim(barcode, E' \\t\\r\\n') = ANY($1)
             UNION
             SELECT btrim(sku, E' \\t\\r\\n') FROM product_variants
              WHERE sku IS NOT NULL AND btrim(sku, E' \\t\\r\\n') = ANY($1)",
        )
        .bind(&code_list)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::from)?;
        codes.extend(found);
    }

    let mut categories = HashMap::new();
    let category_rows: Vec<(i32, String)> =
        sqlx::query_as("SELECT id, LOWER(TRIM(name)) FROM categories ORDER BY id")
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::from)?;
    for (id, key) in category_rows {
        categories.entry(key).or_insert(id);
    }

    let mut products: HashMap<String, i32> = HashMap::new();
    if !product_key_list.is_empty() {
        let product_rows: Vec<(i32, String)> = sqlx::query_as(
            "SELECT id, LOWER(TRIM(name)) FROM products
             WHERE LOWER(TRIM(name)) = ANY($1) ORDER BY is_active DESC, id",
        )
        .bind(&product_key_list)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::from)?;
        for (id, key) in product_rows {
            products.entry(key).or_insert(id);
        }
    }

    let mut variant_attrs = HashSet::new();
    if !products.is_empty() {
        let id_to_key: HashMap<i32, &String> = products.iter().map(|(k, id)| (*id, k)).collect();
        let product_ids: Vec<i32> = id_to_key.keys().copied().collect();
        let variant_rows: Vec<(i32, JsonValue)> = sqlx::query_as(
            "SELECT product_id, attributes FROM product_variants WHERE product_id = ANY($1)",
        )
        .bind(&product_ids)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::from)?;
        for (product_id, attributes) in variant_rows {
            if let Some(key) = id_to_key.get(&product_id) {
                variant_attrs.insert(((*key).clone(), attrs_key(&attributes)));
            }
        }
    }

    Ok(Lookups {
        skus,
        barcodes,
        codes,
        categories,
        products,
        variant_attrs,
    })
}

fn limit_rows(mut rows: Vec<ImportRowResult>) -> Vec<ImportRowResult> {
    if rows.len() <= MAX_RESULT_ROWS {
        return rows;
    }
    // Estable: errores primero, luego omitidas, luego el resto (en orden de fila).
    rows.sort_by_key(|row| match row.status.as_str() {
        "error" => 0u8,
        "skipped_duplicate_sku" => 1,
        _ => 2,
    });
    rows.truncate(MAX_RESULT_ROWS);
    rows.sort_by_key(|row| row.row_number);
    rows
}

async fn lock_inventory_import(conn: &mut sqlx::PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_advisory_xact_lock($1, $2)")
        .bind(1_983_721_i32)
        .bind(34_i32)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

async fn run_import(
    pool: &PgPool,
    path: &str,
    dry_run: bool,
) -> Result<ImportSummaryDto, AppError> {
    // Parseo del XLSX: CPU + I/O síncrono. Fuera del hilo async de tokio.
    let path_owned = path.to_string();
    let parsed = tokio::task::spawn_blocking(move || parse_workbook(&path_owned))
        .await
        .map_err(|e| AppError::internal(&format!("Falló la lectura del Excel: {}", e)))??;
    let has_supplier_column = parsed.has_supplier_column;
    let parsed = parsed.rows;

    let mut tx = pool.begin().await.map_err(AppError::from)?;

    if !dry_run {
        lock_inventory_import(&mut tx)
            .await
            .map_err(AppError::from)?;
    }

    let decimals: i16 =
        sqlx::query_scalar("SELECT currency_decimals FROM app_settings WHERE id = 1")
            .fetch_one(&mut *tx)
            .await
            .map_err(AppError::from)?;
    let money_step: i64 = if decimals == 0 { 100 } else { 1 };

    let mut lookups = {
        let ok_rows: Vec<&ParsedRow> = parsed
            .iter()
            .filter_map(|outcome| match outcome {
                RowOutcome::Ok(row) => Some(row),
                RowOutcome::Error { .. } => None,
            })
            .collect();
        load_lookups(&mut tx, &ok_rows).await?
    };

    let existing = if has_supplier_column {
        load_existing_variants(&mut tx, &lookups.products).await?
    } else {
        HashMap::new()
    };
    // nombre en minúsculas -> (id, activo); con nombres repetidos gana el activo más antiguo.
    let mut suppliers: HashMap<String, (i32, bool)> = HashMap::new();
    let mut linked: HashSet<(i32, i32)> = HashSet::new();
    if has_supplier_column {
        let found: Vec<(i32, String, bool)> = sqlx::query_as(
            "SELECT id, LOWER(BTRIM(name)), is_active FROM suppliers ORDER BY is_active DESC, id",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(AppError::from)?;
        for (id, key, active) in found {
            suppliers.entry(key).or_insert((id, active));
        }
        let pairs: Vec<(i32, i32)> =
            sqlx::query_as("SELECT supplier_id, variant_id FROM supplier_variants")
                .fetch_all(&mut *tx)
                .await
                .map_err(AppError::from)?;
        linked.extend(pairs);
    }
    let mut new_suppliers: Vec<(String, String)> = Vec::new(); // (clave, nombre)
    let mut new_supplier_keys: HashSet<String> = HashSet::new();
    // (variante existente, clave del proveedor)
    let mut existing_links: Vec<(i32, String)> = Vec::new();
    let mut supplier_links = 0;

    let mut new_category_keys: HashSet<String> = HashSet::new();
    let mut new_categories_list: Vec<(String, String)> = Vec::new(); // (key, nombre)
    let mut new_product_keys: HashSet<String> = HashSet::new();
    let mut new_products_list: Vec<NewProduct> = Vec::new();
    let mut accepted: Vec<AcceptedVariant> = Vec::new();

    let mut result_rows: Vec<ImportRowResult> = Vec::with_capacity(parsed.len());
    let mut new_categories = 0;
    let mut new_products = 0;
    let mut new_variants = 0;
    let mut skipped = 0;
    let mut errors = 0;

    for outcome in parsed {
        let row = match outcome {
            RowOutcome::Error {
                row_number,
                product_name,
                message,
            } => {
                errors += 1;
                result_rows.push(ImportRowResult {
                    row_number,
                    product_name,
                    sku: None,
                    price: None,
                    stock_milli: None,
                    status: "error".into(),
                    message: Some(message),
                });
                continue;
            }
            RowOutcome::Ok(r) => r,
        };

        // -- Proveedores de la fila: válidos antes de decidir nada más --
        let supplier_problem = row.suppliers.iter().find_map(|name| {
            if name.chars().count() > 150 {
                Some("El nombre del proveedor supera 150 caracteres".to_string())
            } else if matches!(suppliers.get(&name.to_lowercase()), Some((_, false))) {
                Some(format!(
                    "El proveedor «{name}» está desactivado: reactívalo o quítalo de la fila"
                ))
            } else {
                None
            }
        });
        if let Some(message) = supplier_problem {
            errors += 1;
            result_rows.push(ImportRowResult {
                row_number: row.row_number,
                product_name: row.product_name.clone(),
                sku: row.sku.clone(),
                price: Some(row.price),
                stock_milli: Some(row.stock_milli),
                status: "error".into(),
                message: Some(message),
            });
            continue;
        }
        let supplier_keys: Vec<String> = row.suppliers.iter().map(|n| n.to_lowercase()).collect();

        // -- La fila es un producto que ya está: solo aporta el proveedor --
        if let Some(found) = find_existing(&existing, &row) {
            let pending: Vec<usize> = if found.active {
                (0..supplier_keys.len())
                    .filter(|&i| match suppliers.get(&supplier_keys[i]) {
                        Some((id, _)) => !linked.contains(&(*id, found.id)),
                        None => true,
                    })
                    .collect()
            } else {
                Vec::new()
            };
            let (status, message) = if pending.is_empty() {
                skipped += 1;
                ("skipped_duplicate_sku", "Ya existe: no hay nada que cambiar".to_string())
            } else {
                for &i in &pending {
                    let key = &supplier_keys[i];
                    if !suppliers.contains_key(key) && new_supplier_keys.insert(key.clone()) {
                        new_suppliers.push((key.clone(), row.suppliers[i].clone()));
                    }
                    existing_links.push((found.id, key.clone()));
                }
                supplier_links += 1;
                let names: Vec<&str> = pending.iter().map(|&i| row.suppliers[i].as_str()).collect();
                ("supplier_link", format!("Asigna proveedor: {}", names.join("; ")))
            };
            result_rows.push(ImportRowResult {
                row_number: row.row_number,
                product_name: row.product_name.clone(),
                sku: row.sku.clone(),
                price: Some(row.price),
                stock_milli: Some(row.stock_milli),
                status: status.into(),
                message: Some(message),
            });
            continue;
        }

        if row.price % money_step != 0 || row.cost % money_step != 0 {
            errors += 1;
            result_rows.push(ImportRowResult {
                row_number: row.row_number,
                product_name: row.product_name.clone(),
                sku: row.sku.clone(),
                price: Some(row.price),
                stock_milli: Some(row.stock_milli),
                status: "error".into(),
                message: Some(
                    "La moneda configurada no admite centavos: usa pesos enteros en precio y costo"
                        .into(),
                ),
            });
            continue;
        }

        if row.negative_stock {
            errors += 1;
            result_rows.push(ImportRowResult {
                row_number: row.row_number,
                product_name: row.product_name.clone(),
                sku: row.sku.clone(),
                price: Some(row.price),
                stock_milli: None,
                status: "error".into(),
                message: Some("Stock inválido o faltante".into()),
            });
            continue;
        }

        // -- SKU duplicado (en BD o en filas anteriores del archivo): se omite --
        if let Some(sku) = &row.sku {
            if lookups.skus.contains(&sku.to_lowercase()) || lookups.codes.contains(sku.trim()) {
                skipped += 1;
                result_rows.push(ImportRowResult {
                    row_number: row.row_number,
                    product_name: row.product_name.clone(),
                    sku: row.sku.clone(),
                    price: Some(row.price),
                    stock_milli: Some(row.stock_milli),
                    status: "skipped_duplicate_sku".into(),
                    message: Some(format!("El SKU '{}' ya existe", sku)),
                });
                continue;
            }
        }

        // -- Código de barras duplicado: requiere corregir los datos --
        if let Some(barcode) = &row.barcode {
            if lookups.barcodes.contains(barcode) || lookups.codes.contains(barcode.trim()) {
                errors += 1;
                result_rows.push(ImportRowResult {
                    row_number: row.row_number,
                    product_name: row.product_name.clone(),
                    sku: row.sku.clone(),
                    price: Some(row.price),
                    stock_milli: Some(row.stock_milli),
                    status: "error".into(),
                    message: Some(format!("El código de barras '{}' ya existe", barcode)),
                });
                continue;
            }
        }

        // -- Categoría: existente o por crear --
        let category_key = row.category_name.trim().to_lowercase();
        if !lookups.categories.contains_key(&category_key)
            && !new_category_keys.contains(&category_key)
        {
            new_category_keys.insert(category_key.clone());
            new_categories_list.push((category_key.clone(), row.category_name.trim().to_string()));
            new_categories += 1;
        }

        // -- Producto: existente o por crear --
        let product_key = row.product_name.trim().to_lowercase();
        let is_new_product = if lookups.products.contains_key(&product_key)
            || new_product_keys.contains(&product_key)
        {
            false
        } else {
            new_product_keys.insert(product_key.clone());
            new_products_list.push(NewProduct {
                key: product_key.clone(),
                category_key: category_key.clone(),
                name: row.product_name.trim().to_string(),
                description: row.description.clone(),
                brand: row.brand.clone(),
            });
            new_products += 1;
            true
        };

        // -- Variante duplicada (mismo producto + mismos atributos) --
        let attributes_id = attrs_key(&row.attributes);
        if !is_new_product
            && lookups
                .variant_attrs
                .contains(&(product_key.clone(), attributes_id.clone()))
        {
            errors += 1;
            result_rows.push(ImportRowResult {
                row_number: row.row_number,
                product_name: row.product_name.clone(),
                sku: row.sku.clone(),
                price: Some(row.price),
                stock_milli: Some(row.stock_milli),
                status: "error".into(),
                message: Some("Ya existe una variante de este producto con esos atributos".into()),
            });
            continue;
        }

        // -- Fila aceptada: reservar SKU, barcode y atributos para las siguientes --
        lookups
            .variant_attrs
            .insert((product_key.clone(), attributes_id));
        if let Some(sku) = &row.sku {
            lookups.skus.insert(sku.to_lowercase());
            lookups.codes.insert(sku.trim().to_string());
        }
        if let Some(barcode) = &row.barcode {
            lookups.barcodes.insert(barcode.clone());
            lookups.codes.insert(barcode.trim().to_string());
        }

        for (key, name) in supplier_keys.iter().zip(&row.suppliers) {
            if !suppliers.contains_key(key) && new_supplier_keys.insert(key.clone()) {
                new_suppliers.push((key.clone(), name.clone()));
            }
        }
        if !supplier_keys.is_empty() {
            supplier_links += 1;
        }

        new_variants += 1;
        result_rows.push(ImportRowResult {
            row_number: row.row_number,
            product_name: row.product_name.clone(),
            sku: row.sku.clone(),
            price: Some(row.price),
            stock_milli: Some(row.stock_milli),
            status: if is_new_product {
                "new_product".into()
            } else {
                "existing_product".into()
            },
            message: None,
        });
        accepted.push(AcceptedVariant {
            product_key,
            attributes: row.attributes,
            sku: row.sku,
            barcode: row.barcode,
            price: row.price,
            cost: row.cost,
            stock_milli: row.stock_milli,
            stock_min: row.stock_min,
            allow_negative: row.allow_negative,
            fractional: row.fractional,
            supplier_keys,
        });
    }

    // Solo "execute" sin errores escribe. El preview nunca inserta nada.
    if !dry_run && errors == 0 {
        let mut supplier_ids: HashMap<String, i32> =
            suppliers.iter().map(|(k, (id, _))| (k.clone(), *id)).collect();
        for (key, name) in &new_suppliers {
            let id: i32 = sqlx::query_scalar(
                "INSERT INTO suppliers (name, created_by) VALUES ($1, 'importacion') RETURNING id",
            )
            .bind(name)
            .fetch_one(&mut *tx)
            .await
            .map_err(AppError::from)?;
            supplier_ids.insert(key.clone(), id);
        }

        let new_variant_ids = write_import(
            &mut tx,
            &lookups.categories,
            &lookups.products,
            &new_categories_list,
            &new_products_list,
            &accepted,
        )
        .await?;

        let mut links = existing_links;
        for (variant, id) in accepted.iter().zip(&new_variant_ids) {
            links.extend(variant.supplier_keys.iter().map(|key| (*id, key.clone())));
        }
        write_supplier_links(&mut tx, &supplier_ids, &links).await?;

        let file_name = std::path::Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_string);

        audit_repo::insert_event(
            &mut tx,
            NewAuditEvent {
                correlation_id: Some(Uuid::new_v4()),
                category: AuditCategory::Business,
                module: AuditModule::Import,
                action: "execute".to_string(),
                outcome: AuditOutcome::Success,
                actor: None,
                entity_type: Some("inventory_import".to_string()),
                entity_id: None,
                summary: format!(
                    "Importación masiva: {} filas, {} productos y {} variantes nuevas",
                    result_rows.len(),
                    new_products,
                    new_variants
                ),
                changes: None,
                metadata: Some(json!({
                    "file_name": file_name,
                    "total_rows": result_rows.len(),
                    "new_categories": new_categories,
                    "new_products": new_products,
                    "new_variants": new_variants,
                    "new_suppliers": new_suppliers.len(),
                    "supplier_links": supplier_links,
                    "skipped": skipped,
                    "errors": errors,
                })),
                error_message: None,
            },
        )
        .await
        .map_err(AppError::from)?;
    }

    if dry_run || errors > 0 {
        tx.rollback().await.map_err(AppError::from)?;
    } else {
        tx.commit().await.map_err(AppError::from)?;
    }

    let total_rows = result_rows.len();
    let rows = limit_rows(result_rows);
    let rows_truncated = total_rows > rows.len();

    Ok(ImportSummaryDto {
        new_categories,
        new_products,
        new_variants,
        skipped,
        errors,
        supplier_links,
        new_suppliers: new_suppliers.into_iter().map(|(_, name)| name).collect(),
        rows,
        total_rows,
        rows_truncated,
        can_execute: errors == 0,
    })
}

/// Inserta categorías, productos, variantes y movimientos de stock inicial por lotes.
/// Todo dentro de la transacción del llamador.
async fn write_import(
    conn: &mut PgConnection,
    existing_categories: &HashMap<String, i32>,
    existing_products: &HashMap<String, i32>,
    new_categories: &[(String, String)],
    new_products: &[NewProduct],
    variants: &[AcceptedVariant],
) -> Result<Vec<i32>, AppError> {
    // ---- Categorías ----
    let mut category_ids = existing_categories.clone();
    if !new_categories.is_empty() {
        let names: Vec<String> = new_categories
            .iter()
            .map(|(_, name)| name.clone())
            .collect();
        let key_by_name: HashMap<&str, &str> = new_categories
            .iter()
            .map(|(key, name)| (name.as_str(), key.as_str()))
            .collect();
        let inserted: Vec<(i32, String)> = sqlx::query_as(
            "INSERT INTO categories (name) SELECT * FROM UNNEST($1::text[]) RETURNING id, name",
        )
        .bind(names)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::from)?;
        for (id, name) in inserted {
            if let Some(key) = key_by_name.get(name.as_str()) {
                category_ids.insert((*key).to_string(), id);
            }
        }
    }

    // ---- Productos ----
    let mut product_ids = existing_products.clone();
    for chunk in new_products.chunks(BATCH_SIZE) {
        let mut categories: Vec<i32> = Vec::with_capacity(chunk.len());
        let mut names: Vec<String> = Vec::with_capacity(chunk.len());
        let mut descriptions: Vec<Option<String>> = Vec::with_capacity(chunk.len());
        let mut brands: Vec<Option<String>> = Vec::with_capacity(chunk.len());
        let mut key_by_name: HashMap<&str, &str> = HashMap::with_capacity(chunk.len());

        for product in chunk {
            let category_id = *category_ids.get(&product.category_key).ok_or_else(|| {
                AppError::internal("No se pudo resolver una categoría durante la importación")
            })?;
            categories.push(category_id);
            names.push(product.name.clone());
            descriptions.push(product.description.clone());
            brands.push(product.brand.clone());
            key_by_name.insert(product.name.as_str(), product.key.as_str());
        }

        let inserted: Vec<(i32, String)> = sqlx::query_as(
            "INSERT INTO products (category_id, name, description, brand)
             SELECT * FROM UNNEST($1::int4[], $2::text[], $3::text[], $4::text[])
             RETURNING id, name",
        )
        .bind(categories)
        .bind(names)
        .bind(descriptions)
        .bind(brands)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::from)?;
        for (id, name) in inserted {
            if let Some(key) = key_by_name.get(name.as_str()) {
                product_ids.insert((*key).to_string(), id);
            }
        }
    }

    if variants.is_empty() {
        return Ok(Vec::new());
    }

    // ---- IDs de variantes: se reservan de la secuencia para poder enlazar los
    // movimientos sin depender del orden de RETURNING ----
    let variant_ids: Vec<i32> = sqlx::query_scalar(
        "SELECT nextval(pg_get_serial_sequence('product_variants', 'id'))::int4
         FROM generate_series(1, $1::int4)",
    )
    .bind(variants.len() as i32)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::from)?;
    if variant_ids.len() != variants.len() {
        return Err(AppError::internal(
            "No se pudieron reservar los identificadores de variantes",
        ));
    }

    let mut offset = 0usize;
    for chunk in variants.chunks(BATCH_SIZE) {
        let ids = &variant_ids[offset..offset + chunk.len()];
        offset += chunk.len();

        let mut product_col: Vec<i32> = Vec::with_capacity(chunk.len());
        let mut attrs_col: Vec<String> = Vec::with_capacity(chunk.len());
        let mut sku_col: Vec<Option<String>> = Vec::with_capacity(chunk.len());
        let mut barcode_col: Vec<Option<String>> = Vec::with_capacity(chunk.len());
        let mut price_col: Vec<i64> = Vec::with_capacity(chunk.len());
        let mut cost_col: Vec<i64> = Vec::with_capacity(chunk.len());
        let mut stock_col: Vec<i32> = Vec::with_capacity(chunk.len());
        let mut stock_milli_col: Vec<i64> = Vec::with_capacity(chunk.len());
        let mut stock_min_col: Vec<i32> = Vec::with_capacity(chunk.len());
        let mut negative_col: Vec<bool> = Vec::with_capacity(chunk.len());
        let mut fractional_col: Vec<bool> = Vec::with_capacity(chunk.len());

        // Para los movimientos de stock inicial (solo stock > 0)
        let mut mv_variant: Vec<i32> = Vec::new();
        let mut mv_quantity_milli: Vec<i64> = Vec::new();
        let mut mv_cost: Vec<i64> = Vec::new();

        for (variant, &variant_id) in chunk.iter().zip(ids.iter()) {
            let product_id = *product_ids.get(&variant.product_key).ok_or_else(|| {
                AppError::internal("No se pudo resolver un producto durante la importación")
            })?;
            product_col.push(product_id);
            attrs_col.push(variant.attributes.to_string());
            sku_col.push(variant.sku.clone());
            barcode_col.push(variant.barcode.clone());
            price_col.push(variant.price);
            cost_col.push(variant.cost);
            // La columna entera heredada es el piso; el trigger la recalcula igual.
            stock_col.push(variant.stock_milli.div_euclid(QTY_SCALE) as i32);
            stock_milli_col.push(variant.stock_milli);
            stock_min_col.push(variant.stock_min);
            negative_col.push(variant.allow_negative);
            fractional_col.push(variant.fractional);

            if variant.stock_milli > 0 {
                mv_variant.push(variant_id);
                mv_quantity_milli.push(variant.stock_milli);
                mv_cost.push(variant.cost);
            }
        }

        sqlx::query(
            "INSERT INTO product_variants
                 (id, product_id, attributes, sku, barcode, price, cost, stock, stock_milli,
                  stock_min, allow_negative, fractional)
             SELECT t.id, t.product_id, t.attributes::jsonb, t.sku, t.barcode,
                    t.price, t.cost, t.stock, t.stock_milli, t.stock_min, t.allow_negative,
                    t.fractional
             FROM UNNEST(
                 $1::int4[], $2::int4[], $3::text[], $4::text[], $5::text[],
                 $6::int8[], $7::int8[], $8::int4[], $9::int8[], $10::int4[], $11::bool[],
                 $12::bool[]
             ) AS t(id, product_id, attributes, sku, barcode,
                    price, cost, stock, stock_milli, stock_min, allow_negative, fractional)",
        )
        .bind(ids.to_vec())
        .bind(product_col)
        .bind(attrs_col)
        .bind(sku_col)
        .bind(barcode_col)
        .bind(price_col)
        .bind(cost_col)
        .bind(stock_col)
        .bind(stock_milli_col)
        .bind(stock_min_col)
        .bind(negative_col)
        .bind(fractional_col)
        .execute(&mut *conn)
        .await
        .map_err(AppError::from)?;

        if !mv_variant.is_empty() {
            sqlx::query(
                "INSERT INTO inventory_movements
                     (variant_id, movement_type, quantity_milli, stock_before_milli,
                      stock_after_milli, unit_cost, notes, created_by)
                 SELECT t.variant_id, 'initial_stock'::movement_type, t.quantity_milli, 0,
                        t.quantity_milli, t.unit_cost, 'Importación masiva vía Excel', 'system'
                 FROM UNNEST($1::int4[], $2::int8[], $3::int8[])
                      AS t(variant_id, quantity_milli, unit_cost)",
            )
            .bind(mv_variant)
            .bind(mv_quantity_milli)
            .bind(mv_cost)
            .execute(&mut *conn)
            .await
            .map_err(AppError::from)?;
        }
    }

    Ok(variant_ids)
}

async fn write_supplier_links(
    conn: &mut PgConnection,
    supplier_ids: &HashMap<String, i32>,
    links: &[(i32, String)],
) -> Result<(), AppError> {
    let mut supplier_col: Vec<i32> = Vec::with_capacity(links.len());
    let mut variant_col: Vec<i32> = Vec::with_capacity(links.len());
    for (variant_id, key) in links {
        let supplier_id = *supplier_ids.get(key).ok_or_else(|| {
            AppError::internal("No se pudo resolver un proveedor durante la importación")
        })?;
        supplier_col.push(supplier_id);
        variant_col.push(*variant_id);
    }
    sqlx::query(
        "INSERT INTO supplier_variants (supplier_id, variant_id, created_by)
         SELECT s, v, 'importacion' FROM UNNEST($1::int4[], $2::int4[]) AS t(s, v)
         ON CONFLICT (supplier_id, variant_id) DO NOTHING",
    )
    .bind(supplier_col)
    .bind(variant_col)
    .execute(&mut *conn)
    .await
    .map_err(AppError::from)?;
    Ok(())
}

pub async fn preview_import(pool: &PgPool, path: &str) -> Result<ImportSummaryDto, AppError> {
    run_import(pool, path, true).await
}

pub async fn execute_import(pool: &PgPool, path: &str) -> Result<ImportSummaryDto, AppError> {
    run_import(pool, path, false).await
}

/// «7,70123E+12» o «7.70123e+12».
fn scientific(code: &str) -> bool {
    let lower = code.trim().to_ascii_lowercase();
    lower.split_once("e+").is_some_and(|(base, exponent)| {
        base.starts_with(|c: char| c.is_ascii_digit())
            && base.chars().all(|c| c.is_ascii_digit() || c == '.' || c == ',')
            && !exponent.is_empty()
            && exponent.chars().all(|c| c.is_ascii_digit())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::PgPool;

    /// Un Excel escrito con rust_xlsxwriter (como la plantilla y la
    /// exportación) se lee con calamine: protege las actualizaciones de
    /// ambas librerías.
    #[test]
    fn workbook_written_by_the_exporter_is_read_by_the_importer() {
        use crate::modules::inventory::export::IMPORT_HEADERS;
        use rust_xlsxwriter::Workbook;

        let path = std::env::temp_dir().join(format!(
            "cashflow-import-roundtrip-{}.xlsx",
            std::process::id()
        ));
        let mut workbook = Workbook::new();
        let sheet = workbook.add_worksheet();
        sheet.set_name("PRODUCTOS").unwrap();
        for (column, header) in IMPORT_HEADERS.iter().enumerate() {
            sheet.write_string(0, column as u16, *header).unwrap();
        }
        let row = [
            "Gomitas",
            "Trululu",
            "Dulces",
            "",
            "GOM-80",
            "7700000000043",
        ];
        for (column, value) in row.iter().enumerate() {
            sheet.write_string(1, column as u16, *value).unwrap();
        }
        sheet.write_number(1, 6, 4200.0).unwrap();
        sheet.write_number(1, 7, 3000.0).unwrap();
        sheet.write_number(1, 8, 12.0).unwrap();
        sheet.write_number(1, 9, 2.0).unwrap();
        workbook.save(&path).unwrap();

        let rows = parse_workbook(path.to_str().unwrap());
        let _ = std::fs::remove_file(&path);
        let rows = rows.unwrap_or_else(|error| panic!("{error}")).rows;
        assert_eq!(rows.len(), 1);
        match &rows[0] {
            RowOutcome::Ok(_) => {}
            RowOutcome::Error { message, .. } => panic!("fila rechazada: {message}"),
        }
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn import_lock_serializes_transactions_until_commit(pool: PgPool) {
        let mut first = pool.begin().await.unwrap();
        let mut second = pool.begin().await.unwrap();
        lock_inventory_import(&mut first).await.unwrap();

        let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1, $2)")
            .bind(1_983_721_i32)
            .bind(34_i32)
            .fetch_one(&mut *second)
            .await
            .unwrap();
        assert!(!acquired);

        first.rollback().await.unwrap();
        let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1, $2)")
            .bind(1_983_721_i32)
            .bind(34_i32)
            .fetch_one(&mut *second)
            .await
            .unwrap();
        assert!(acquired);
        second.commit().await.unwrap();
    }

    fn valid_data_row() -> Vec<Data> {
        let mut row = vec![Data::Empty; IMPORT_HEADERS.len()];
        row[0] = Data::String("Perfume Rosa".into());
        row[2] = Data::String("Perfumes".into());
        row[6] = Data::Float(28_000.0);
        row[8] = Data::Int(2);
        row
    }

    #[test]
    fn integers_reject_decimals_and_overflow() {
        assert_eq!(to_i32(5.0), Some(5));
        assert_eq!(to_i32(2.7), None);
        assert_eq!(to_i32(3.0e10), None);
    }

    #[test]
    fn cents_conversion() {
        assert_eq!(to_cents(28_000.0), Some(2_800_000));
        assert_eq!(to_cents(-1.0), None);
    }

    #[test]
    fn header_normalization() {
        assert_eq!(norm(" Categoría "), "categoria");
        assert_eq!(norm("Código de barras"), "codigo de barras");

        let valid_headers = IMPORT_HEADERS
            .iter()
            .map(|header| Data::String((*header).to_string()))
            .collect::<Vec<_>>();
        assert!(validate_headers(&valid_headers).is_ok());

        let mut reordered = valid_headers;
        reordered.swap(0, 1);
        assert!(validate_headers(&reordered).is_err());
    }

    #[test]
    fn attributes_parse() {
        let value = parse_attributes("Color: Azul; Talla: M");
        assert_eq!(value.as_object().unwrap().len(), 2);
    }

    #[test]
    fn attributes_key_ignores_order() {
        let a = parse_attributes("Color: Azul; Talla: M");
        let b = parse_attributes("Talla: M; Color: Azul");
        assert_eq!(attrs_key(&a), attrs_key(&b));
        let c = parse_attributes("Color: Rojo; Talla: M");
        assert_ne!(attrs_key(&a), attrs_key(&c));
    }

    #[test]
    fn result_rows_are_capped_errors_first() {
        let rows: Vec<ImportRowResult> = (1..=2_000)
            .map(|n| ImportRowResult {
                row_number: n,
                product_name: format!("p{}", n),
                sku: None,
                price: None,
                stock_milli: None,
                status: if n % 1_000 == 0 {
                    "error".into()
                } else {
                    "new_product".into()
                },
                message: None,
            })
            .collect();
        let limited = limit_rows(rows);
        assert_eq!(limited.len(), MAX_RESULT_ROWS);
        assert!(limited.iter().any(|r| r.row_number == 1_000));
        assert!(limited.iter().any(|r| r.row_number == 2_000));
        assert!(limited
            .windows(2)
            .all(|w| w[0].row_number < w[1].row_number));
    }

    #[test]
    fn ambiguous_text_price_is_rejected() {
        let mut row = valid_data_row();
        row[6] = Data::String("28.000".into());
        assert!(parse_row(&row, 2).is_err());
    }

    fn caja_row(caja: &str, stock: Data) -> Vec<Data> {
        let mut row = valid_data_row();
        row.push(Data::String(caja.into()));
        row[8] = stock;
        row
    }

    #[test]
    fn caja_rows_accept_up_to_three_decimals_of_stock() {
        for (stock, expected) in [
            (Data::Float(2.5), 2_500),
            (Data::Float(0.125), 125),
            (Data::Float(0.0), 0),
            (Data::Int(3), 3_000),
            (Data::String("1,25".into()), 1_250),
            (Data::String("0.5".into()), 500),
        ] {
            let parsed = parse_row(&caja_row("Sí", stock.clone()), 2).unwrap_or_else(|error| {
                panic!("{stock:?}: {}", error.1);
            });
            assert!(parsed.fractional);
            assert_eq!(parsed.stock_milli, expected, "{stock:?}");
        }
    }

    #[test]
    fn caja_rows_reject_more_than_three_decimals_and_bad_flags() {
        let (_, message) = parse_row(&caja_row("Sí", Data::Float(0.0625)), 2)
            .err()
            .unwrap();
        assert!(message.contains("3 decimales"), "{message}");
        let (_, message) = parse_row(&caja_row("Sí", Data::Float(-1.0)), 2)
            .err()
            .unwrap();
        assert!(message.contains("Stock"), "{message}");
        let (_, message) = parse_row(&caja_row("quizá", Data::Int(1)), 2)
            .err()
            .unwrap();
        assert!(message.contains("Caja"), "{message}");
    }

    #[test]
    fn non_caja_rows_keep_integer_stock_and_default_flag() {
        // Sin columna Caja o con «No»: entero × 1000 y el mismo mensaje de siempre.
        let plain = parse_row(&valid_data_row(), 2).unwrap();
        assert!(!plain.fractional);
        assert_eq!(plain.stock_milli, 2_000);

        let (_, message) = parse_row(&caja_row("No", Data::Float(2.5)), 2)
            .err()
            .unwrap();
        assert!(message.contains("entero"), "{message}");

        let blank = parse_row(&caja_row("", Data::Int(4)), 2).unwrap();
        assert!(!blank.fractional);
        assert_eq!(blank.stock_milli, 4_000);
    }

    #[test]
    fn fractional_stock_and_invalid_cost_are_rejected() {
        let mut fractional_stock = valid_data_row();
        fractional_stock[8] = Data::Float(2.7);
        let (_, message) = parse_row(&fractional_stock, 2).err().unwrap();
        assert!(message.contains("entero"));

        let mut invalid_cost = valid_data_row();
        invalid_cost[7] = Data::String("abc".into());
        let (_, message) = parse_row(&invalid_cost, 2).err().unwrap();
        assert!(message.contains("Costo inválido"));
    }
}

#[cfg(test)]
mod supplier_column_tests {
    use super::*;
    use crate::modules::inventory::export::export_inventory;
    use rust_xlsxwriter::Workbook;

    /// Exporta, escribe el proveedor en la columna y vuelve a importar, como lo haría el tendero.
    #[sqlx::test(migrations = "./migrations")]
    async fn exported_file_with_supplier_column_links_existing_products(pool: PgPool) {
        let category: i32 =
            sqlx::query_scalar("INSERT INTO categories (name) VALUES ('Dulces') RETURNING id")
                .fetch_one(&pool)
                .await
                .unwrap();
        // Sin SKU ni código: antes, reimportar estas filas era un error.
        // Dos productos con el mismo nombre no deben acabar mezclados.
        for name in ["Gomitas", "Chicles", "Chicles"] {
            let product: i32 = sqlx::query_scalar(
                "INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id",
            )
            .bind(category)
            .bind(name)
            .fetch_one(&pool)
            .await
            .unwrap();
            sqlx::query("INSERT INTO product_variants (product_id, price, cost) VALUES ($1, 100000, 50000)")
                .bind(product)
                .execute(&pool)
                .await
                .unwrap();
        }
        // Vendido por debajo de cero y con costo promediado: antes bloqueaban el archivo entero.
        sqlx::query("UPDATE app_settings SET currency_decimals = 0 WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE product_variants SET stock = -3, stock_milli = -3000, cost = 50033")
            .execute(&pool)
            .await
            .unwrap();
        let dir = std::env::temp_dir().join(format!("cashflow-proveedor-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exported = dir.join("export.xlsx");
        export_inventory(&pool, exported.to_str().unwrap())
            .await
            .unwrap();

        let mut book: Xlsx<_> = open_workbook(&exported).unwrap();
        let range = book.worksheet_range("PRODUCTOS").unwrap();
        let mut edited = Workbook::new();
        let sheet = edited.add_worksheet();
        sheet.set_name("PRODUCTOS").unwrap();
        for (r, row) in range.rows().enumerate() {
            for (c, cell) in row.iter().enumerate() {
                if let Some(number) = cell.get_float() {
                    sheet.write_number(r as u32, c as u16, number).unwrap();
                } else if !cell.is_empty() {
                    sheet
                        .write_string(r as u32, c as u16, cell.to_string())
                        .unwrap();
                }
            }
            if r > 0 && row[0] == "Gomitas" {
                sheet.write_string(r as u32, 13, " La 14 ; Mayorista").unwrap();
            }
        }
        let filled = dir.join("filled.xlsx");
        edited.save(&filled).unwrap();
        let path = filled.to_str().unwrap();

        let preview = preview_import(&pool, path).await.unwrap();
        assert!(preview.can_execute, "{:?}", preview.rows.iter().map(|r| &r.message).collect::<Vec<_>>());
        assert_eq!((preview.supplier_links, preview.skipped, preview.new_variants), (1, 2, 0));
        assert_eq!(preview.new_suppliers, ["La 14", "Mayorista"]);
        let count = |sql: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, i64>(sql)
                    .fetch_one(&pool)
                    .await
                    .unwrap()
            }
        };
        assert_eq!(count("SELECT COUNT(*) FROM suppliers").await, 0);

        execute_import(&pool, path).await.unwrap();
        assert_eq!(count("SELECT COUNT(*) FROM suppliers").await, 2);
        assert_eq!(count("SELECT COUNT(*) FROM supplier_variants").await, 2);
        assert_eq!(count("SELECT COUNT(*) FROM product_variants").await, 3);

        // Repetir no duplica nada, y la exportación ya trae el proveedor.
        let again = execute_import(&pool, path).await.unwrap();
        assert_eq!((again.supplier_links, again.skipped), (0, 3));
        assert_eq!(count("SELECT COUNT(*) FROM suppliers").await, 2);
        let rows = crate::modules::inventory::repository::get_export_rows(&pool)
            .await
            .unwrap();
        let gomitas = rows.iter().find(|r| r.product_name == "Gomitas").unwrap();
        assert_eq!(gomitas.suppliers.as_deref(), Some("La 14; Mayorista"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
