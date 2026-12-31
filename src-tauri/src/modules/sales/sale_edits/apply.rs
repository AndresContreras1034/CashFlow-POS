//! Evaluar y aplicar una edición sobre una venta ya importada.
//!
//! `evaluate` decide el destino de la edición y, solo si es `applied`, escribe: reemplaza líneas
//! y pagos, mueve el stock por la diferencia exacta (en unidades base), ajusta el fiado y la
//! revisión de la venta. Todo dentro de la transacción del llamador (la jornada o la decisión del
//! administrador): si algo falla, nada queda a medias.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};

use super::diff::{diff, SnapItem, Snapshot};
use super::parse::ParsedEdit;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::inventory::{
    dto::{StockEntryMilliDto, StockOutMilliDto},
    models::MovementType,
    repository as inventory_repository,
};
use crate::modules::sales::workday_import::{plan_edit, EditPlan, PlanError, PlannedLine};
use crate::modules::seller_reports::validation::already_returned;
use crate::types::quantity::format_qty;

/// Segundos de diferencia aceptados entre la hora declarada por el celular y la de la venta.
const CREATED_AT_TOLERANCE_SECS: i64 = 2;

pub struct Ctx<'a> {
    pub device_id: &'a str,
    /// Jornada que trae la edición.
    pub export_id: &'a str,
    pub worker_name: &'a str,
    /// La jornada que trae la edición (para comparar precios); `Null` = catálogo actual.
    pub payload: &'a Value,
    /// Capacidad `fractionalSales`: con 0 una línea con fracción se rechaza.
    pub fractional_enabled: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    /// Importación de la jornada: lo que necesita al administrador queda «en revisión».
    Auto,
    /// El administrador decidió aplicarla: no la frenan el período liquidado ni el stock negativo.
    Admin,
}

#[derive(Debug, Clone)]
pub struct Verdict {
    /// `applied` | `orphan` | `en_revision` | `rejected` | `superseded`.
    pub status: &'static str,
    pub note: Option<String>,
    pub sale_id: Option<i32>,
    pub before: Option<Value>,
    pub after: Option<Value>,
    pub changes: Option<Value>,
    pub stock_delta: Option<Value>,
    pub base_delta: i64,
    pub period_closed: bool,
}

impl Verdict {
    pub fn of(status: &'static str, note: impl Into<String>) -> Self {
        Self {
            status,
            note: Some(note.into()),
            sale_id: None,
            before: None,
            after: None,
            changes: None,
            stock_delta: None,
            base_delta: 0,
            period_closed: false,
        }
    }

    fn for_sale(mut self, sale_id: i32) -> Self {
        self.sale_id = Some(sale_id);
        self
    }
}

