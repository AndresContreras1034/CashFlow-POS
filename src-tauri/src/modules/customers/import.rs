//! Alta masiva de clientes/tiendas desde texto o CSV (RUTA-03 / R-3).
//!
//! Columnas: `nombre,direccion,barrio,municipio,telefono,notas` (separador coma, punto y coma
//! o tabulador; encabezado opcional; solo `nombre` es obligatorio). Dos pasos con el MISMO análisis:
//!   * `preview_customer_import`: no escribe nada; dice qué filas serían nuevas, cuáles ya existen,
//!     cuáles se repiten dentro del archivo y cuáles tienen error (con su motivo).
//!   * `apply_customer_import`: una sola transacción. Una fila con error ⇒ no se aplica nada.
//!     Repetir el mismo archivo no duplica: «ya existe» = mismo nombre (sin mayúsculas ni tildes)
//!     y el mismo teléfono o la misma dirección. Un cliente que ya existe NO se modifica.
//!
//! El municipio no es una columna de `customers`: va al FINAL de `address`
//! («Calle 4 #5-6, Centro, Girardot»), igual que `src/utils/municipios.ts`.

use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    actor::declared_actor,
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};
use crate::modules::suppliers::import::{detect_delimiter, fold as fold_header, split_line};

pub const MAX_IMPORT_ROWS: usize = 2000;
pub const MAX_IMPORT_BYTES: usize = 1_000_000;
const MAX_NAME: usize = 150;
const MAX_PHONE: usize = 50;
const MAX_TEXT: usize = 2000;

#[derive(Debug, Clone, Deserialize)]
pub struct CustomerImportDto {
    pub text: String,
    /// Municipio que se agrega a las filas que no traen el suyo.
    #[serde(default)]
    pub default_municipality: Option<String>,
    pub created_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawRow {
    pub line: usize,
    pub name: String,
    pub address: String,
    pub neighborhood: String,
    pub municipality: String,
    pub phone: String,
    pub notes: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportRow {
    pub line: usize,
    pub name: String,
    /// Dirección final que se guardaría (municipio al final).
    pub address: Option<String>,
    pub phone: Option<String>,
    /// `new` | `existing` | `duplicate` | `invalid`
    pub status: &'static str,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportPreview {
    pub rows: Vec<ImportRow>,
    pub new_customers: usize,
    pub existing_customers: usize,
    pub duplicate_rows: usize,
    pub error_rows: usize,
    pub can_apply: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportResult {
    pub applied: bool,
    pub created: usize,
    pub skipped: usize,
    pub preview: ImportPreview,
}

// ---------------------------------------------------------------------------------------------
// Lectura del texto (pura)
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Default)]
struct Columns {
    name: usize,
    address: Option<usize>,
    neighborhood: Option<usize>,
    municipality: Option<usize>,
    phone: Option<usize>,
    notes: Option<usize>,
    width: usize,
}

const POSITIONAL: Columns = Columns {
    name: 0,
    address: Some(1),
    neighborhood: Some(2),
    municipality: Some(3),
    phone: Some(4),
    notes: Some(5),
    width: 6,
};

fn header_columns(cells: &[String]) -> Option<Columns> {
    let names: Vec<String> = cells.iter().map(|cell| fold_header(cell)).collect();
    let find = |options: &[&str]| names.iter().position(|n| options.contains(&n.as_str()));
    let name = find(&["nombre", "tienda", "cliente", "name", "nombre_tienda", "nombre_cliente"])?;
    Some(Columns {
        name,
        address: find(&["direccion", "address", "dir"]),
        neighborhood: find(&["barrio", "vereda", "sector"]),
        municipality: find(&["municipio", "ciudad", "pueblo", "city"]),
        phone: find(&["telefono", "celular", "tel", "phone", "whatsapp"]),
        notes: find(&["notas", "nota", "observaciones", "notes"]),
        width: cells.len(),
    })
}

/// Convierte el texto en filas. Los errores de formato quedan en la fila.
pub fn parse_import_text(text: &str) -> Result<Vec<RawRow>, AppError> {
    if text.len() > MAX_IMPORT_BYTES {
        return Err(AppError::validation(
            "El texto es demasiado grande (máximo 1 MB). Divide la lista en partes",
        ));
    }
    let text = text.trim_start_matches('\u{feff}');
    let delimiter = detect_delimiter(text);
    let mut columns = POSITIONAL;
    let mut rows = Vec::new();
    let mut first = true;
    for (index, raw) in text.lines().enumerate() {
        if raw.trim().is_empty() {
            continue;
        }
        let cells = split_line(raw, delimiter);
        if first {
            first = false;
            if let Some(found) = header_columns(&cells) {
                columns = found;
                continue;
            }
        }
        let cell = |slot: Option<usize>| -> String {
            slot.and_then(|i| cells.get(i)).cloned().unwrap_or_default()
        };
        let mut row = RawRow {
            line: index + 1,
            name: cells.get(columns.name).cloned().unwrap_or_default(),
            address: cell(columns.address),
            neighborhood: cell(columns.neighborhood),
            municipality: cell(columns.municipality),
            phone: cell(columns.phone),
            notes: cell(columns.notes),
            error: None,
        };
        if cells.len() > columns.width {
            row.error = Some(format!(
                "Tiene {} columnas y se esperaban {}. Si un dato lleva una coma, ponlo entre comillas",
                cells.len(),
                columns.width
            ));
        }
        rows.push(row);
        if rows.len() > MAX_IMPORT_ROWS {
            return Err(AppError::validation(&format!(
                "Máximo {MAX_IMPORT_ROWS} filas por importación. Divide la lista en partes"
            )));
        }
    }
    if rows.is_empty() {
        return Err(AppError::validation(
            "No hay filas para importar. Pega una línea por tienda: nombre,direccion,barrio,municipio,telefono",
        ));
    }
    Ok(rows)
}

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Comparación sin mayúsculas, tildes ni espacios repetidos.
pub fn norm(text: &str) -> String {
    collapse(text)
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            other => other,
        })
        .collect()
}

