//! Importación inicial de proveedores y sus productos (U-03).
//!
//! Entrada: texto pegado o contenido de un CSV con columnas `proveedor,telefono,producto_codigo`
//! (separador coma, punto y coma o tabulador; encabezado opcional; varios códigos en la misma
//! celda separados con `|`). Dos pasos con el MISMO análisis:
//!   * `preview_supplier_import`: no escribe nada; dice qué proveedores y vínculos serían
//!     nuevos, cuáles ya existen y qué filas tienen error (con su motivo).
//!   * `apply_supplier_import`: una sola transacción. Si hay UNA fila con error no se aplica
//!     nada (atómico por lote) y se devuelven los errores. Repetir el mismo lote no duplica:
//!     proveedores por nombre (sin distinguir mayúsculas) y vínculos por (proveedor, producto).
//!
//! Un proveedor que ya existe NO se modifica (ni teléfono ni datos): solo se le agregan vínculos.

use std::collections::{HashMap, HashSet};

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
use crate::modules::suppliers::service::optional_phone;

pub const MAX_IMPORT_ROWS: usize = 2000;
pub const MAX_IMPORT_BYTES: usize = 1_000_000;
const MAX_NAME: usize = 150;
const MAX_CODE: usize = 100;

#[derive(Debug, Clone, Deserialize)]
pub struct SupplierImportDto {
    pub text: String,
    pub updated_by: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawRow {
    pub line: usize,
    pub supplier: String,
    pub phone: Option<String>,
    pub code: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportRow {
    pub line: usize,
    pub supplier: String,
    pub phone: Option<String>,
    pub product_code: Option<String>,
    pub product_name: Option<String>,
    /// `new` | `existing` | `inactive` | `invalid`
    pub supplier_status: &'static str,
    /// `none` (fila sin producto) | `new` | `existing` | `duplicate` | `invalid`
    pub link_status: &'static str,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportPreview {
    pub rows: Vec<ImportRow>,
    pub new_suppliers: usize,
    pub existing_suppliers: usize,
    pub new_links: usize,
    pub existing_links: usize,
    pub error_rows: usize,
    pub can_apply: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportResult {
    pub applied: bool,
    pub suppliers_created: usize,
    pub suppliers_skipped: usize,
    pub links_created: usize,
    pub links_skipped: usize,
    pub preview: ImportPreview,
}

// ---------------------------------------------------------------------------------------------
// Lectura del texto (pura, con pruebas unitarias)
// ---------------------------------------------------------------------------------------------

pub(crate) fn fold(text: &str) -> String {
    text.trim()
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' => 'a',
            'é' | 'è' | 'ë' => 'e',
            'í' | 'ì' | 'ï' => 'i',
            'ó' | 'ò' | 'ö' => 'o',
            'ú' | 'ù' | 'ü' => 'u',
            ' ' | '-' => '_',
            other => other,
        })
        .collect()
}

pub(crate) fn detect_delimiter(text: &str) -> char {
    let sample: String = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .to_string();
    [',', ';', '\t']
        .into_iter()
        .max_by_key(|d| sample.matches(*d).count())
        .filter(|d| sample.contains(*d))
        .unwrap_or(',')
}

/// Divide una línea respetando comillas dobles (`""` dentro de comillas = una comilla).
pub(crate) fn split_line(line: &str, delimiter: char) -> Vec<String> {
    let mut cells = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    current.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                current.push(c);
            }
        } else if c == '"' && current.trim().is_empty() {
            current.clear();
            quoted = true;
        } else if c == delimiter {
            cells.push(std::mem::take(&mut current));
        } else {
            current.push(c);
        }
    }
    cells.push(current);
    cells.into_iter().map(|cell| cell.trim().to_string()).collect()
}

#[derive(Clone, Copy)]
struct Columns {
    supplier: usize,
    phone: Option<usize>,
    code: Option<usize>,
    width: usize,
}