#[derive(Debug, sqlx::FromRow)]
struct SaleRow {
    sale_id: i32,
    source_sale_id: String,
    source_export_id: String,
    source_invoice: String,
    status: String,
    created_at: DateTime<Utc>,
    total: i64,
    customer_id: Option<i32>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct OldLine {
    id: i32,
    variant_id: i32,
    quantity_milli: i64,
    unit_price: i64,
    discount: i64,
    name: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct VariantInfo {
    id: i32,
    barcode: String,
    name: String,
    stock_milli: i64,
    allow_negative: bool,
}

#[derive(Debug, sqlx::FromRow)]
struct FiadoRow {
    id: i64,
    status: String,
    source_sale_id: Option<String>,
    credit_date: NaiveDate,
}

enum RowOp {
    Update(i32, PlannedLine),
    Insert(PlannedLine),
    Delete(i32),
}

fn snapshot_of_lines<'a>(
    lines: impl Iterator<Item = (i32, i64, i64, i64)> + 'a,
    info: &HashMap<i32, VariantInfo>,
    total: i64,
    discount: i64,
    notes: Option<String>,
    paid: i64,
    credit: i64,
) -> Snapshot {
    let items = lines
        .map(|(variant_id, quantity_milli, unit_price, line_discount)| {
            let known = info.get(&variant_id);
            SnapItem {
                barcode: known
                    .map(|v| v.barcode.clone())
                    .filter(|code| !code.is_empty())
                    .unwrap_or_else(|| format!("variante-{variant_id}")),
                name: known.map(|v| v.name.clone()).unwrap_or_default(),
                quantity: (quantity_milli + 999) / 1000,
                quantity_milli: (quantity_milli % 1000 != 0).then_some(quantity_milli),
                unit_price,
                discount: line_discount,
            }
        })
        .collect();
    Snapshot { total, discount, notes, paid, credit, items }.merged()
}

/// Una edición cuya venta no está en el PC: huérfana (se reintenta) o rechazada si la venta
/// ya se sabe perdida (rechazada al importarla o descartada por el administrador).
async fn missing_sale(
    tx: &mut Transaction<'_, Postgres>,
    ctx: &Ctx<'_>,
    edit: &ParsedEdit,
) -> Result<Verdict, sqlx::Error> {
    let suffix = edit.local_id.to_string();
    let rejected: Option<String> = sqlx::query_scalar::<_, Option<String>>(
        "SELECT r->>'reason'
           FROM workday_sales_imports w
           CROSS JOIN LATERAL jsonb_array_elements(COALESCE(w.result->'rejected', '[]'::jsonb)) r
          WHERE w.device_id = $1 AND COALESCE((r->>'retryable')::boolean, TRUE) = FALSE
            AND regexp_replace(r->>'source_sale_id', '^.*-', '') = $2
          LIMIT 1",
    )
    .bind(ctx.device_id)
    .bind(&suffix)
    .fetch_optional(&mut **tx)
    .await?
    .flatten();
    if let Some(reason) = rejected {
        return Ok(Verdict::of(
            "rejected",
            format!("La venta #{} fue rechazada al importarla: {reason}", edit.local_id),
        ));
    }
    let dismissed: Option<String> = sqlx::query_scalar(
        "SELECT reason FROM workday_sale_dismissals
          WHERE device_id = $1 AND regexp_replace(source_sale_id, '^.*-', '') = $2 LIMIT 1",
    )
    .bind(ctx.device_id)
    .bind(&suffix)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(reason) = dismissed {
        return Ok(Verdict::of(
            "rejected",
            format!("La venta #{} fue descartada en el PC: {reason}", edit.local_id),
        ));
    }
    Ok(Verdict::of(
        "orphan",
        format!(
            "La venta #{} de este celular aún no está en el PC: se reintenta con cada jornada",
            edit.local_id
        ),
    ))
}

pub async fn evaluate(
    tx: &mut Transaction<'_, Postgres>,
    ctx: &Ctx<'_>,
    edit: &ParsedEdit,
    mode: Mode,
) -> Result<Verdict, sqlx::Error> {
    // 1. La venta del PC.
    let candidates: Vec<SaleRow> = sqlx::query_as(
        "SELECT i.sale_id, i.source_sale_id, i.source_export_id, i.source_invoice,
                s.status::text AS status, s.created_at, s.total, s.customer_id
           FROM imported_workday_sales i JOIN sales s ON s.id = i.sale_id
          WHERE i.device_id = $1 AND i.source_local_id = $2
          ORDER BY s.created_at DESC, i.sale_id DESC",
    )
    .bind(ctx.device_id)
    .bind(edit.local_id)
    .fetch_all(&mut **tx)
    .await?;
    let position = edit
        .sale_created_at
        .and_then(|at| {
            candidates
                .iter()
                .position(|c| (c.created_at - at).num_seconds().abs() <= CREATED_AT_TOLERANCE_SECS)
        })
        .or(if candidates.is_empty() { None } else { Some(0) });
    let Some(position) = position else {
        return missing_sale(tx, ctx, edit).await;
    };
    let row = &candidates[position];
    let sale_id = row.sale_id;
    // Una edición a la vez por venta.
    sqlx::query("SELECT 1 FROM sales WHERE id = $1 FOR UPDATE")
        .bind(sale_id)
        .execute(&mut **tx)
        .await?;
    let current_revision: i32 = sqlx::query_scalar(
        "SELECT revision FROM imported_workday_sales WHERE device_id = $1 AND source_sale_id = $2",
    )
    .bind(ctx.device_id)
    .bind(&row.source_sale_id)
    .fetch_one(&mut **tx)
    .await?;

    // 2. Orden de revisiones.
    if edit.revision <= current_revision {
        return Ok(Verdict::of(
            "superseded",
            format!(
                "Ya se aplicó la revisión {current_revision} de esta venta (esta es la {})",
                edit.revision
            ),
        )
        .for_sale(sale_id));
    }
    // 3. Venta editable.
    if row.status != "completed" {
        return Ok(Verdict::of("rejected", "La venta está anulada en el PC: no se puede editar").for_sale(sale_id));
    }
    // 4. Coherencia: es la misma venta que el celular editó (hora y total como llegaron al PC).
    let first_before: Option<Value> = sqlx::query_scalar::<_, Option<Value>>(
        "SELECT before_json FROM mobile_sale_edits
          WHERE sale_id = $1 AND status = 'applied' AND folded = FALSE
          ORDER BY revision ASC LIMIT 1",
    )
    .bind(sale_id)
    .fetch_optional(&mut **tx)
    .await?
    .flatten();
    let original_total = first_before
        .as_ref()
        .and_then(|before| before.get("total"))
        .and_then(Value::as_i64)
        .unwrap_or(row.total);
    let time_ok = edit
        .sale_created_at
        .is_none_or(|at| (row.created_at - at).num_seconds().abs() <= CREATED_AT_TOLERANCE_SECS);
    let total_ok = edit.sale_total.is_none_or(|total| total == original_total);
    if !time_ok || !total_ok {
        return Ok(Verdict::of(
            "rejected",
            "La venta del PC no coincide con la del celular (fecha o total distintos): no se aplica",
        )
        .for_sale(sale_id));
    }

    // 5. Fiado actual y abonos.
    let fiado: Option<FiadoRow> = sqlx::query_as(
        "SELECT id, status, source_sale_id, credit_date FROM fiados
          WHERE device_id = $1 AND source_sale_id = $2 AND status = 'active'
          ORDER BY id DESC LIMIT 1 FOR UPDATE",
    )
    .bind(ctx.device_id)
    .bind(&row.source_sale_id)
    .fetch_optional(&mut **tx)
    .await?;
    let (old_credit, paid_in): (i64, i64) = match &fiado {
        Some(f) => {
            let total: i64 = sqlx::query_scalar("SELECT total FROM fiados WHERE id = $1")
                .bind(f.id)
                .fetch_one(&mut **tx)
                .await?;
            let paid: i64 = sqlx::query_scalar(
                "SELECT COALESCE(SUM(amount), 0)::bigint FROM fiado_payments
                  WHERE fiado_id = $1 AND status = 'active'",
            )
            .bind(f.id)
            .fetch_one(&mut **tx)
            .await?;
            // Lo devuelto ya bajó la deuda: el fiado nuevo no puede quedar por debajo de eso más lo abonado.
            let returned: i64 = sqlx::query_scalar("SELECT returned FROM fiados WHERE id = $1")
                .bind(f.id)
                .fetch_one(&mut **tx)
                .await?;
            (total, paid + returned)
        }
        None => (0, 0),
    };
    let new_credit = edit.credit.as_ref().map_or(0, |credit| credit.amount);
    if new_credit > 0 && new_credit < paid_in {
        return Ok(Verdict::of(
            "rejected",
            format!("El fiado nuevo ({new_credit}) es menor que lo ya abonado o devuelto ({paid_in}): no se aplica"),
        )
        .for_sale(sale_id));
    }

    // 6. La venta nueva, validada con las mismas reglas que la importación.
    let mut sale_json = edit.sale.clone();
    if let Some(object) = sale_json.as_object_mut() {
        object.insert("id".into(), json!(row.source_sale_id));
        object.insert("invoice".into(), json!(row.source_invoice));
        object.insert("created_at".into(), json!(row.created_at.to_rfc3339()));
        object.insert("status".into(), json!("completed"));
        object.remove("customer_key");
    }
    let plan: EditPlan = match plan_edit(
        tx,
        ctx.device_id,
        &row.source_export_id,
        ctx.payload,
        sale_json,
        new_credit,
        ctx.fractional_enabled,
    )
    .await
    {
        Ok(plan) => plan,
        Err(PlanError::Rejected(reason)) => {
            return Ok(Verdict::of("rejected", reason).for_sale(sale_id));
        }
        Err(PlanError::Database(error)) => return Err(error),
    };

    // 7. Antes (de la base) y después, y la diferencia exacta de stock.
    let old_lines: Vec<OldLine> = sqlx::query_as(
        "SELECT si.id, si.variant_id, si.quantity_milli, si.unit_price, si.discount,
                p.name
           FROM sale_items si
           JOIN product_variants v ON v.id = si.variant_id
           JOIN products p ON p.id = v.product_id
          WHERE si.sale_id = $1 ORDER BY si.id",
    )
    .bind(sale_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut variant_ids: BTreeSet<i32> = old_lines.iter().map(|l| l.variant_id).collect();
    variant_ids.extend(plan.lines.iter().map(|l| l.variant_id));
    let ids: Vec<i32> = variant_ids.iter().copied().collect();
    let infos: Vec<VariantInfo> = sqlx::query_as(
        "SELECT v.id, COALESCE(v.barcode, '') AS barcode, p.name, v.stock_milli, v.allow_negative
           FROM product_variants v JOIN products p ON p.id = v.product_id
          WHERE v.id = ANY($1) ORDER BY v.id",
    )
    .bind(&ids)
    .fetch_all(&mut **tx)
    .await?;
    let info: HashMap<i32, VariantInfo> = infos.into_iter().map(|v| (v.id, v)).collect();

    let (old_notes, old_paid): (Option<String>, i64) = (
        sqlx::query_scalar("SELECT notes FROM sales WHERE id = $1")
            .bind(sale_id)
            .fetch_one(&mut **tx)
            .await?,
        sqlx::query_scalar("SELECT COALESCE(SUM(amount), 0)::bigint FROM sale_payments WHERE sale_id = $1")
            .bind(sale_id)
            .fetch_one(&mut **tx)
            .await?,
    );
    let old_discount: i64 = sqlx::query_scalar("SELECT discount FROM sales WHERE id = $1")
        .bind(sale_id)
        .fetch_one(&mut **tx)
        .await?;
    let before = snapshot_of_lines(
        old_lines.iter().map(|l| (l.variant_id, l.quantity_milli, l.unit_price, l.discount)),
        &info,
        row.total,
        old_discount,
        old_notes.filter(|n| !n.trim().is_empty()),
        old_paid,
        old_credit,
    );
    let after = snapshot_of_lines(
        plan.lines.iter().map(|l| (l.variant_id, l.quantity_milli, l.unit_price, l.discount)),
        &info,
        plan.total,
        plan.discount,
        plan.notes.clone().filter(|n| !n.trim().is_empty()),
        plan.payments.iter().map(|p| p.amount).sum(),
        new_credit,
    );
    let changes = diff(&before, &after);

    let mut old_by_variant: BTreeMap<i32, i64> = BTreeMap::new();
    for line in &old_lines {
        *old_by_variant.entry(line.variant_id).or_default() += line.quantity_milli;
    }
    let mut new_by_variant: BTreeMap<i32, i64> = BTreeMap::new();
    for line in &plan.lines {
        *new_by_variant.entry(line.variant_id).or_default() += line.quantity_milli;
    }
    let mut delta: BTreeMap<i32, i64> = BTreeMap::new();
    for variant in &variant_ids {
        let change = new_by_variant.get(variant).copied().unwrap_or(0)
            - old_by_variant.get(variant).copied().unwrap_or(0);
        if change != 0 {
            delta.insert(*variant, change);
        }
    }
    let stock_delta = Value::Array(
        delta
            .iter()
            .map(|(variant, change)| {
                let known = info.get(variant);
                // `delta` en unidades (igual que siempre cuando es entero) y, solo si hay fracción,
                // `delta_milli` con el valor exacto.
                let mut entry = json!({
                    "variant_id": variant,
                    "barcode": known.map(|v| v.barcode.clone()).unwrap_or_default(),
                    "name": known.map(|v| v.name.clone()).unwrap_or_default(),
                    "delta": change / 1000,
                });
                if change % 1000 != 0 {
                    entry["delta_milli"] = json!(change);
                }
                entry
            })
            .collect(),
    );
    let base_delta = plan.total - row.total;
    let mut verdict = Verdict {
        status: "applied",
        note: None,
        sale_id: Some(sale_id),
        before: serde_json::to_value(&before).ok(),
        after: serde_json::to_value(&after).ok(),
        changes: Some(changes),
        stock_delta: Some(stock_delta),
        base_delta,
        period_closed: false,
    };
    if !plan.price_warnings.is_empty() || !plan.units_warnings.is_empty() {
        if let Some(Value::Object(after_json)) = verdict.after.as_mut() {
            after_json.insert("price_warnings".into(), json!(plan.price_warnings));
            after_json.insert("units_warnings".into(), json!(plan.units_warnings));
        }
    }

    // 8. Lo ya devuelto de esta venta no puede quedar por encima de lo que deja la edición.
    for variant in &variant_ids {
        let kept = new_by_variant.get(variant).copied().unwrap_or(0);
        let returned = already_returned(tx, sale_id, *variant, -1)
            .await
            .map_err(|_| sqlx::Error::Protocol("no se pudo leer lo devuelto de la venta".into()))?;
        if kept < returned {
            let name = info.get(variant).map(|v| v.name.as_str()).unwrap_or("un producto");
            return Ok(Verdict {
                status: "rejected",
                note: Some(format!(
                    "«{name}»: la venta ya tiene {} devueltas y la edición deja {}",
                    format_qty(returned),
                    format_qty(kept)
                )),
                ..verdict
            });
        }
    }

    // 9. Cómo cambian las líneas guardadas (las devoluciones apuntan a líneas concretas).
    let returned_rows: HashMap<i32, i64> = sqlx::query_as::<_, (i32, i64)>(
        "SELECT ri.sale_item_id, SUM(ri.quantity_milli)::bigint
           FROM sale_return_items ri JOIN sale_returns sr ON sr.id = ri.return_id
          WHERE sr.sale_id = $1 AND sr.status = 'confirmed' GROUP BY ri.sale_item_id",
    )
    .bind(sale_id)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    let referenced: BTreeSet<i32> = sqlx::query_scalar::<_, i32>(
        "SELECT DISTINCT ri.sale_item_id
           FROM sale_return_items ri JOIN sale_returns sr ON sr.id = ri.return_id
          WHERE sr.sale_id = $1",
    )
    .bind(sale_id)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    let mut ops: Vec<RowOp> = Vec::new();
    for variant in &variant_ids {
        let olds: Vec<&OldLine> = old_lines.iter().filter(|l| l.variant_id == *variant).collect();
        let news: Vec<&PlannedLine> = plan.lines.iter().filter(|l| l.variant_id == *variant).collect();
        for index in 0..olds.len().max(news.len()) {
            match (olds.get(index), news.get(index)) {
                (Some(old), Some(new)) => {
                    let returned = returned_rows.get(&old.id).copied().unwrap_or(0);
                    if new.quantity_milli < returned {
                        return Ok(Verdict {
                            status: "rejected",
                            note: Some(format!(
                                "«{}»: la línea tiene {} devueltas y la edición deja {}",
                                old.name,
                                format_qty(returned),
                                format_qty(new.quantity_milli)
                            )),
                            ..verdict
                        });
                    }
                    ops.push(RowOp::Update(old.id, (*new).clone()));
                }
                (None, Some(new)) => ops.push(RowOp::Insert((*new).clone())),
                (Some(old), None) => {
                    if referenced.contains(&old.id) {
                        return Ok(Verdict {
                            status: "rejected",
                            note: Some(format!(
                                "«{}» tiene devoluciones registradas: no se puede quitar de la venta",
                                old.name
                            )),
                            ..verdict
                        });
                    }
                    ops.push(RowOp::Delete(old.id));
                }
                (None, None) => {}
            }
        }
    }

    // 10. El fiado nuevo no puede chocar con otro id ya usado.
    let mut reactivate: Option<i64> = None;
    if new_credit > 0 && fiado.is_none() {
        if let Some(credit) = &edit.credit {
            let clash: Option<FiadoRow> = sqlx::query_as(
                "SELECT id, status, source_sale_id, credit_date FROM fiados
                  WHERE device_id = $1 AND source_credit_id = $2 FOR UPDATE",
            )
            .bind(ctx.device_id)
            .bind(&credit.id)
            .fetch_optional(&mut **tx)
            .await?;
            if let Some(clash) = clash {
                // Solo vuelve el fiado que quitó otra edición: el que anuló la oficina a mano se queda anulado.
                let void_reason: Option<String> = sqlx::query_scalar("SELECT void_reason FROM fiados WHERE id = $1")
                    .bind(clash.id)
                    .fetch_one(&mut **tx)
                    .await?;
                if clash.source_sale_id.as_deref() == Some(row.source_sale_id.as_str())
                    && clash.status == "voided"
                    && void_reason.as_deref() == Some("Edición de venta")
                {
                    reactivate = Some(clash.id);
                } else {
                    return Ok(Verdict {
                        status: "rejected",
                        note: Some("El id del fiado ya existe en otra venta: no se aplica".to_string()),
                        ..verdict
                    });
                }
            }
        }
    }

    // 11. Lo que no se aplica solo.
    let sale_date: NaiveDate = sqlx::query_scalar(
        "SELECT (created_at AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1))::date
           FROM sales WHERE id = $1",
    )
    .bind(sale_id)
    .fetch_one(&mut **tx)
    .await?;
    let period_closed: bool = sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM payroll_settlements p
               JOIN workday_sales_imports x ON x.worker_id = p.worker_id
              WHERE x.device_id = $1 AND x.export_id = $2
                AND $3 BETWEEN p.period_start AND p.period_end)",
    )
    .bind(ctx.device_id)
    .bind(&row.source_export_id)
    .bind(sale_date)
    .fetch_one(&mut **tx)
    .await?;
    verdict.period_closed = period_closed;
    let mut blockers: Vec<String> = Vec::new();
    if new_credit == 0 && paid_in > 0 {
        // Quitar el fiado perdería abonos: ni el administrador puede forzarlo desde aquí.
        return Ok(Verdict {
            status: "en_revision",
            note: Some(format!(
                "El fiado ya tiene abonos o devoluciones ({paid_in}): no se puede quitar. Rechaza la edición o anúlalos primero"
            )),
            ..verdict
        });
    }
    if mode == Mode::Auto {
        if period_closed {
            blockers.push(
                "El período del vendedor ya está liquidado: el administrador decide si aplicarla".to_string(),
            );
        }
        let short: Vec<String> = delta
            .iter()
            .filter(|(variant, change)| {
                let (variant, change) = (**variant, **change);
                change > 0
                    && info
                        .get(&variant)
                        .is_some_and(|v| !v.allow_negative && v.stock_milli - change < 0)
            })
            .map(|(variant, change)| {
                let known = &info[variant];
                format!(
                    "{} (hay {}, faltan {})",
                    known.name,
                    format_qty(known.stock_milli),
                    format_qty(change - known.stock_milli.max(0))
                )
            })
            .collect();
        if !short.is_empty() {
            blockers.push(format!(
                "Dejaría el stock en negativo: {}. El administrador decide",
                short.join(", ")
            ));
        }
    }
    if !blockers.is_empty() {
        return Ok(Verdict {
            status: "en_revision",
            note: Some(blockers.join(". ")),
            ..verdict
        });
    }

