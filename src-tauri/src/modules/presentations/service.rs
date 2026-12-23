use serde_json::json;
use sqlx::{PgConnection, PgPool};

use super::calc::{self, CalcError, PriceRule, MAX_UNITS, MIN_UNITS};
use super::dto::PresentationInput;
use super::models::{Presentation, PresentationPreview, PresentationSummary, PriceChange};
use super::repository as repo;
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    actor::declared_actor,
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};

/// Tope de variantes por consulta masiva.
const MAX_LIST_VARIANTS: usize = 5000;

const KINDS: [&str; 5] = ["caja", "media", "cuarto", "paquete", "otro"];

fn calc_error(error: CalcError) -> AppError {
    AppError::validation(match error {
        CalcError::Units => "Las unidades deben ser un entero entre 2 y 100000",
        CalcError::Price => "El precio no es válido",
        CalcError::Step => "El redondeo debe ser de al menos una centésima",
        CalcError::Adjust => "El ajuste debe estar entre −90 % y +1000 %",
        CalcError::Overflow => "El importe calculado es demasiado grande",
        CalcError::NotWhole => "Esa fracción no da unidades enteras",
    })
}

/// Datos ya validados y con el precio calculado, listos para guardar o mostrar.
struct Resolved {
    name: String,
    barcode: Option<String>,
    price: i64,
    variant_price: i64,
    variant_cost: i64,
}

async fn resolve(
    conn: &mut PgConnection,
    input: &PresentationInput,
) -> Result<Resolved, AppError> {
    let name = input.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(AppError::validation(
            "El nombre es obligatorio (máximo 80 caracteres)",
        ));
    }
    if !KINDS.contains(&input.kind.as_str()) {
        return Err(AppError::validation("El tipo de presentación no es válido"));
    }
    if !(MIN_UNITS..=MAX_UNITS).contains(&input.units) {
        return Err(calc_error(CalcError::Units));
    }
    let variant = repo::variant_prices(&mut *conn, input.variant_id)
        .await?
        .ok_or_else(|| AppError::not_found("La variante no existe"))?;
    if !variant.is_active {
        return Err(AppError::validation(
            "La variante está inactiva: actívala antes de crear presentaciones",
        ));
    }
    let barcode = input
        .barcode
        .as_deref()
        .map(str::trim)
        .filter(|code| !code.is_empty())
        .map(str::to_string);
    if let Some(code) = &barcode {
        if code.chars().count() > 100 {
            return Err(AppError::validation("El código es demasiado largo"));
        }
        if repo::barcode_taken_by_variant(&mut *conn, code).await? {
            return Err(AppError::validation(
                "Ese código ya identifica a un producto o variante",
            ));
        }
    }
    let rule = match input.price_rule.as_str() {
        "unidad" => {
            if input.reference_id.is_some() {
                return Err(AppError::validation(
                    "La regla «por unidad» no usa presentación de referencia",
                ));
            }
            PriceRule::Unidad {
                unit_price: variant.price,
            }
        }
        "caja" => {
            let reference_id = input.reference_id.ok_or_else(|| {
                AppError::validation("Elige la presentación (caja) de la que sale el precio")
            })?;
            if Some(reference_id) == input.id {
                return Err(AppError::validation(
                    "Una presentación no puede tomar su precio de sí misma",
                ));
            }
            let reference = repo::get(&mut *conn, reference_id)
                .await?
                .ok_or_else(|| AppError::not_found("La presentación de referencia no existe"))?;
            if reference.variant_id != input.variant_id
                || !reference.is_active
                || reference.price_rule == "caja"
            {
                return Err(AppError::validation(
                    "La referencia debe ser otra presentación activa de la misma variante con precio propio",
                ));
            }
            PriceRule::Caja {
                reference_price: reference.price,
                reference_units: reference.units,
            }
        }
        "manual" => {
            if input.reference_id.is_some() {
                return Err(AppError::validation(
                    "El precio manual no usa presentación de referencia",
                ));
            }
            PriceRule::Manual {
                price: input.manual_price.ok_or_else(|| {
                    AppError::validation("Escribe el precio de la presentación")
                })?,
            }
        }
        _ => return Err(AppError::validation("La regla de precio no es válida")),
    };
    let price = calc::compute_price(rule, input.units, input.adjust_bps, input.rounding_step)
        .map_err(calc_error)?;
    Ok(Resolved {
        name,
        barcode,
        price,
        variant_price: variant.price,
        variant_cost: variant.cost,
    })
}

