//! Recepción de las ediciones que trae la jornada: el campo `saleEdits[]` (venta ya enviada) y
//! el bloque `edit` de una venta editada antes de enviarse. Idempotente por `(device_id, edit_id)`.
//! Un elemento inválido o imposible de aplicar nunca frena la jornada: queda registrado con su
//! motivo y el celular lo recibe en `saleEditDecisions`.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Acquire, Postgres, Transaction};

use super::apply::{audit_edit, evaluate, Ctx, Mode, Verdict};
use super::diff::{diff, SnapItem, Snapshot};
use super::parse::{parse_edit, MAX_PER_WORKDAY, REASONS};

/// Días que una edición espera a su venta antes de rechazarse («la venta nunca llegó»).
pub const ORPHAN_DAYS: i64 = 30;
/// Quién decide cuando nadie lo hizo a mano.
pub const AUTO: &str = "automático";

pub struct Source<'a> {
    pub device_id: &'a str,
    pub export_id: &'a str,
    pub worker_id: &'a str,
    pub worker_name: &'a str,
    /// Capacidad `fractionalSales` con la que se valida lo que trae la edición.
    pub fractional_enabled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SaleEditsOutcome {
    pub received: usize,
    pub applied: usize,
    pub en_revision: usize,
    pub rejected: usize,
    pub orphan: usize,
    pub superseded: usize,
    /// Ya estaban guardadas (mismo id): no se vuelven a aplicar.
    pub duplicates: usize,
    /// Ediciones hechas antes de enviar la venta (bloque `edit`): solo se registran.
    pub folded: usize,
    /// `(id o #posición, motivo)` de lo que no se pudo ni registrar.
    pub errors: Vec<(String, String)>,
}

impl SaleEditsOutcome {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    fn count(&mut self, status: &str) {
        match status {
            "applied" => self.applied += 1,
            "en_revision" => self.en_revision += 1,
            "rejected" => self.rejected += 1,
            "orphan" => self.orphan += 1,
            "superseded" => self.superseded += 1,
            _ => {}
        }
    }
}

/// Una fila nueva de `mobile_sale_edits`.
pub(super) struct NewRow<'a> {
    pub device_id: &'a str,
    pub export_id: &'a str,
    pub worker_id: Option<&'a str>,
    pub worker_name: &'a str,
    pub edit_id: &'a str,
    pub local_id: i64,
    pub revision: i32,
    pub edited_at: DateTime<Utc>,
    pub reason: &'a str,
    pub note: Option<&'a str>,
    pub folded: bool,
    pub payload: Option<&'a Value>,
}

fn decided(status: &str) -> bool {
    matches!(status, "applied" | "rejected" | "superseded")
}

pub(super) async fn insert_row(
    tx: &mut Transaction<'_, Postgres>,
    row: &NewRow<'_>,
    verdict: &Verdict,
) -> Result<Option<i64>, sqlx::Error> {
    let is_decided = decided(verdict.status);
    let inserted: Option<i64> = sqlx::query_scalar(
        "INSERT INTO mobile_sale_edits
             (device_id, edit_id, export_id, worker_id, worker_name, source_local_id, sale_id, revision,
              edited_at, reason_code, note, status, status_note, folded, period_closed, before_json,
              after_json, changes_json, stock_delta, base_delta, payload, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
                 $21, $22, CASE WHEN $23 THEN NOW() END)
         ON CONFLICT (device_id, edit_id) DO NOTHING
         RETURNING id",
    )
    .bind(row.device_id)
    .bind(row.edit_id)
    .bind(row.export_id)
    .bind(row.worker_id)
    .bind(row.worker_name)
    .bind(row.local_id)
    .bind(verdict.sale_id)
    .bind(row.revision)
    .bind(row.edited_at)
    .bind(row.reason)
    .bind(row.note)
    .bind(verdict.status)
    .bind(verdict.note.as_deref().map(|note| note.chars().take(300).collect::<String>()))
    .bind(row.folded)
    .bind(verdict.period_closed)
    .bind(&verdict.before)
    .bind(&verdict.after)
    .bind(&verdict.changes)
    .bind(&verdict.stock_delta)
    .bind(verdict.base_delta)
    .bind(row.payload)
    .bind(is_decided.then_some(AUTO))
    .bind(is_decided)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(id) = inserted {
        register_payroll_adjustment(tx, id, verdict, row.folded).await?;
    }
    Ok(inserted)
}