    // 12. Aplicar.
    let by = Some(ctx.worker_name.to_string());
    for op in ops {
        match op {
            RowOp::Update(id, line) => {
                sqlx::query(
                    "UPDATE sale_items SET quantity = $2, quantity_milli = $7, unit_price = $3, discount = $4,
                            tax = $5, subtotal = $6
                      WHERE id = $1",
                )
                .bind(id)
                .bind(line.quantity)
                .bind(line.unit_price)
                .bind(line.discount)
                .bind(line.tax)
                .bind(line.subtotal)
                .bind(line.quantity_milli)
                .execute(&mut **tx)
                .await?;
            }
            RowOp::Insert(line) => {
                sqlx::query(
                    "INSERT INTO sale_items
                         (sale_id, variant_id, quantity, quantity_milli, unit_price, unit_cost, discount, tax, subtotal)
                     VALUES ($1, $2, $3, $9, $4, $5, $6, $7, $8)",
                )
                .bind(sale_id)
                .bind(line.variant_id)
                .bind(line.quantity)
                .bind(line.unit_price)
                .bind(line.unit_cost)
                .bind(line.discount)
                .bind(line.tax)
                .bind(line.subtotal)
                .bind(line.quantity_milli)
                .execute(&mut **tx)
                .await?;
            }
            RowOp::Delete(id) => {
                sqlx::query("DELETE FROM sale_items WHERE id = $1")
                    .bind(id)
                    .execute(&mut **tx)
                    .await?;
            }
        }
    }
    sqlx::query("DELETE FROM sale_presentation_lines WHERE sale_id = $1")
        .bind(sale_id)
        .execute(&mut **tx)
        .await?;
    for presentation in &plan.presentations {
        sqlx::query(
            "INSERT INTO sale_presentation_lines
                 (sale_id, presentation_id, presentation_name, quantity, units_each, unit_price)
             SELECT $1, id, name, $3, $4, $5 FROM product_presentations WHERE id = $2",
        )
        .bind(sale_id)
        .bind(presentation.presentation_id)
        .bind(presentation.quantity)
        .bind(presentation.units_each)
        .bind(presentation.unit_price)
        .execute(&mut **tx)
        .await?;
    }
    sqlx::query("DELETE FROM sale_payments WHERE sale_id = $1")
        .bind(sale_id)
        .execute(&mut **tx)
        .await?;
    for payment in &plan.payments {
        sqlx::query(
            "INSERT INTO sale_payments (sale_id, method, amount, method_source) VALUES ($1, $2, $3, $4)",
        )
        .bind(sale_id)
        .bind(payment.method)
        .bind(payment.amount)
        .bind(payment.method_source)
        .execute(&mut **tx)
        .await?;
    }
    sqlx::query("UPDATE sales SET subtotal = $2, tax = $3, discount = $4, total = $5, notes = $6 WHERE id = $1")
        .bind(sale_id)
        .bind(plan.subtotal)
        .bind(plan.tax)
        .bind(plan.discount)
        .bind(plan.total)
        .bind(&plan.notes)
        .execute(&mut **tx)
        .await?;