fn header_columns(cells: &[String]) -> Option<Columns> {
    let names: Vec<String> = cells.iter().map(|cell| fold(cell)).collect();
    let find = |options: &[&str]| names.iter().position(|n| options.contains(&n.as_str()));
    let supplier = find(&["proveedor", "nombre", "supplier", "nombre_proveedor"])?;
    Some(Columns {
        supplier,
        phone: find(&["telefono", "celular", "tel", "phone", "whatsapp"]),
        code: find(&[
            "producto_codigo",
            "codigo",
            "codigo_producto",
            "sku",
            "producto",
            "product_code",
        ]),
        width: cells.len(),
    })
}

/// Convierte el texto en filas (una por código). Los errores de formato quedan en la fila.
pub fn parse_import_text(text: &str) -> Result<Vec<RawRow>, AppError> {
    if text.len() > MAX_IMPORT_BYTES {
        return Err(AppError::validation(
            "El texto es demasiado grande (máximo 1 MB). Divide la lista en partes",
        ));
    }
    let text = text.trim_start_matches('\u{feff}');
    let delimiter = detect_delimiter(text);
    let mut columns = Columns {
        supplier: 0,
        phone: Some(1),
        code: Some(2),
        width: 3,
    };
    let mut rows = Vec::new();
    let mut first = true;
    for (index, raw) in text.lines().enumerate() {
        if raw.trim().is_empty() {
            continue;
        }
        let line = index + 1;
        let cells = split_line(raw, delimiter);
        if first {
            first = false;
            if let Some(found) = header_columns(&cells) {
                columns = found;
                continue;
            }
        }
        let supplier = cells.get(columns.supplier).cloned().unwrap_or_default();
        let phone = columns
            .phone
            .and_then(|i| cells.get(i))
            .filter(|cell| !cell.is_empty())
            .cloned();
        let code_cell = columns
            .code
            .and_then(|i| cells.get(i))
            .cloned()
            .unwrap_or_default();
        let base = RawRow {
            line,
            supplier,
            phone,
            code: None,
            error: None,
        };
        if cells.len() > columns.width {
            rows.push(RawRow {
                error: Some(format!(
                    "Tiene {} columnas y se esperaban {}. Si el nombre lleva una coma, ponlo entre comillas",
                    cells.len(),
                    columns.width
                )),
                ..base
            });
            continue;
        }
        let codes: Vec<String> = code_cell
            .split('|')
            .map(|code| code.trim().to_string())
            .filter(|code| !code.is_empty())
            .collect();
        if codes.is_empty() {
            rows.push(base);
        } else {
            for code in codes {
                rows.push(RawRow {
                    code: Some(code),
                    ..base.clone()
                });
            }
        }
        if rows.len() > MAX_IMPORT_ROWS {
            return Err(AppError::validation(&format!(
                "Máximo {MAX_IMPORT_ROWS} filas por importación. Divide la lista en partes"
            )));
        }
    }
    if rows.is_empty() {
        return Err(AppError::validation(
            "No hay filas para importar. Pega una línea por proveedor: proveedor,telefono,producto_codigo",
        ));
    }
    Ok(rows)
}

// ---------------------------------------------------------------------------------------------
// Análisis contra la base (lo comparten la vista previa y la aplicación)
// ---------------------------------------------------------------------------------------------

struct Plan {
    /// Proveedores nuevos: (nombre, teléfono) en orden de aparición.
    new_suppliers: Vec<(String, Option<String>)>,
    /// Nombres de proveedores ya existentes y activos que aparecen en el lote.
    existing_suppliers: Vec<String>,
    /// Vínculos nuevos: (nombre del proveedor tal como se escribió primero, variante).
    links: Vec<(String, i32)>,
    /// Vínculos que ya existían o que se repiten dentro del lote.
    skipped_links: usize,
}

struct Analysis {
    preview: ImportPreview,
    plan: Plan,
}