/// P4b: una edición APLICADA sobre una venta de un período ya liquidado deja su diferencia como
/// ajuste de nómina pendiente (la liquidación cerrada no se toca). No hace nada en otro caso.
async fn register_payroll_adjustment(
    tx: &mut Transaction<'_, Postgres>,
    edit_row_id: i64,
    verdict: &Verdict,
    folded: bool,
) -> Result<(), sqlx::Error> {
    if verdict.status == "applied" && verdict.period_closed && !folded {
        crate::modules::payroll::edit_adjustments::register_applied_edit(tx, edit_row_id).await?;
    }
    Ok(())
}

/// Cambia el estado de una edición ya guardada (huérfana que encontró su venta, o decisión a mano).
pub(super) async fn update_row(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    verdict: &Verdict,
    decided_by: &str,
) -> Result<(), sqlx::Error> {
    let is_decided = decided(verdict.status);
    sqlx::query(
        "UPDATE mobile_sale_edits
            SET status = $2, status_note = $3, sale_id = COALESCE($4, sale_id), period_closed = $5,
                before_json = COALESCE($6, before_json), after_json = COALESCE($7, after_json),
                changes_json = COALESCE($8, changes_json), stock_delta = COALESCE($9, stock_delta),
                base_delta = $10,
                decided_by = CASE WHEN $12 THEN $11 END, decided_at = CASE WHEN $12 THEN NOW() END
          WHERE id = $1",
    )
    .bind(id)
    .bind(verdict.status)
    .bind(verdict.note.as_deref().map(|note| note.chars().take(300).collect::<String>()))
    .bind(verdict.sale_id)
    .bind(verdict.period_closed)
    .bind(&verdict.before)
    .bind(&verdict.after)
    .bind(&verdict.changes)
    .bind(&verdict.stock_delta)
    .bind(verdict.base_delta)
    .bind(decided_by)
    .bind(is_decided)
    .execute(&mut **tx)
    .await?;
    register_payroll_adjustment(tx, id, verdict, false).await?;
    Ok(())
}

/// Auditoría de lo que resolvió la importación (aplicada, en revisión o rechazada).
async fn audit_auto(
    tx: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    edit_id: &str,
    verdict: &Verdict,
) -> Result<(), sqlx::Error> {
    let (action, text) = match verdict.status {
        "applied" => ("edit_mobile_sale", "aplicada"),
        "en_revision" => ("hold_mobile_sale_edit", "en revisión"),
        "rejected" => ("reject_mobile_sale_edit", "rechazada"),
        _ => return Ok(()),
    };
    audit_edit(
        tx,
        action,
        Some(source.worker_name.to_string()),
        edit_id,
        verdict.sale_id,
        format!(
            "Edición móvil {edit_id} {text}{}",
            verdict.note.as_deref().map(|n| format!(": {n}")).unwrap_or_default()
        ),
        json!({
            "device_id": source.device_id,
            "export_id": source.export_id,
            "status": verdict.status,
            "base_delta": verdict.base_delta,
            "stock_delta": verdict.stock_delta,
            "changes": verdict.changes,
        }),
    )
    .await
}