fn digits(text: &str) -> String {
    text.chars().filter(char::is_ascii_digit).collect()
}

/// Dirección que se guarda: «calle, barrio, municipio» (el municipio SIEMPRE al final).
pub fn compose_address(row: &RawRow, default_municipality: &str) -> Option<String> {
    let municipality = if row.municipality.trim().is_empty() {
        default_municipality
    } else {
        &row.municipality
    };
    let parts: Vec<String> = [&row.address, &row.neighborhood, &municipality.to_string()]
        .iter()
        .map(|part| collapse(part))
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(", "))
    }
}

// ---------------------------------------------------------------------------------------------
// Análisis contra la base (lo comparten la vista previa y la aplicación)
// ---------------------------------------------------------------------------------------------

struct NewCustomer {
    name: String,
    address: Option<String>,
    phone: Option<String>,
    notes: Option<String>,
}

struct Analysis {
    preview: ImportPreview,
    new: Vec<NewCustomer>,
}

fn same_customer(
    a_name: &str, a_address: &str, a_phone: &str,
    b_name: &str, b_address: &str, b_phone: &str,
) -> bool {
    a_name == b_name
        && (a_address == b_address || (!a_phone.is_empty() && a_phone == b_phone))
}

async fn analyze(
    conn: &mut sqlx::PgConnection,
    rows: Vec<RawRow>,
    default_municipality: &str,
) -> Result<Analysis, AppError> {
    // Todos los clientes (también desactivados: no se vuelve a crear uno que ya existe).
    let existing: Vec<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT name, address, phone FROM customers")
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::from)?;
    let existing: Vec<(String, String, String)> = existing
        .into_iter()
        .map(|(name, address, phone)| {
            (norm(&name), norm(&address.unwrap_or_default()), digits(&phone.unwrap_or_default()))
        })
        .collect();

    let mut seen: Vec<(String, String, String)> = Vec::new();
    let mut out_rows = Vec::with_capacity(rows.len());
    let mut new = Vec::new();
    let (mut existing_count, mut duplicate_rows, mut error_rows) = (0usize, 0usize, 0usize);

    for row in rows {
        let name = collapse(&row.name);
        let address = compose_address(&row, default_municipality);
        let phone = collapse(&row.phone);
        let notes = collapse(&row.notes);
        let mut error = row.error.clone();
        if error.is_none() {
            if name.is_empty() {
                error = Some("Falta el nombre".to_string());
            } else if name.chars().count() > MAX_NAME {
                error = Some(format!("El nombre supera {MAX_NAME} caracteres"));
            } else if phone.chars().count() > MAX_PHONE {
                error = Some(format!("El teléfono supera {MAX_PHONE} caracteres"));
            } else if address.as_ref().is_some_and(|a| a.chars().count() > MAX_TEXT) {
                error = Some(format!("La dirección supera {MAX_TEXT} caracteres"));
            } else if notes.chars().count() > MAX_TEXT {
                error = Some(format!("Las notas superan {MAX_TEXT} caracteres"));
            }
        }
        let key = (norm(&name), norm(address.as_deref().unwrap_or("")), digits(&phone));
        let status = if error.is_some() {
            error_rows += 1;
            "invalid"
        } else if existing.iter().any(|e| same_customer(&key.0, &key.1, &key.2, &e.0, &e.1, &e.2)) {
            existing_count += 1;
            "existing"
        } else if seen.iter().any(|e| same_customer(&key.0, &key.1, &key.2, &e.0, &e.1, &e.2)) {
            duplicate_rows += 1;
            "duplicate"
        } else {
            seen.push(key);
            new.push(NewCustomer {
                name: name.clone(),
                address: address.clone(),
                phone: (!phone.is_empty()).then(|| phone.clone()),
                notes: (!notes.is_empty()).then(|| notes.clone()),
            });
            "new"
        };
        out_rows.push(ImportRow {
            line: row.line,
            name,
            address,
            phone: (!phone.is_empty()).then_some(phone),
            status,
            error,
        });
    }

    let preview = ImportPreview {
        new_customers: new.len(),
        existing_customers: existing_count,
        duplicate_rows,
        error_rows,
        can_apply: error_rows == 0 && !out_rows.is_empty(),
        rows: out_rows,
    };
    Ok(Analysis { preview, new })
}