fn supplier_key(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

#[derive(sqlx::FromRow)]
struct VariantHit {
    id: i32,
    product_name: String,
    attributes: serde_json::Value,
    active: bool,
}

async fn analyze(conn: &mut sqlx::PgConnection, rows: Vec<RawRow>) -> Result<Analysis, AppError> {
    // Nombres normalizados (espacios internos colapsados) para comparar con la base.
    let names: Vec<String> = {
        let mut seen = HashSet::new();
        rows.iter()
            .filter(|row| row.error.is_none() && !row.supplier.trim().is_empty())
            .map(|row| row.supplier.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|name| seen.insert(supplier_key(name)))
            .collect()
    };
    let existing: Vec<(String, i32, bool)> = sqlx::query_as(
        "SELECT n.name, s.id, s.is_active
         FROM unnest($1::text[]) AS n(name)
         JOIN suppliers s ON lower(btrim(s.name)) = lower(btrim(n.name))",
    )
    .bind(&names)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::from)?;
    let existing: HashMap<String, (i32, bool)> = existing
        .into_iter()
        .map(|(name, id, active)| (supplier_key(&name), (id, active)))
        .collect();

    // Productos por código (SKU o código de barras, sin distinguir mayúsculas).
    let codes: Vec<String> = {
        let mut seen = HashSet::new();
        rows.iter()
            .filter_map(|row| row.code.as_ref())
            .map(|code| code.to_lowercase())
            .filter(|code| seen.insert(code.clone()))
            .collect()
    };
    let hits: Vec<(String, VariantHit)> = {
        #[derive(sqlx::FromRow)]
        struct Row {
            code: String,
            #[sqlx(flatten)]
            hit: VariantHit,
        }
        let found = sqlx::query_as::<_, Row>(
            "SELECT c.code, v.id, p.name AS product_name, v.attributes,
                    (v.is_active AND p.is_active) AS active
             FROM unnest($1::text[]) AS c(code)
             JOIN product_variants v
               ON lower(btrim(v.sku)) = c.code OR lower(btrim(v.barcode)) = c.code
             JOIN products p ON p.id = v.product_id",
        )
        .bind(&codes)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::from)?;
        found.into_iter().map(|row| (row.code, row.hit)).collect()
    };
    let mut by_code: HashMap<String, Vec<&VariantHit>> = HashMap::new();
    for (code, hit) in &hits {
        let entry = by_code.entry(code.clone()).or_default();
        if !entry.iter().any(|known| known.id == hit.id) {
            entry.push(hit);
        }
    }

    // Vínculos que ya existen entre los proveedores y productos del lote.
    let supplier_ids: Vec<i32> = existing.values().map(|(id, _)| *id).collect();
    let variant_ids: Vec<i32> = hits.iter().map(|(_, hit)| hit.id).collect();
    let linked: HashSet<(i32, i32)> = sqlx::query_as::<_, (i32, i32)>(
        "SELECT supplier_id, variant_id FROM supplier_variants
         WHERE supplier_id = ANY($1) AND variant_id = ANY($2)",
    )
    .bind(&supplier_ids)
    .bind(&variant_ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::from)?
    .into_iter()
    .collect();

    let mut out_rows = Vec::with_capacity(rows.len());
    let mut new_suppliers: Vec<(String, Option<String>)> = Vec::new();
    let mut new_keys: HashSet<String> = HashSet::new();
    let mut existing_names: Vec<String> = Vec::new();
    let mut existing_keys: HashSet<String> = HashSet::new();
    let mut links: Vec<(String, i32)> = Vec::new();
    let mut batch_links: HashSet<(String, i32)> = HashSet::new();
    let mut skipped_links = 0usize;
    let (mut error_rows, mut new_links, mut existing_links) = (0usize, 0usize, 0usize);

    for row in rows {
        let name: String = row.supplier.split_whitespace().collect::<Vec<_>>().join(" ");
        let key = supplier_key(&name);
        let mut error = row.error.clone();
        if error.is_none() {
            if name.is_empty() {
                error = Some("Falta el nombre del proveedor".to_string());
            } else if name.chars().count() > MAX_NAME {
                error = Some(format!("El nombre del proveedor supera {MAX_NAME} caracteres"));
            } else if row.code.as_ref().is_some_and(|c| c.chars().count() > MAX_CODE) {
                error = Some(format!("El código del producto supera {MAX_CODE} caracteres"));
            }
        }
        let phone = match (&error, &row.phone) {
            (None, Some(phone)) => match optional_phone(Some(phone.clone()), "El teléfono") {
                Ok(valid) => valid,
                Err(problem) => {
                    error = Some(problem.to_string());
                    None
                }
            },
            _ => None,
        };
        let known = existing.get(&key).copied();
        let mut supplier_status = "new";
        if let Some((_, active)) = known {
            supplier_status = if active { "existing" } else { "inactive" };
            if !active && error.is_none() {
                error = Some(format!(
                    "El proveedor «{name}» está desactivado: reactívalo antes de importar"
                ));
            }
        }
        let mut link_status = "none";
        let mut product_name = None;
        if error.is_none() {
            if let Some(code) = &row.code {
                match by_code.get(&code.to_lowercase()).map(Vec::as_slice) {
                    None | Some([]) => {
                        error = Some(format!("No existe ningún producto con el código «{code}»"));
                    }
                    Some([_, _, ..]) => {
                        error = Some(format!(
                            "El código «{code}» corresponde a más de un producto: usa el SKU o el código de barras exacto"
                        ));
                    }
                    Some([hit]) => {
                        let detail: Vec<String> = hit
                            .attributes
                            .as_object()
                            .map(|map| {
                                map.values()
                                    .filter_map(|v| v.as_str().map(str::to_owned))
                                    .collect()
                            })
                            .unwrap_or_default();
                        let label = if detail.is_empty() {
                            hit.product_name.clone()
                        } else {
                            format!("{} ({})", hit.product_name, detail.join(" · "))
                        };
                        product_name = Some(label);
                        if !hit.active {
                            error = Some(format!(
                                "El producto «{}» (código «{code}») está desactivado",
                                hit.product_name
                            ));
                        } else {
                            let already = known.is_some_and(|(id, _)| linked.contains(&(id, hit.id)));
                            if already {
                                link_status = "existing";
                            } else if !batch_links.insert((key.clone(), hit.id)) {
                                link_status = "duplicate";
                            } else {
                                link_status = "new";
                            }
                                        }
                    }
                }
            }
        }
        if error.is_some() {
            error_rows += 1;
            link_status = if row.code.is_some() { "invalid" } else { "none" };
            if supplier_status != "inactive" {
                supplier_status = if known.is_some() { "existing" } else { "invalid" };
            }
        } else {
            if known.is_none() {
                if new_keys.insert(key.clone()) {
                    new_suppliers.push((name.clone(), phone.clone()));
                } else if phone.is_some() {
                    // Primera fila con teléfono gana si la primera no lo traía.
                    if let Some(slot) = new_suppliers
                        .iter_mut()
                        .find(|(n, p)| supplier_key(n) == key && p.is_none())
                    {
                        slot.1 = phone.clone();
                    }
                }
            } else if existing_keys.insert(key.clone()) {
                existing_names.push(name.clone());
            }
            match link_status {
                "new" => {
                    new_links += 1;
                    let variant = by_code[&row.code.as_ref().unwrap().to_lowercase()][0].id;
                    links.push((name.clone(), variant));
                }
                "existing" | "duplicate" => {
                    existing_links += 1;
                    skipped_links += 1;
                }
                _ => {}
            }
        }
        out_rows.push(ImportRow {
            line: row.line,
            supplier: name,
            phone: row.phone.clone(),
            product_code: row.code.clone(),
            product_name,
            supplier_status,
            link_status,
            error,
        });
    }

    let preview = ImportPreview {
        new_suppliers: new_suppliers.len(),
        existing_suppliers: existing_names.len(),
        new_links,
        existing_links,
        error_rows,
        can_apply: error_rows == 0 && !out_rows.is_empty(),
        rows: out_rows,
    };
    Ok(Analysis {
        preview,
        plan: Plan {
            new_suppliers,
            existing_suppliers: existing_names,
            links,
            skipped_links,
        },
    })
}