fn preview_of(resolved: &Resolved, units: i32) -> Result<PresentationPreview, AppError> {
    let loose = resolved
        .variant_price
        .checked_mul(i64::from(units))
        .ok_or_else(|| calc_error(CalcError::Overflow))?;
    let cost = resolved
        .variant_cost
        .checked_mul(i64::from(units))
        .ok_or_else(|| calc_error(CalcError::Overflow))?;
    let margin_bps = (resolved.price > 0)
        .then(|| (i128::from(resolved.price - cost) * 10_000 / i128::from(resolved.price)) as i64);
    Ok(PresentationPreview {
        units,
        price: resolved.price,
        loose_price: loose,
        saving: loose - resolved.price,
        cost,
        margin_bps,
    })
}

pub async fn list(pool: &PgPool, variant_id: i32) -> Result<Vec<Presentation>, AppError> {
    let mut conn = pool.acquire().await?;
    Ok(repo::list(&mut conn, variant_id).await?)
}

/// Presentaciones activas de varias variantes en una sola consulta.
pub async fn list_for_variants(
    pool: &PgPool,
    variant_ids: Vec<i32>,
) -> Result<Vec<PresentationSummary>, AppError> {
    if variant_ids.is_empty() {
        return Ok(Vec::new());
    }
    if variant_ids.len() > MAX_LIST_VARIANTS {
        return Err(AppError::validation(
            "Demasiadas variantes en una sola consulta",
        ));
    }
    let mut conn = pool.acquire().await?;
    Ok(repo::list_for_variants(&mut conn, &variant_ids).await?)
}

pub async fn preview(
    pool: &PgPool,
    input: PresentationInput,
) -> Result<PresentationPreview, AppError> {
    let mut conn = pool.acquire().await?;
    let resolved = resolve(&mut conn, &input).await?;
    preview_of(&resolved, input.units)
}

fn db_conflict(error: sqlx::Error) -> AppError {
    if let sqlx::Error::Database(db) = &error {
        match db.constraint() {
            Some("uq_presentation_barcode") => {
                return AppError::validation("Ese código ya lo usa otra presentación")
            }
            Some("uq_presentation_active_name") => {
                return AppError::validation(
                    "Esa variante ya tiene una presentación activa con ese nombre",
                )
            }
            _ => {}
        }
    }
    AppError::from(error)
}