pub async fn preview_customer_import(
    pool: &PgPool,
    dto: CustomerImportDto,
) -> Result<ImportPreview, AppError> {
    let rows = parse_import_text(&dto.text)?;
    let default = collapse(dto.default_municipality.as_deref().unwrap_or(""));
    let mut conn = pool.acquire().await.map_err(AppError::from)?;
    Ok(analyze(&mut conn, rows, &default).await?.preview)
}

pub async fn apply_customer_import(
    pool: &PgPool,
    dto: CustomerImportDto,
) -> Result<ImportResult, AppError> {
    let rows = parse_import_text(&dto.text)?;
    let default = collapse(dto.default_municipality.as_deref().unwrap_or(""));
    let actor = declared_actor(&dto.created_by);
    let created_by = actor.clone().unwrap_or_else(|| "system".to_string());
    let mut tx = pool.begin().await.map_err(AppError::from)?;
    // Dos importaciones a la vez se turnan: así «repetir» nunca duplica.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('customer_import'))")
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;

    let Analysis { preview, new } = analyze(&mut tx, rows, &default).await?;
    if !preview.can_apply {
        tx.rollback().await.map_err(AppError::from)?;
        return Ok(ImportResult { applied: false, created: 0, skipped: 0, preview });
    }

    for customer in &new {
        sqlx::query(
            "INSERT INTO customers (name, phone, address, notes, created_by)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(&customer.name)
        .bind(&customer.phone)
        .bind(&customer.address)
        .bind(&customer.notes)
        .bind(&created_by)
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;
    }

    let skipped = preview.existing_customers + preview.duplicate_rows;
    let result = ImportResult { applied: true, created: new.len(), skipped, preview };
    audit_repo::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: Some(Uuid::new_v4()),
            category: AuditCategory::Business,
            module: AuditModule::Customers,
            action: "import_customers".to_string(),
            outcome: AuditOutcome::Success,
            actor,
            entity_type: Some("customer_import".to_string()),
            entity_id: None,
            summary: format!(
                "Importación de clientes: {} creados, {} omitidos",
                result.created, result.skipped
            ),
            changes: None,
            metadata: Some(json!({
                "rows": result.preview.rows.len(),
                "created": result.created,
                "existing": result.preview.existing_customers,
                "duplicates": result.preview.duplicate_rows,
            })),
            error_message: None,
        },
    )
    .await
    .map_err(AppError::from)?;
    tx.commit().await.map_err(AppError::from)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_optional_columns_follow_it_and_municipality_goes_last() {
        let rows = parse_import_text(
            "Nombre;Municipio;Dirección;Teléfono\nTienda Sol;Girardot;Calle 1 # 2-3;300 111\n",
        )
        .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].line, 2);
        assert_eq!(compose_address(&rows[0], "Melgar").as_deref(), Some("Calle 1 # 2-3, Girardot"));
        let positional = parse_import_text("Tienda Sol,Calle 1,Centro,,3001").unwrap();
        assert_eq!(compose_address(&positional[0], "Melgar").as_deref(), Some("Calle 1, Centro, Melgar"));
        assert_eq!(positional[0].line, 1);
    }

    #[test]
    fn quotes_bom_blank_lines_and_extra_columns() {
        let rows = parse_import_text("\u{feff}nombre,direccion\n\n\"Tienda \"\"El Sol\"\", S.A.\",\"Calle 1, Local 2\"\nX,Y,Z,W,V,U,T\n")
            .unwrap();
        assert_eq!(rows[0].name, "Tienda \"El Sol\", S.A.");
        assert_eq!(rows[0].address, "Calle 1, Local 2");
        assert!(rows[1].error.as_deref().unwrap().contains("columnas"));
    }

    #[test]
    fn empty_and_oversized_input_are_rejected() {
        assert!(parse_import_text(" \n \n").is_err());
        assert!(parse_import_text("nombre\n").is_err());
        let big = "x\n".repeat(MAX_IMPORT_ROWS + 1);
        assert!(parse_import_text(&big).unwrap_err().to_string().contains("Máximo"));
        assert!(parse_import_text(&"a".repeat(MAX_IMPORT_BYTES + 1)).is_err());
    }

    #[test]
    fn normalization_ignores_case_accents_and_spaces() {
        assert_eq!(norm("  Panadería   ÑOÑO "), norm("panaderia ñoño"));
        assert_eq!(digits("(300) 111-22"), "30011122");
        assert!(same_customer("a", "calle 1", "", "a", "calle 1", "999"));
        assert!(same_customer("a", "", "300", "a", "otra", "300"));
        // Sin dirección en ambos lados también es «la misma»: así repetir un archivo de solo nombres no duplica.
        assert!(same_customer("a", "", "", "a", "", ""));
        assert!(!same_customer("a", "", "1", "a", "calle", "2"));
        assert!(!same_customer("a", "calle 1", "", "b", "calle 1", ""));
    }
}