pub async fn preview_supplier_import(
    pool: &PgPool,
    dto: SupplierImportDto,
) -> Result<ImportPreview, AppError> {
    let rows = parse_import_text(&dto.text)?;
    let mut conn = pool.acquire().await.map_err(AppError::from)?;
    Ok(analyze(&mut conn, rows).await?.preview)
}

pub async fn apply_supplier_import(
    pool: &PgPool,
    dto: SupplierImportDto,
) -> Result<ImportResult, AppError> {
    let rows = parse_import_text(&dto.text)?;
    let actor = declared_actor(&dto.updated_by);
    let created_by = actor.clone().unwrap_or_else(|| "system".to_string());
    let mut tx = pool.begin().await.map_err(AppError::from)?;
    // Dos importaciones a la vez se turnan: así «repetir» nunca duplica ni se pisa.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('supplier_import'))")
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;

    let Analysis { preview, plan } = analyze(&mut tx, rows).await?;
    if !preview.can_apply {
        tx.rollback().await.map_err(AppError::from)?;
        return Ok(ImportResult {
            applied: false,
            suppliers_created: 0,
            suppliers_skipped: 0,
            links_created: 0,
            links_skipped: 0,
            preview,
        });
    }

    let mut created = 0usize;
    for (name, phone) in &plan.new_suppliers {
        let inserted: Option<i32> = sqlx::query_scalar(
            "INSERT INTO suppliers (name, phone, created_by)
             VALUES ($1, $2, $3)
             ON CONFLICT (lower(btrim(name))) DO NOTHING
             RETURNING id",
        )
        .bind(name)
        .bind(phone)
        .bind(&created_by)
        .fetch_optional(&mut *tx)
        .await
        .map_err(AppError::from)?;
        if inserted.is_some() {
            created += 1;
        }
    }

    // Ids de todos los proveedores del lote (nuevos ya insertados y existentes).
    let wanted: Vec<String> = plan
        .links
        .iter()
        .map(|(name, _)| name.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let ids: Vec<(String, i32)> = sqlx::query_as(
        "SELECT n.name, s.id
         FROM unnest($1::text[]) AS n(name)
         JOIN suppliers s ON lower(btrim(s.name)) = lower(btrim(n.name))",
    )
    .bind(&wanted)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::from)?;
    let ids: HashMap<String, i32> = ids.into_iter().collect();
    let mut pairs: Vec<(i32, i32)> = Vec::with_capacity(plan.links.len());
    for (name, variant) in &plan.links {
        let supplier = ids
            .get(name)
            .ok_or_else(|| AppError::internal("Proveedor del lote no encontrado tras crearlo"))?;
        pairs.push((*supplier, *variant));
    }
    let (suppliers, variants): (Vec<i32>, Vec<i32>) = pairs.into_iter().unzip();
    let linked: Vec<i32> = sqlx::query_scalar(
        "INSERT INTO supplier_variants (supplier_id, variant_id, created_by)
         SELECT s, v, $3 FROM unnest($1::int[], $2::int[]) AS t(s, v)
         ON CONFLICT (supplier_id, variant_id) DO NOTHING
         RETURNING id",
    )
    .bind(&suppliers)
    .bind(&variants)
    .bind(&created_by)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::from)?;

    let suppliers_skipped = plan.existing_suppliers.len() + (plan.new_suppliers.len() - created);
    let links_skipped = plan.skipped_links + (plan.links.len() - linked.len());
    let result = ImportResult {
        applied: true,
        suppliers_created: created,
        suppliers_skipped,
        links_created: linked.len(),
        links_skipped,
        preview,
    };

    audit_repo::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: Some(Uuid::new_v4()),
            category: AuditCategory::Business,
            module: AuditModule::Suppliers,
            action: "import_suppliers".to_string(),
            outcome: AuditOutcome::Success,
            actor,
            entity_type: Some("supplier_import".to_string()),
            entity_id: None,
            summary: format!(
                "Importación de proveedores: {} creados, {} omitidos; {} vínculos creados, {} omitidos",
                result.suppliers_created,
                result.suppliers_skipped,
                result.links_created,
                result.links_skipped
            ),
            changes: None,
            metadata: Some(json!({
                "rows": result.preview.rows.len(),
                "suppliers_created": result.suppliers_created,
                "suppliers_skipped": result.suppliers_skipped,
                "links_created": result.links_created,
                "links_skipped": result.links_skipped,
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
    fn header_is_optional_and_columns_follow_it() {
        let with = parse_import_text("proveedor,telefono,producto_codigo\nDulces,3001234567,A1\n").unwrap();
        let without = parse_import_text("Dulces,3001234567,A1\n").unwrap();
        assert_eq!(with.len(), 1);
        assert_eq!(with[0].supplier, "Dulces");
        assert_eq!(with[0].phone.as_deref(), Some("3001234567"));
        assert_eq!(with[0].code.as_deref(), Some("A1"));
        assert_eq!(with[0].line, 2);
        assert_eq!(without[0].line, 1);
        let reordered = parse_import_text("Código,Teléfono,Proveedor\nA1,3001234567,Dulces").unwrap();
        // «Código» solo no es un encabezado conocido de proveedor: pero hay «Proveedor».
        assert_eq!(reordered[0].supplier, "Dulces");
        assert_eq!(reordered[0].code.as_deref(), Some("A1"));
    }

    #[test]
    fn delimiters_quotes_blank_lines_and_bom_are_handled() {
        let rows = parse_import_text("\u{feff}proveedor;telefono;producto_codigo\n\n\"Dulces, S.A.\";;A1\nOtro\t\tB2\n").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].supplier, "Dulces, S.A.");
        assert_eq!(rows[0].phone, None);
        assert_eq!(rows[0].line, 3);
        let tabs = parse_import_text("Otro\t\tB2").unwrap();
        assert_eq!(tabs[0].code.as_deref(), Some("B2"));
        let quoted = parse_import_text("\"Tienda \"\"El Sol\"\"\",,\n").unwrap();
        assert_eq!(quoted[0].supplier, "Tienda \"El Sol\"");
    }

    #[test]
    fn several_codes_in_one_cell_become_one_row_each() {
        let rows = parse_import_text("Dulces,,A1 | B2|  |C3").unwrap();
        let codes: Vec<_> = rows.iter().map(|r| r.code.clone().unwrap()).collect();
        assert_eq!(codes, vec!["A1", "B2", "C3"]);
        assert!(rows.iter().all(|r| r.line == 1 && r.supplier == "Dulces"));
    }

    #[test]
    fn supplier_without_code_is_a_supplier_only_row() {
        let rows = parse_import_text("Dulces,3001234567").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].code, None);
    }

    #[test]
    fn too_many_columns_is_a_row_error_not_a_silent_cut() {
        let rows = parse_import_text("Dulces, S.A.,3001234567,A1").unwrap();
        assert!(rows[0].error.as_deref().unwrap().contains("columnas"));
    }

    #[test]
    fn empty_and_oversized_inputs_are_rejected() {
        assert!(parse_import_text("").is_err());
        assert!(parse_import_text("  \n \n").is_err());
        assert!(parse_import_text("proveedor,telefono,producto_codigo\n").is_err());
        let big = "A,,1\n".repeat(MAX_IMPORT_ROWS + 1);
        assert!(parse_import_text(&big).is_err());
        assert!(parse_import_text(&"x".repeat(MAX_IMPORT_BYTES + 1)).is_err());
    }

    #[test]
    fn supplier_key_ignores_case_and_extra_spaces() {
        assert_eq!(supplier_key("  Dulces   del  Norte "), supplier_key("dulces del norte"));
    }
}
