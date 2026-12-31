//! ADM-12: recepción parcial. El proveedor entrega por partes: cada entrega suma al inventario lo que
//! llegó (con su costo promedio ponderado), queda anotada y la lista sigue abierta con lo pendiente
//! hasta que llega todo o se cierra a mano («lo demás no llega»).

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;

use crate::errors::app_error::AppError;
use crate::modules::audit::{actor::declared_actor, repository as audit_repo};
use crate::modules::debts::repository::currency_decimals;
use crate::modules::inventory::{dto::StockEntryDto, models::MovementType, repository as inventory_repo};
use crate::modules::suppliers::purchase_lists::{list_event, lock_list, PurchaseList, LIST_COLS, MAX_QTY};
use crate::modules::suppliers::receive::{validate_unit_cost, weighted_average_cost, CostChange, ReceiveLineDto};

#[derive(Debug, Clone, Deserialize)]
pub struct PartialReceiveDto {
    /// Solo lo que llegó en esta entrega (cantidad > 0); no hace falta listar el resto.
    pub lines: Vec<ReceiveLineDto>,
    /// `true` = cierra la lista: lo pendiente «no llega» (queda anotado).
    #[serde(default)]
    pub close: bool,
    pub updated_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PendingLine {
    pub item_id: i32,
    pub variant_id: i32,
    pub product_name: String,
    pub ordered: i32,
    pub received: i32,
    pub pending: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct PartialReceiveResult {
    pub list: PurchaseList,
    pub receipt_id: i32,
    pub units: i64,
    pub total_cost: i64,
    pub cost_changes: Vec<CostChange>,
    /// Lo que todavía falta (vacío si la lista quedó recibida por completo o se cerró).
    pub pending: Vec<PendingLine>,
    /// La lista quedó `received` (llegó todo o se cerró a mano).
    pub closed: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReceiptView {
    pub id: i32,
    pub received_by: String,
    pub received_at: chrono::DateTime<chrono::Utc>,
    pub units: i32,
    pub total_cost: i64,
    pub closed_list: bool,
    pub lines: serde_json::Value,
}

fn overflow() -> AppError {
    AppError::validation("El costo de la compra supera el máximo permitido")
}

/// Valida las líneas de UNA entrega parcial contra lo pendiente de cada renglón. Pura.
/// `pending` = (item_id → pendiente). Devuelve las líneas con cantidad > 0.
pub fn validate_partial_lines<'a>(
    lines: &'a [ReceiveLineDto],
    pending: &HashMap<i32, i32>,
    decimals: u8,
) -> Result<Vec<&'a ReceiveLineDto>, AppError> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in lines {
        let Some(&left) = pending.get(&line.item_id) else {
            return Err(AppError::validation("Hay una línea que no pertenece a esta lista. Recarga e inténtalo de nuevo"));
        };
        if !seen.insert(line.item_id) {
            return Err(AppError::validation("Una línea aparece repetida"));
        }
        if !(0..=MAX_QTY).contains(&line.quantity) {
            return Err(AppError::validation(&format!("La cantidad recibida debe estar entre 0 y {MAX_QTY}")));
        }
        validate_unit_cost(line.unit_cost, decimals)?;
        if line.quantity > left {
            return Err(AppError::validation(&format!(
                "Llegaron más unidades de las pendientes ({left}). Corrige la cantidad"
            )));
        }
        if line.quantity > 0 {
            out.push(line);
        }
    }
    if out.is_empty() {
        return Err(AppError::validation("Indica la cantidad recibida de al menos un producto"));
    }
    Ok(out)
}

/// Pendiente de cada renglón de una lista (pedido − recibido acumulado).
pub async fn pending_lines(pool: &PgPool, list_id: i32) -> Result<Vec<PendingLine>, AppError> {
    let rows: Vec<(i32, i32, String, i32, i32)> = sqlx::query_as(
        "SELECT i.id, i.variant_id, p.name, i.quantity, COALESCE(i.received_quantity, 0)
           FROM purchase_list_items i
           JOIN product_variants v ON v.id = i.variant_id
           JOIN products p ON p.id = v.product_id
          WHERE i.list_id = $1 ORDER BY i.variant_id",
    )
    .bind(list_id)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(item_id, variant_id, product_name, ordered, received)| PendingLine {
            item_id,
            variant_id,
            product_name,
            ordered,
            received,
            pending: (ordered - received).max(0),
        })
        .filter(|line| line.pending > 0)
        .collect())
}