/// Punto de entrada desde la importación de la jornada (después de importar ventas y fiados).
/// Una jornada sin `saleEdits` ni `edit` no escribe nada.
pub async fn import_from_payload(
    tx: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    payload: &Value,
) -> SaleEditsOutcome {
    let mut outcome = SaleEditsOutcome::default();
    // 1. Ediciones hechas antes de enviar la venta: solo se registran.
    if let Some(sales) = payload.get("sales").and_then(Value::as_array) {
        for sale in sales.iter().filter(|sale| sale.get("edit").is_some_and(Value::is_object)) {
            let Ok(mut sp) = tx.begin().await else {
                outcome.errors.push(("#edit".into(), "No se pudo registrar la edición".into()));
                continue;
            };
            match fold_inline(&mut sp, source, payload, sale, &mut outcome).await {
                Ok(()) => {
                    if sp.commit().await.is_err() {
                        outcome.errors.push(("#edit".into(), "No se pudo registrar la edición".into()));
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, "edit de venta sin registrar");
                    let _ = sp.rollback().await;
                    outcome.errors.push(("#edit".into(), "No se pudo registrar la edición".into()));
                }
            }
        }
    }

    // 2. Las que esperaban su venta: puede haber llegado en esta jornada.
    match retry_orphans(tx, Some(source.device_id), source.fractional_enabled).await {
        Ok(retried) => merge(&mut outcome, retried),
        Err(error) => tracing::warn!(%error, "ediciones huérfanas sin reintentar"),
    }

    // 3. Las de esta jornada.
    let list = match payload.get("saleEdits") {
        None | Some(Value::Null) => return outcome,
        Some(Value::Array(list)) => list,
        Some(_) => {
            outcome.errors.push(("#campo".into(), "saleEdits debe ser una lista".into()));
            return outcome;
        }
    };
    let mut indexed: Vec<(usize, &Value)> = list.iter().enumerate().collect();
    // En orden de revisión por venta: así «mayor revisión gana» no depende del orden del archivo.
    indexed.sort_by_key(|(index, raw)| {
        (
            raw.get("localId").and_then(Value::as_i64).unwrap_or(0),
            raw.get("revision").and_then(Value::as_i64).unwrap_or(0),
            *index,
        )
    });
    for (index, raw) in indexed {
        outcome.received += 1;
        let Ok(mut sp) = tx.begin().await else {
            outcome.errors.push((format!("#{index}"), "No se pudo guardar la edición".into()));
            continue;
        };
        match handle_one(&mut sp, source, payload, raw, index, &mut outcome).await {
            Ok(()) => {
                if sp.commit().await.is_err() {
                    outcome.errors.push((format!("#{index}"), "No se pudo guardar la edición".into()));
                }
            }
            Err(error) => {
                // Sin nada guardado: el celular reenvía la edición en su próxima jornada.
                tracing::warn!(%error, index, "saleEdits sin guardar");
                let _ = sp.rollback().await;
                outcome.errors.push((format!("#{index}"), "No se pudo guardar la edición".into()));
            }
        }
    }
    outcome
}

fn merge(outcome: &mut SaleEditsOutcome, other: SaleEditsOutcome) {
    outcome.applied += other.applied;
    outcome.en_revision += other.en_revision;
    outcome.rejected += other.rejected;
    outcome.superseded += other.superseded;
}

async fn handle_one(
    sp: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    payload: &Value,
    raw: &Value,
    index: usize,
    outcome: &mut SaleEditsOutcome,
) -> Result<(), sqlx::Error> {
    let parsed = match parse_edit(raw) {
        Ok(parsed) => parsed,
        Err(invalid) => {
            let Some(id) = invalid.id else {
                outcome.errors.push((format!("#{index}"), invalid.reason));
                return Ok(());
            };
            let verdict = Verdict::of("rejected", format!("Edición inválida: {}", invalid.reason));
            let row = NewRow {
                device_id: source.device_id,
                export_id: source.export_id,
                worker_id: Some(source.worker_id),
                worker_name: source.worker_name,
                edit_id: &id,
                local_id: invalid.local_id.unwrap_or(0),
                revision: invalid.revision.unwrap_or(1),
                edited_at: Utc::now(),
                reason: "other",
                note: None,
                folded: false,
                payload: Some(raw),
            };
            if insert_row(sp, &row, &verdict).await?.is_some() {
                outcome.count("rejected");
                audit_auto(sp, source, &id, &verdict).await?;
            } else {
                outcome.duplicates += 1;
            }
            return Ok(());
        }
    };
    let known: Option<String> = sqlx::query_scalar(
        "SELECT status FROM mobile_sale_edits WHERE device_id = $1 AND edit_id = $2",
    )
    .bind(source.device_id)
    .bind(&parsed.id)
    .fetch_optional(&mut **sp)
    .await?;
    if known.is_some() {
        outcome.duplicates += 1;
        return Ok(());
    }
    let verdict = if index >= MAX_PER_WORKDAY {
        Verdict::of("rejected", format!("La jornada admite hasta {MAX_PER_WORKDAY} ediciones"))
    } else {
        let ctx = Ctx {
            device_id: source.device_id,
            export_id: source.export_id,
            worker_name: source.worker_name,
            payload,
            fractional_enabled: source.fractional_enabled,
        };
        evaluate(sp, &ctx, &parsed, Mode::Auto).await?
    };
    let row = NewRow {
        device_id: source.device_id,
        export_id: source.export_id,
        worker_id: Some(source.worker_id),
        worker_name: source.worker_name,
        edit_id: &parsed.id,
        local_id: parsed.local_id,
        revision: parsed.revision,
        edited_at: parsed.edited_at,
        reason: &parsed.reason,
        note: parsed.note.as_deref(),
        folded: false,
        payload: Some(raw),
    };
    insert_row(sp, &row, &verdict).await?;
    outcome.count(verdict.status);
    audit_auto(sp, source, &parsed.id, &verdict).await
}