    // Stock: Δ = nuevo − anterior, en unidades base, una vez por producto.
    let note = format!("Edición de venta móvil {} · venta {}", edit.id, row.source_invoice);
    for (variant, change) in &delta {
        let cost: Option<i64> = sqlx::query_scalar("SELECT NULLIF(cost, 0) FROM product_variants WHERE id = $1")
            .bind(variant)
            .fetch_one(&mut **tx)
            .await?;
        let quantity_milli = change.abs();
        if *change > 0 {
            inventory_repository::apply_route_sale_out_milli(
                tx,
                StockOutMilliDto {
                    variant_id: *variant,
                    quantity_milli,
                    unit_cost: cost,
                    reason: None,
                    notes: Some(note.clone()),
                    created_by: by.clone(),
                    sale_id: Some(sale_id),
                    idempotency_key: None,
                },
            )
            .await?;
        } else {
            inventory_repository::apply_stock_entry_milli(
                tx,
                StockEntryMilliDto {
                    variant_id: *variant,
                    quantity_milli,
                    unit_cost: cost,
                    notes: Some(note.clone()),
                    created_by: by.clone(),
                    idempotency_key: None,
                },
                MovementType::ManualIn,
            )
            .await?;
        }
    }

    // Fiado.
    match (&fiado, &edit.credit, new_credit > 0) {
        (Some(current), credit, true) => {
            let due = credit
                .as_ref()
                .and_then(|c| c.due_date)
                .filter(|due| *due >= current.credit_date);
            sqlx::query("UPDATE fiados SET total = $2, due_date = $3, note = COALESCE($4, note) WHERE id = $1")
                .bind(current.id)
                .bind(new_credit)
                .bind(due)
                .bind(credit.as_ref().and_then(|c| c.note.clone()))
                .execute(&mut **tx)
                .await?;
        }
        (Some(current), _, false) => {
            sqlx::query(
                "UPDATE fiados SET status = 'voided', voided_at = NOW(),
                        void_reason = 'Edición de venta', voided_by = $2 WHERE id = $1",
            )
            .bind(current.id)
            .bind(ctx.worker_name)
            .execute(&mut **tx)
            .await?;
        }
        (None, Some(credit), true) => {
            let due = credit.due_date.filter(|due| *due >= sale_date);
            if let Some(id) = reactivate {
                sqlx::query(
                    "UPDATE fiados SET status = 'active', voided_at = NULL, void_reason = NULL, voided_by = NULL,
                            total = $2, due_date = $3, note = $4, credit_date = $5 WHERE id = $1",
                )
                .bind(id)
                .bind(credit.amount)
                .bind(due)
                .bind(&credit.note)
                .bind(sale_date)
                .execute(&mut **tx)
                .await?;
            } else {
                let store_key: Option<String> = sqlx::query_scalar::<_, Option<String>>(
                    "SELECT s->>'customer_key'
                       FROM workday_sales_imports w
                       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(w.payload->'sales', '[]'::jsonb)) s
                      WHERE w.device_id = $1 AND w.export_id = $2 AND s->>'id' = $3 LIMIT 1",
                )
                .bind(ctx.device_id)
                .bind(&row.source_export_id)
                .bind(&row.source_sale_id)
                .fetch_optional(&mut **tx)
                .await?
                .flatten();
                let store_name: Option<String> = match row.customer_id {
                    Some(customer) => sqlx::query_scalar("SELECT name FROM customers WHERE id = $1")
                        .bind(customer)
                        .fetch_optional(&mut **tx)
                        .await?,
                    None => None,
                };
                let worker_id: Option<String> = sqlx::query_scalar::<_, Option<String>>(
                    "SELECT worker_id FROM workday_sales_imports WHERE device_id = $1 AND export_id = $2",
                )
                .bind(ctx.device_id)
                .bind(&row.source_export_id)
                .fetch_optional(&mut **tx)
                .await?
                .flatten();
                sqlx::query(
                    "INSERT INTO fiados
                         (origin, device_id, source_credit_id, export_id, worker_id, worker_name,
                          customer_id, store_key, store_name, source_sale_id, credit_date, due_date,
                          total, note, created_by)
                     VALUES ('movil', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $5)",
                )
                .bind(ctx.device_id)
                .bind(&credit.id)
                .bind(ctx.export_id)
                .bind(worker_id)
                .bind(ctx.worker_name)
                .bind(row.customer_id)
                .bind(store_key)
                .bind(store_name.unwrap_or_else(|| "Tienda".to_string()))
                .bind(&row.source_sale_id)
                .bind(sale_date)
                .bind(due)
                .bind(credit.amount)
                .bind(&credit.note)
                .execute(&mut **tx)
                .await?;
            }
        }
        _ => {}
    }

    sqlx::query(
        "UPDATE imported_workday_sales SET revision = $3, last_edit_at = $4
          WHERE device_id = $1 AND source_sale_id = $2",
    )
    .bind(ctx.device_id)
    .bind(&row.source_sale_id)
    .bind(edit.revision)
    .bind(edit.edited_at)
    .execute(&mut **tx)
    .await?;
    // Las ediciones más viejas que esperaban decisión ya no tienen sentido.
    sqlx::query(
        "UPDATE mobile_sale_edits
            SET status = 'superseded', status_note = $3, decided_at = NOW()
          WHERE sale_id = $1 AND status = 'en_revision' AND revision < $2",
    )
    .bind(sale_id)
    .bind(edit.revision)
    .bind(format!("Reemplazada por la revisión {}", edit.revision))
    .execute(&mut **tx)
    .await?;
    verdict.note = Some(match (mode, period_closed) {
        (Mode::Admin, true) => "Aplicada por el administrador (período ya liquidado: la liquidación no cambia)".to_string(),
        (Mode::Admin, false) => "Aplicada por el administrador".to_string(),
        (Mode::Auto, _) => "Aplicada".to_string(),
    });
    Ok(verdict)
}

/// Auditoría de una edición (aplicada, en revisión, rechazada…), en la transacción del llamador.
pub async fn audit_edit(
    tx: &mut Transaction<'_, Postgres>,
    action: &str,
    actor: Option<String>,
    edit_id: &str,
    sale_id: Option<i32>,
    summary: String,
    metadata: Value,
) -> Result<(), sqlx::Error> {
    audit_repository::insert_event(
        tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: action.to_string(),
            outcome: AuditOutcome::Success,
            actor,
            entity_type: Some("sale".to_string()),
            entity_id: sale_id.map(|id| id.to_string()),
            summary,
            changes: None,
            metadata: Some(json!({ "edit_id": edit_id, "detail": metadata })),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}