/// Entregas anotadas de una lista, de la más vieja a la más nueva.
pub async fn list_receipts(pool: &PgPool, list_id: i32) -> Result<Vec<ReceiptView>, AppError> {
    Ok(sqlx::query_as(
        "SELECT id, received_by, received_at, units, total_cost, closed_list, lines
           FROM purchase_receipts WHERE list_id = $1 ORDER BY received_at, id",
    )
    .bind(list_id)
    .fetch_all(pool)
    .await?)
}

pub async fn receive_partial(pool: &PgPool, list_id: i32, dto: PartialReceiveDto) -> Result<PartialReceiveResult, AppError> {
    let decimals = currency_decimals(pool).await.map_err(AppError::from)?;
    let actor = declared_actor(&dto.updated_by);
    let by = actor.clone().unwrap_or_else(|| "system".to_string());
    let mut tx = pool.begin().await.map_err(AppError::from)?;
    let list = lock_list(&mut tx, list_id).await?;
    match list.status.as_str() {
        "draft" | "ordered" => {}
        "received" => return Err(AppError::validation("Esta lista ya fue recibida")),
        _ => return Err(AppError::validation("Una lista cancelada no se puede recibir")),
    }
    let items: Vec<(i32, i32, Option<i32>, String, i32, i32)> = sqlx::query_as(
        "SELECT i.id, i.variant_id, i.supplier_id, p.name, i.quantity, COALESCE(i.received_quantity, 0)
           FROM purchase_list_items i
           JOIN product_variants v ON v.id = i.variant_id
           JOIN products p ON p.id = v.product_id
          WHERE i.list_id = $1 ORDER BY i.variant_id FOR UPDATE OF i",
    )
    .bind(list_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::from)?;
    if items.is_empty() {
        return Err(AppError::validation("La lista está vacía"));
    }
    let pending: HashMap<i32, i32> = items.iter().map(|r| (r.0, (r.4 - r.5).max(0))).collect();
    // Cerrar sin que llegue nada más: la lista queda recibida con lo que ya entró.
    let nothing_more = dto.close && dto.lines.iter().all(|line| line.quantity == 0);
    let accepted = if nothing_more { Vec::new() } else { validate_partial_lines(&dto.lines, &pending, decimals)? };
    let by_item: HashMap<i32, &&ReceiveLineDto> = accepted.iter().map(|l| (l.item_id, l)).collect();

    let note = format!("Compra (entrega parcial): lista #{} «{}»", list.id, list.title);
    let (mut units, mut total_cost) = (0i64, 0i64);
    let mut cost_changes: Vec<CostChange> = Vec::new();
    let mut recorded = Vec::new();
    for (item_id, variant_id, supplier_id, product_name, _ordered, received) in &items {
        let Some(line) = by_item.get(item_id) else { continue };
        let variant = inventory_repo::apply_stock_entry(
            &mut tx,
            StockEntryDto {
                variant_id: *variant_id,
                quantity: line.quantity,
                unit_cost: line.unit_cost,
                notes: Some(note.clone()),
                created_by: actor.clone(),
                idempotency_key: None,
            },
            MovementType::Purchase,
        )
        .await
        .map_err(AppError::from)?;
        if let Some(unit_cost) = line.unit_cost {
            let stock_before = variant.stock - line.quantity;
            let new_cost = weighted_average_cost(stock_before, variant.cost, line.quantity, unit_cost, decimals)?;
            if new_cost != variant.cost {
                sqlx::query("UPDATE product_variants SET cost = $2 WHERE id = $1")
                    .bind(variant_id)
                    .bind(new_cost)
                    .execute(&mut *tx)
                    .await
                    .map_err(AppError::from)?;
                cost_changes.push(CostChange { variant_id: *variant_id, product_name: product_name.clone(), from: variant.cost, to: new_cost });
            }
            total_cost = i64::from(line.quantity)
                .checked_mul(unit_cost)
                .and_then(|line_total| total_cost.checked_add(line_total))
                .ok_or_else(overflow)?;
        }
        sqlx::query(
            "UPDATE purchase_list_items SET received_quantity = $2, received_unit_cost = COALESCE($3, received_unit_cost) WHERE id = $1",
        )
        .bind(item_id)
        .bind(received + line.quantity)
        .bind(line.unit_cost)
        .execute(&mut *tx)
        .await
        .map_err(AppError::from)?;
        if let Some(supplier_id) = supplier_id {
            sqlx::query(
                "INSERT INTO supplier_variants (supplier_id, variant_id, last_cost, last_purchase_at, created_by)
                 VALUES ($1, $2, $3, NOW(), $4)
                 ON CONFLICT (supplier_id, variant_id) DO UPDATE
                 SET last_cost = COALESCE(EXCLUDED.last_cost, supplier_variants.last_cost), last_purchase_at = NOW()",
            )
            .bind(supplier_id)
            .bind(variant_id)
            .bind(line.unit_cost)
            .bind(&by)
            .execute(&mut *tx)
            .await
            .map_err(AppError::from)?;
        }
        units += i64::from(line.quantity);
        recorded.push(json!({
            "item_id": item_id, "variant_id": variant_id, "product_name": product_name,
            "quantity": line.quantity, "unit_cost": line.unit_cost,
        }));
    }
    let still_pending: i64 = items
        .iter()
        .map(|(id, _, _, _, ordered, received)| {
            let now_received = received + by_item.get(id).map_or(0, |l| l.quantity);
            i64::from((ordered - now_received).max(0))
        })
        .sum();
    let closed = dto.close || still_pending == 0;
    // Cerrar sin que llegue nada no es una entrega (la tabla exige unidades > 0).
    let receipt_id: i32 = if nothing_more { 0 } else { sqlx::query_scalar(
        "INSERT INTO purchase_receipts (list_id, received_by, units, total_cost, closed_list, lines)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    )
    .bind(list_id)
    .bind(&by)
    .bind(i32::try_from(units).map_err(|_| overflow())?)
    .bind(total_cost)
    .bind(closed)
    .bind(serde_json::Value::Array(recorded))
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::from)? };
    // Una lista en borrador que recibe algo pasa a «pedida»; si ya llegó todo (o se cierra), a «recibida».
    let sql = if closed {
        format!("UPDATE purchase_lists SET status = 'received', received_at = NOW() WHERE id = $1 RETURNING {LIST_COLS}")
    } else {
        format!("UPDATE purchase_lists SET status = 'ordered', ordered_at = COALESCE(ordered_at, NOW()) WHERE id = $1 RETURNING {LIST_COLS}")
    };
    let after = sqlx::query_as::<_, PurchaseList>(&sql)
        .bind(list_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::from)?;
    audit_repo::insert_event(
        &mut tx,
        list_event(
            actor,
            "purchase_list_receive_partial",
            after.id,
            format!(
                "Lista de compras #{}: entrega de {units} unidades{}",
                after.id,
                if closed { " (lista cerrada)" } else { ", quedan pendientes" }
            ),
            Some(json!({ "status": { "from": list.status, "to": after.status } })),
            json!({ "receipt_id": receipt_id, "units": units, "total_cost": total_cost, "still_pending_units": still_pending, "closed": closed }),
        ),
    )
    .await
    .map_err(AppError::from)?;
    tx.commit().await.map_err(AppError::from)?;
    crate::modules::drive_sync::publish::stock_changed(pool, "recepción parcial de compra");
    let pending = if closed { Vec::new() } else { pending_lines(pool, list_id).await? };
    Ok(PartialReceiveResult { list: after, receipt_id, units, total_cost, cost_changes, pending, closed })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(item_id: i32, quantity: i32) -> ReceiveLineDto {
        ReceiveLineDto { item_id, quantity, unit_cost: None }
    }

    fn pending(list: &[(i32, i32)]) -> HashMap<i32, i32> {
        list.iter().copied().collect()
    }

    #[test]
    fn una_entrega_parcial_acepta_un_subconjunto_y_ceros() {
        let p = pending(&[(1, 10), (2, 5), (3, 8)]);
        let lines = [line(1, 4), line(2, 0)];
        let ok = validate_partial_lines(&lines, &p, 0).unwrap();
        assert_eq!(ok.len(), 1);
        assert_eq!(ok[0].item_id, 1);
    }

    #[test]
    fn rechaza_lo_que_excede_lo_pendiente_o_no_pertenece_o_se_repite() {
        let p = pending(&[(1, 10), (2, 5)]);
        assert!(validate_partial_lines(&[line(1, 11)], &p, 0).unwrap_err().to_string().contains("más unidades de las pendientes (10)"));
        assert!(validate_partial_lines(&[line(9, 1)], &p, 0).is_err());
        assert!(validate_partial_lines(&[line(1, 1), line(1, 1)], &p, 0).is_err());
        assert!(validate_partial_lines(&[line(1, 0), line(2, 0)], &p, 0).is_err());
        assert!(validate_partial_lines(&[line(1, -1)], &p, 0).is_err());
        assert!(validate_partial_lines(&[], &p, 0).is_err());
        let mut bad_cost = line(1, 1);
        bad_cost.unit_cost = Some(0);
        assert!(validate_partial_lines(&[bad_cost], &p, 0).is_err());
        // Lo ya recibido (pendiente 0) no admite más.
        assert!(validate_partial_lines(&[line(1, 1)], &pending(&[(1, 0)]), 0).is_err());
    }
}