/// Reintenta las ediciones huérfanas (de un celular o de todos). Pasados [`ORPHAN_DAYS`] días
/// sin que llegue su venta se rechazan con motivo.
pub async fn retry_orphans(
    tx: &mut Transaction<'_, Postgres>,
    device_id: Option<&str>,
    fractional_enabled: bool,
) -> Result<SaleEditsOutcome, sqlx::Error> {
    #[derive(sqlx::FromRow)]
    struct Orphan {
        id: i64,
        device_id: String,
        export_id: String,
        worker_id: Option<String>,
        worker_name: Option<String>,
        payload: Option<Value>,
        expired: bool,
    }
    let orphans: Vec<Orphan> = sqlx::query_as(
        "SELECT id, device_id, export_id, worker_id, worker_name, payload,
                (received_at < NOW() - make_interval(days => $2)) AS expired
           FROM mobile_sale_edits
          WHERE status = 'orphan' AND ($1::text IS NULL OR device_id = $1)
          ORDER BY id LIMIT 200",
    )
    .bind(device_id)
    .bind(ORPHAN_DAYS as i32)
    .fetch_all(&mut **tx)
    .await?;
    let mut outcome = SaleEditsOutcome::default();
    for orphan in orphans {
        let worker_name = orphan.worker_name.clone().unwrap_or_default();
        let source = Source {
            device_id: &orphan.device_id,
            export_id: &orphan.export_id,
            worker_id: orphan.worker_id.as_deref().unwrap_or(""),
            worker_name: &worker_name,
            fractional_enabled,
        };
        let parsed = orphan.payload.as_ref().and_then(|raw| parse_edit(raw).ok());
        let verdict = match (&parsed, orphan.expired) {
            (None, _) => Verdict::of("rejected", "La edición guardada no se puede leer"),
            (Some(_), true) => Verdict::of(
                "rejected",
                format!("La venta no llegó al PC en {ORPHAN_DAYS} días: la edición no se pudo aplicar"),
            ),
            (Some(parsed), false) => {
                let mut sp = tx.begin().await?;
                let ctx = Ctx {
                    device_id: &orphan.device_id,
                    export_id: &orphan.export_id,
                    worker_name: &worker_name,
                    payload: &Value::Null,
                    fractional_enabled,
                };
                match evaluate(&mut sp, &ctx, parsed, Mode::Auto).await {
                    Ok(verdict) if verdict.status == "orphan" => {
                        sp.commit().await?;
                        continue;
                    }
                    Ok(verdict) => {
                        sp.commit().await?;
                        verdict
                    }
                    Err(error) => {
                        tracing::warn!(%error, id = orphan.id, "edición huérfana sin reintentar");
                        let _ = sp.rollback().await;
                        continue;
                    }
                }
            }
        };
        update_row(tx, orphan.id, &verdict, AUTO).await?;
        let edit_id: String = sqlx::query_scalar("SELECT edit_id FROM mobile_sale_edits WHERE id = $1")
            .bind(orphan.id)
            .fetch_one(&mut **tx)
            .await?;
        audit_auto(tx, &source, &edit_id, &verdict).await?;
        outcome.count(verdict.status);
    }
    Ok(outcome)
}

/// Snapshot de una venta del archivo (con la forma del celular) para el antes/después del camino 1.
fn snapshot_of_sale(sale: &Value, credit: i64) -> Option<Snapshot> {
    let items = sale
        .get("items")?
        .as_array()?
        .iter()
        .filter_map(|item| {
            Some(SnapItem {
                barcode: item.get("barcode")?.as_str()?.to_string(),
                name: item.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                // Línea fraccionaria: `quantity` es el centinela 0 y manda `quantity_milli`.
                quantity: match item.get("quantity_milli").and_then(Value::as_i64).filter(|m| m % 1000 != 0) {
                    Some(milli) => (milli + 999) / 1000,
                    None => item.get("quantity")?.as_i64()?,
                },
                quantity_milli: item.get("quantity_milli").and_then(Value::as_i64).filter(|m| m % 1000 != 0),
                unit_price: item.get("unit_price").and_then(Value::as_i64).unwrap_or(0),
                discount: item.get("discount").and_then(Value::as_i64).unwrap_or(0),
            })
        })
        .collect();
    let paid = sale
        .get("payments")
        .and_then(Value::as_array)
        .map_or(0, |list| list.iter().filter_map(|p| p.get("amount").and_then(Value::as_i64)).sum());
    Some(
        Snapshot {
            total: sale.get("total")?.as_i64()?,
            discount: sale.get("discount").and_then(Value::as_i64).unwrap_or(0),
            notes: sale
                .get("observations")
                .and_then(Value::as_str)
                .map(str::to_string)
                .filter(|note| !note.trim().is_empty()),
            paid,
            credit,
            items,
        }
        .merged(),
    )
}