async fn audit(
    conn: &mut PgConnection,
    actor: Option<String>,
    action: &str,
    id: i32,
    summary: String,
    metadata: serde_json::Value,
) -> Result<(), sqlx::Error> {
    audit_repo::insert_event(
        conn,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Inventory,
            action: action.to_string(),
            outcome: AuditOutcome::Success,
            actor,
            entity_type: Some("product_presentation".to_string()),
            entity_id: Some(id.to_string()),
            summary,
            changes: None,
            metadata: Some(metadata),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

/// Código automático e incremental: `PR{id}` (el id de la presentación nunca se repite).
/// Si ese texto ya lo usa un producto, una variante u otra presentación (escrito a
/// mano), se prueba `PR{id}-2`, `-3`… sin molestar al usuario.
async fn automatic_code(conn: &mut PgConnection, id: i32) -> Result<String, AppError> {
    for attempt in 1..=50 {
        let code = if attempt == 1 {
            format!("PR{id}")
        } else {
            format!("PR{id}-{attempt}")
        };
        if !repo::barcode_taken_by_variant(&mut *conn, &code).await?
            && !repo::barcode_taken_by_presentation(&mut *conn, &code).await?
        {
            return Ok(code);
        }
    }
    Err(AppError::validation(
        "No se pudo asignar un código automático a la presentación",
    ))
}

pub async fn save(pool: &PgPool, input: PresentationInput) -> Result<Presentation, AppError> {
    let actor = declared_actor(&input.performed_by);
    let mut tx = pool.begin().await?;
    // Serializa los cambios de una misma variante.
    repo::lock_variant(&mut tx, input.variant_id).await?;
    let resolved = resolve(&mut tx, &input).await?;
    // «Se vende así» necesita un código para el celular: el escrito, el que ya tenía
    // o uno automático `PR{id}` que se asigna justo después de guardar.
    let mut barcode = resolved.barcode.clone();
    let saved = match input.id {
        None => {
            let needs_code = input.for_sale && barcode.is_none();
            repo::insert(
                &mut tx,
                &input,
                &resolved.name,
                &barcode,
                resolved.price,
                actor.as_deref(),
                input.for_sale && !needs_code,
            )
            .await
            .map_err(db_conflict)?
        }
        Some(id) => {
            let current = repo::get(&mut tx, id)
                .await?
                .ok_or_else(|| AppError::not_found("La presentación no existe"))?;
            if current.variant_id != input.variant_id {
                return Err(AppError::validation(
                    "No se puede mover una presentación a otra variante",
                ));
            }
            // Las unidades y el tipo no se reinterpretan: un celular con el inventario
            // viejo descontaría mal. Se crea otra presentación y se desactiva esta.
            if (current.units != input.units || current.kind != input.kind)
                && repo::is_in_use(&mut tx, id).await?
            {
                return Err(AppError::validation(
                    "Esta presentación ya tiene ventas o se envió a los celulares: no se pueden \
                     cambiar sus unidades ni su tipo. Crea una presentación nueva y desactiva esta",
                ));
            }
            // Un código ya publicado (enviado a un celular o vendido) no cambia: un APK
            // con el inventario viejo seguiría vendiendo con el código anterior.
            if let (Some(old), Some(new)) = (&current.barcode, &barcode) {
                if old != new && repo::is_in_use(&mut tx, id).await? {
                    return Err(AppError::validation(
                        "El código de esta presentación ya se usó en ventas o en un celular: \
                         no se puede cambiar. Crea una presentación nueva y desactiva esta",
                    ));
                }
            }
            // Un código que ya existe no se pierde por no reescribirlo.
            if barcode.is_none() {
                barcode = current.barcode.clone();
            }
            let needs_code = input.for_sale && barcode.is_none();
            repo::update(
                &mut tx,
                id,
                &input,
                &resolved.name,
                &barcode,
                resolved.price,
                input.for_sale && !needs_code,
            )
            .await
            .map_err(db_conflict)?
        }
    };
    let saved = if input.for_sale && saved.barcode.is_none() {
        let code = automatic_code(&mut tx, saved.id).await?;
        repo::enable_sale_with_code(&mut tx, saved.id, &code)
            .await
            .map_err(db_conflict)?
    } else {
        saved
    };
    audit(
        &mut tx,
        actor,
        if input.id.is_some() { "presentation_update" } else { "presentation_create" },
        saved.id,
        format!(
            "Presentación «{}» ({} unidades) a precio {}",
            saved.name, saved.units, saved.price
        ),
        json!({
            "variant_id": saved.variant_id,
            "units": saved.units,
            "price": saved.price,
            "price_rule": saved.price_rule,
            "adjust_bps": saved.adjust_bps,
            "for_purchase": saved.for_purchase,
            "for_sale": saved.for_sale,
            "barcode": saved.barcode,
        }),
    )
    .await?;
    tx.commit().await?;
    Ok(saved)
}

pub async fn set_active(
    pool: &PgPool,
    id: i32,
    active: bool,
    performed_by: Option<String>,
) -> Result<Presentation, AppError> {
    let actor = declared_actor(&performed_by);
    let mut tx = pool.begin().await?;
    let current = repo::get(&mut tx, id)
        .await?
        .ok_or_else(|| AppError::not_found("La presentación no existe"))?;
    repo::lock_variant(&mut tx, current.variant_id).await?;
    if !active && repo::has_active_dependents(&mut tx, id).await? {
        return Err(AppError::validation(
            "Otras presentaciones toman su precio de esta: cámbialas primero",
        ));
    }
    let saved = repo::set_active(&mut tx, id, active)
        .await
        .map_err(db_conflict)?;
    audit(
        &mut tx,
        actor,
        if active { "presentation_activate" } else { "presentation_deactivate" },
        id,
        format!(
            "Presentación «{}» {}",
            saved.name,
            if active { "activada" } else { "desactivada" }
        ),
        json!({ "variant_id": saved.variant_id }),
    )
    .await?;
    tx.commit().await?;
    Ok(saved)
}

/// Recalcula los precios de las reglas `unidad` y `caja` (cuando cambió el
/// precio de la variante o de la caja). Con `apply = false` solo muestra qué
/// cambiaría. Las de precio manual no se tocan.
pub async fn recalculate(
    pool: &PgPool,
    variant_id: i32,
    apply: bool,
    performed_by: Option<String>,
) -> Result<Vec<PriceChange>, AppError> {
    let actor = declared_actor(&performed_by);
    let mut tx = pool.begin().await?;
    repo::lock_variant(&mut tx, variant_id).await?;
    let variant = repo::variant_prices(&mut tx, variant_id)
        .await?
        .ok_or_else(|| AppError::not_found("La variante no existe"))?;
    let mut all = repo::list(&mut tx, variant_id).await?;
    all.retain(|p| p.is_active);
    // Primero las de «unidad» (no dependen de nadie), después las de «caja».
    all.sort_by_key(|p| p.price_rule == "caja");
    let mut prices: std::collections::HashMap<i32, (i64, i32)> =
        all.iter().map(|p| (p.id, (p.price, p.units))).collect();
    let mut changes = Vec::new();
    for presentation in &all {
        let rule = match presentation.price_rule.as_str() {
            "unidad" => PriceRule::Unidad { unit_price: variant.price },
            "caja" => {
                let reference = presentation
                    .reference_id
                    .and_then(|id| prices.get(&id).copied())
                    .ok_or_else(|| {
                        AppError::validation(
                            "La presentación de referencia está inactiva: elige otra",
                        )
                    })?;
                PriceRule::Caja { reference_price: reference.0, reference_units: reference.1 }
            }
            _ => continue,
        };
        let new_price = calc::compute_price(
            rule,
            presentation.units,
            presentation.adjust_bps,
            presentation.rounding_step,
        )
        .map_err(calc_error)?;
        if new_price != presentation.price {
            changes.push(PriceChange {
                id: presentation.id,
                name: presentation.name.clone(),
                old_price: presentation.price,
                new_price,
            });
            prices.insert(presentation.id, (new_price, presentation.units));
        }
    }
    if apply && !changes.is_empty() {
        for change in &changes {
            repo::set_price(&mut tx, change.id, change.new_price).await?;
        }
        audit(
            &mut tx,
            actor,
            "presentation_recalculate",
            changes[0].id,
            format!("Recalculados {} precios de presentaciones", changes.len()),
            json!({ "variant_id": variant_id, "changes": changes.iter().map(|c| json!({
                "id": c.id, "old_price": c.old_price, "new_price": c.new_price })).collect::<Vec<_>>() }),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(changes)
}