/// Camino 1: la venta ya llegó con sus valores nuevos; aquí solo queda el rastro «Editada».
async fn fold_inline(
    sp: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    payload: &Value,
    sale: &Value,
    outcome: &mut SaleEditsOutcome,
) -> Result<(), sqlx::Error> {
    let Some(block) = sale.get("edit") else { return Ok(()) };
    let Some(edit_id) = block
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty() && id.chars().count() <= 100)
    else {
        return Ok(());
    };
    let Some(revision) = block
        .get("revision")
        .and_then(Value::as_i64)
        .filter(|n| (1..=10_000).contains(n))
        .and_then(|n| i32::try_from(n).ok())
    else {
        return Ok(());
    };
    let Some(source_sale_id) = sale.get("id").and_then(Value::as_str) else { return Ok(()) };
    let found: Option<(i32, Option<i64>)> = sqlx::query_as(
        "SELECT sale_id, source_local_id FROM imported_workday_sales
          WHERE device_id = $1 AND source_sale_id = $2",
    )
    .bind(source.device_id)
    .bind(source_sale_id)
    .fetch_optional(&mut **sp)
    .await?;
    // La venta no entró (rechazada u omitida): no hay nada que marcar.
    let Some((sale_id, local_id)) = found else { return Ok(()) };
    let known: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM mobile_sale_edits WHERE device_id = $1 AND edit_id = $2",
    )
    .bind(source.device_id)
    .bind(edit_id)
    .fetch_optional(&mut **sp)
    .await?;
    if known.is_some() {
        return Ok(());
    }
    let edited_at = block
        .get("edited_at")
        .or_else(|| block.get("editedAt"))
        .and_then(Value::as_str)
        .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
        .map_or_else(Utc::now, |date| date.with_timezone(&Utc));
    let reason = block
        .get("reason")
        .and_then(Value::as_str)
        .filter(|reason| REASONS.contains(reason))
        .unwrap_or("other");
    let note = block
        .get("note")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|note| !note.is_empty())
        .map(|note| note.chars().take(300).collect::<String>());
    let credit: i64 = payload
        .get("creditSales")
        .and_then(Value::as_array)
        .map_or(0, |list| {
            list.iter()
                .filter(|credit| credit.get("saleId").and_then(Value::as_str) == Some(source_sale_id))
                .filter_map(|credit| credit.get("amount").and_then(Value::as_i64))
                .sum()
        });
    let after = snapshot_of_sale(sale, credit);
    let before = block.get("previous").and_then(Snapshot::from_phone);
    let mut verdict = Verdict::of(
        "applied",
        "Editada en el celular antes de enviarse: la venta llegó con los valores nuevos",
    );
    verdict.sale_id = Some(sale_id);
    verdict.before = before.as_ref().and_then(|snap| serde_json::to_value(snap).ok());
    verdict.after = after.as_ref().and_then(|snap| serde_json::to_value(snap).ok());
    if let (Some(before), Some(after)) = (&before, &after) {
        verdict.changes = Some(diff(before, after));
        verdict.base_delta = after.total - before.total;
    }
    verdict.stock_delta = Some(json!([]));
    let row = NewRow {
        device_id: source.device_id,
        export_id: source.export_id,
        worker_id: Some(source.worker_id),
        worker_name: source.worker_name,
        edit_id,
        local_id: local_id.unwrap_or(0).max(1),
        revision,
        edited_at,
        reason,
        note: note.as_deref(),
        folded: true,
        payload: None,
    };
    if insert_row(sp, &row, &verdict).await?.is_some() {
        sqlx::query(
            "UPDATE imported_workday_sales SET revision = GREATEST(revision, $3), last_edit_at = $4
              WHERE device_id = $1 AND source_sale_id = $2",
        )
        .bind(source.device_id)
        .bind(source_sale_id)
        .bind(revision)
        .bind(edited_at)
        .execute(&mut **sp)
        .await?;
        outcome.folded += 1;
    }
    Ok(())
}

