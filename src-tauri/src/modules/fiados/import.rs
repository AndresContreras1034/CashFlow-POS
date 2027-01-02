//! Fiados y abonos que llegan del celular dentro de la jornada firmada
//! (campos opcionales `creditSales` y `creditPayments`; la firma cubre todo el
//! `payload`). Idempotente por `(device_id, id)`: reimportar no duplica. Un
//! elemento inválido se rechaza sin frenar la jornada; una jornada sin estos
//! campos se importa exactamente igual que siempre.

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Acquire, Postgres, Transaction};

use super::service::MAX_AMOUNT;

pub const MAX_PER_WORKDAY: usize = 500;
const MAX_ID: usize = 100;
const MAX_NOTE: usize = 500;
const MAX_STORE_NAME: usize = 150;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counts {
    pub received: usize,
    pub stored: usize,
    /// Ya estaban guardados (mismo id): no se duplican.
    pub duplicates: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreditOutcome {
    pub credits: Counts,
    pub payments: Counts,
    /// `(tipo: credit|payment|field, id o #posición, motivo)`.
    pub rejected: Vec<(String, String, String)>,
    /// Avisos que no rechazan nada (D-03: «vencimiento inválido ignorado»). `(tipo, id, aviso)`.
    /// Solo se escribe si hay alguno: los reportes sin avisos quedan idénticos a antes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<(String, String, String)>,
}

pub struct Source<'a> {
    pub device_id: &'a str,
    pub export_id: &'a str,
    pub worker_id: &'a str,
    pub worker_name: &'a str,
}

fn pick<'a>(object: &'a Value, names: &[&str]) -> Option<&'a Value> {
    names
        .iter()
        .find_map(|name| object.get(*name).filter(|value| !value.is_null()))
}

fn text(
    object: &Value,
    names: &[&str],
    label: &str,
    max: usize,
    required: bool,
) -> Result<Option<String>, String> {
    let Some(value) = pick(object, names) else {
        return if required { Err(format!("{label} falta")) } else { Ok(None) };
    };
    let raw = value.as_str().ok_or_else(|| format!("{label} debe ser texto"))?;
    let raw = raw.trim();
    if raw.is_empty() {
        return if required { Err(format!("{label} falta")) } else { Ok(None) };
    }
    if raw.chars().count() > max {
        return Err(format!("{label} admite hasta {max} caracteres"));
    }
    if raw.contains(['<', '>']) || raw.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return Err(format!("{label} trae caracteres no permitidos"));
    }
    Ok(Some(raw.to_string()))
}

/// Texto libre (nota, nombre de tienda): se sanea y se corta, nunca se rechaza (D-01).
fn free_text(object: &Value, names: &[&str], label: &str, max: usize) -> Result<Option<String>, String> {
    match pick(object, names) {
        None => Ok(None),
        Some(Value::String(raw)) => Ok(crate::modules::free_text::clean(raw, max)),
        Some(_) => Err(format!("{label} debe ser texto")),
    }
}

fn amount(object: &Value, label: &str) -> Result<i64, String> {
    pick(object, &["amount"])
        .and_then(Value::as_i64)
        .filter(|a| (1..=MAX_AMOUNT).contains(a))
        .ok_or_else(|| format!("{label} debe ser un entero entre 1 y {MAX_AMOUNT} (centésimas)"))
}

fn date(object: &Value, names: &[&str], label: &str, required: bool) -> Result<Option<NaiveDate>, String> {
    let Some(raw) = text(object, names, label, 10, required)? else { return Ok(None) };
    NaiveDate::parse_from_str(&raw, "%Y-%m-%d")
        .ok()
        .filter(|d| d.format("%Y").to_string().as_str() >= "2000")
        .map(Some)
        .ok_or_else(|| format!("{label} debe ser una fecha AAAA-MM-DD"))
}

#[derive(Debug, PartialEq)]
pub struct ValidCredit {
    pub id: String,
    pub sale_id: Option<String>,
    pub store_key: Option<String>,
    pub store_name: String,
    pub date: NaiveDate,
    pub due: Option<NaiveDate>,
    /// `dueDate` anterior a `date`: se ignoró (el fiado queda sin vencimiento) y se avisa (D-03).
    pub due_ignored: Option<String>,
    pub amount: i64,
    pub note: Option<String>,
    /// Se cobra al entregar: aparece «por cobrar» en la entrega.
    pub on_delivery: bool,
}

pub fn validate_credit(raw: &Value) -> Result<ValidCredit, String> {
    if !raw.is_object() {
        return Err("No es un objeto".into());
    }
    let id = text(raw, &["id"], "id", MAX_ID, true)?.unwrap_or_default();
    let date = date(raw, &["date", "creditDate"], "date", true)?.unwrap_or_default();
    // D-03: una fecha de vencimiento ilegible o anterior a la venta NUNCA tumba el fiado ni la venta:
    // el fiado se guarda sin vencimiento y queda un aviso en el registro de recepción.
    let (due, due_ignored) = match date_opt(raw) {
        Ok(Some(due)) if due < date => (
            None,
            Some(format!("{due} es anterior a la fecha de la venta ({date})")),
        ),
        Ok(due) => (due, None),
        Err(reason) => (None, Some(reason)),
    };
    Ok(ValidCredit {
        id,
        sale_id: text(raw, &["saleId", "sale_id"], "saleId", MAX_ID, false)?,
        store_key: text(raw, &["storeId", "store_id"], "storeId", MAX_ID, false)?,
        // Nombre de tienda: texto libre; si falta o queda vacío, el fiado se guarda sin nombre (la venta no se cae).
        store_name: free_text(raw, &["storeName", "store_name"], "storeName", MAX_STORE_NAME)?
            .unwrap_or_else(|| "Sin nombre".to_string()),
        date,
        due,
        due_ignored,
        amount: amount(raw, "amount")?,
        note: free_text(raw, &["note"], "note", MAX_NOTE)?,
        on_delivery: raw.get("onDelivery").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn date_opt(raw: &Value) -> Result<Option<NaiveDate>, String> {
    date(raw, &["dueDate", "due_date"], "dueDate", false)
}

#[derive(Debug, PartialEq)]
pub struct ValidPayment {
    pub id: String,
    pub credit_id: String,
    pub amount: i64,
    pub method: String,
    pub paid_at: DateTime<Utc>,
    pub note: Option<String>,
}

pub fn validate_payment(raw: &Value) -> Result<ValidPayment, String> {
    if !raw.is_object() {
        return Err("No es un objeto".into());
    }
    let method = text(raw, &["method"], "method", 10, false)?.unwrap_or_else(|| "cash".into());
    if !matches!(method.as_str(), "cash" | "transfer" | "card") {
        return Err("method debe ser cash, transfer o card".into());
    }
    let paid_at = text(raw, &["paidAt", "paid_at"], "paidAt", 40, true)?.unwrap_or_default();
    let paid_at = DateTime::parse_from_rfc3339(&paid_at)
        .map_err(|_| "paidAt debe ser una fecha y hora RFC 3339".to_string())?
        .with_timezone(&Utc);
    Ok(ValidPayment {
        id: text(raw, &["id"], "id", MAX_ID, true)?.unwrap_or_default(),
        credit_id: text(raw, &["creditId", "credit_id", "creditSaleId"], "creditId", MAX_ID, true)?
            .unwrap_or_default(),
        amount: amount(raw, "amount")?,
        method,
        paid_at,
        note: free_text(raw, &["note"], "note", 300)?,
    })
}

fn list<'a>(payload: &'a Value, names: &[&str], label: &str) -> Result<Option<&'a Vec<Value>>, String> {
    let Some(field) = pick(payload, names) else { return Ok(None) };
    field
        .as_array()
        .map(Some)
        .ok_or_else(|| format!("{label} debe ser una lista"))
}

fn key_of(raw: &Value, index: usize) -> String {
    raw.get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty() && id.chars().count() <= MAX_ID)
        .map_or_else(|| format!("#{index}"), |id| id.trim().to_string())
}

async fn reject(
    sp: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    outcome: &mut CreditOutcome,
    kind: &str,
    item_id: &str,
    reason: String,
    raw: &Value,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO fiado_import_rejections
             (device_id, export_id, kind, item_id, worker_name, reason, raw)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (device_id, export_id, kind, item_id) DO NOTHING",
    )
    .bind(source.device_id)
    .bind(source.export_id)
    .bind(kind)
    .bind(item_id.chars().take(100).collect::<String>())
    .bind(source.worker_name)
    .bind(reason.chars().take(300).collect::<String>())
    .bind(raw)
    .execute(&mut **sp)
    .await?;
    outcome.rejected.push((kind.to_string(), item_id.to_string(), reason));
    Ok(())
}

/// Cliente del PC al que corresponde la tienda del celular (vinculada, o `TDA:<id>`).
async fn customer_for(
    sp: &mut Transaction<'_, Postgres>,
    device_id: &str,
    key: &str,
) -> Result<Option<i32>, sqlx::Error> {
    let linked: Option<i32> = sqlx::query_scalar(
        "SELECT customer_id FROM workday_customers WHERE device_id = $1 AND customer_key = $2",
    )
    .bind(device_id)
    .bind(key)
    .fetch_optional(&mut **sp)
    .await?;
    if linked.is_some() {
        return Ok(linked);
    }
    let Some(id) = key.strip_prefix("TDA:").and_then(|id| id.parse::<i32>().ok()) else {
        return Ok(None);
    };
    // Si ese cliente se unió a otro, la deuda va al que quedó (como la venta).
    sqlx::query_scalar(
        "SELECT COALESCE((SELECT m.kept_id FROM customer_merges m WHERE m.dropped_id = c.id), c.id)
           FROM customers c WHERE c.id = $1",
    )
        .bind(id)
        .fetch_optional(&mut **sp)
        .await
}

/// Punto de entrada desde la importación de la jornada. Si la base falla de forma
/// inesperada se deshace solo esta parte (savepoint) y la jornada sigue.
pub async fn import_from_payload(
    tx: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    payload: &Value,
    // Ventas que no quedaron en el PC: su fiado no se guarda todavía.
    withheld: &std::collections::HashSet<String>,
) -> CreditOutcome {
    let mut outcome = CreditOutcome::default();
    let credits = list(payload, &["creditSales", "credit_sales"], "creditSales");
    let payments = list(payload, &["creditPayments", "credit_payments"], "creditPayments");
    let (credits, payments) = match (credits, payments) {
        (Ok(None), Ok(None)) => return outcome,
        (Ok(c), Ok(p)) => (c, p),
        (c, p) => {
            for reason in [c.err(), p.err()].into_iter().flatten() {
                outcome.rejected.push(("field".into(), "#campo".into(), reason));
            }
            return outcome;
        }
    };
    let Ok(mut sp) = tx.begin().await else {
        outcome.rejected.push(("field".into(), "#campo".into(), "No se pudieron guardar los fiados".into()));
        return outcome;
    };
    match store(&mut sp, source, credits, payments, withheld, &mut outcome).await {
        Ok(()) => {
            if sp.commit().await.is_err() {
                outcome = CreditOutcome::default();
                outcome.rejected.push(("field".into(), "#campo".into(), "No se pudieron guardar los fiados".into()));
            }
        }
        Err(error) => {
            tracing::warn!(%error, "creditSales/creditPayments sin guardar");
            let _ = sp.rollback().await;
            outcome = CreditOutcome::default();
            outcome.rejected.push(("field".into(), "#campo".into(), "No se pudieron guardar los fiados".into()));
        }
    }
    outcome
}

async fn store(
    sp: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    credits: Option<&Vec<Value>>,
    payments: Option<&Vec<Value>>,
    withheld: &std::collections::HashSet<String>,
    outcome: &mut CreditOutcome,
) -> Result<(), sqlx::Error> {
    // Primero los fiados: un abono puede venir en la misma jornada que su fiado.
    for (index, raw) in credits.map(|l| l.as_slice()).unwrap_or_default().iter().enumerate() {
        outcome.credits.received += 1;
        let key = key_of(raw, index);
        let valid = if index >= MAX_PER_WORKDAY {
            Err(format!("La jornada admite hasta {MAX_PER_WORKDAY} fiados"))
        } else {
            validate_credit(raw)
        };
        let credit = match valid {
            Ok(credit) => credit,
            Err(reason) => {
                reject(sp, source, outcome, "credit", &key, reason, raw).await?;
                continue;
            }
        };
        if credit.sale_id.as_ref().is_some_and(|sale| withheld.contains(sale)) {
            outcome.warnings.push((
                "credit".into(),
                credit.id.clone(),
                "la venta de este fiado quedó fuera: el fiado se guarda cuando la venta entre".into(),
            ));
            continue;
        }
        let customer_id = match &credit.store_key {
            Some(store) => customer_for(sp, source.device_id, store).await?,
            None => None,
        };
        let inserted: Option<i64> = sqlx::query_scalar(
            "INSERT INTO fiados
                 (origin, device_id, source_credit_id, export_id, worker_id, worker_name,
                  customer_id, store_key, store_name, source_sale_id, credit_date, due_date,
                  total, note, created_by, on_delivery)
             VALUES ('movil', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $5, $14)
             ON CONFLICT (device_id, source_credit_id) DO NOTHING
             RETURNING id",
        )
        .bind(source.device_id)
        .bind(&credit.id)
        .bind(source.export_id)
        .bind(source.worker_id)
        .bind(source.worker_name)
        .bind(customer_id)
        .bind(&credit.store_key)
        .bind(&credit.store_name)
        .bind(&credit.sale_id)
        .bind(credit.date)
        .bind(credit.due)
        .bind(credit.amount)
        .bind(&credit.note)
        .bind(credit.on_delivery)
        .fetch_optional(&mut **sp)
        .await?;
        if inserted.is_some() {
            outcome.credits.stored += 1;
            if let Some(why) = &credit.due_ignored {
                outcome.warnings.push((
                    "credit".into(),
                    credit.id.clone(),
                    format!("vencimiento inválido ignorado: {why}; el fiado queda sin vencimiento"),
                ));
            }
        } else {
            outcome.credits.duplicates += 1;
        }
    }

    for (index, raw) in payments.map(|l| l.as_slice()).unwrap_or_default().iter().enumerate() {
        outcome.payments.received += 1;
        let key = key_of(raw, index);
        let valid = if index >= MAX_PER_WORKDAY {
            Err(format!("La jornada admite hasta {MAX_PER_WORKDAY} abonos"))
        } else {
            validate_payment(raw)
        };
        let payment = match valid {
            Ok(payment) => payment,
            Err(reason) => {
                reject(sp, source, outcome, "payment", &key, reason, raw).await?;
                continue;
            }
        };
        match apply_payment(sp, source.device_id, source.worker_id, source.worker_name, &payment).await? {
            PaymentVerdict::Stored => outcome.payments.stored += 1,
            PaymentVerdict::Duplicate => outcome.payments.duplicates += 1,
            PaymentVerdict::Rejected(reason) => reject(sp, source, outcome, "payment", &key, reason.into(), raw).await?,
        }
    }
    retry_pending_payments(sp, source, outcome).await?;
    Ok(())
}

/// Motivo con que se guarda un abono cuyo fiado aún no llegó (jornadas que llegan en desorden, p. ej. los lotes
/// de un día grande): ese motivo, y solo ese, hace que el abono se reintente cuando llegue el fiado.
const FIADO_NOT_RECEIVED: &str = "El fiado del abono no se ha recibido";

/// R-T1-2: días que un abono huérfano se sigue reintentando (desde que se guardó su rechazo).
pub const ORPHAN_RETRY_MAX_DAYS: i32 = 60;
/// R-T1-2: máximo de abonos huérfanos que se reintentan por importación (los más antiguos primero).
pub const ORPHAN_RETRY_MAX_PER_PASS: i64 = 500;
/// Motivo (visible en el registro de rechazos) de un abono huérfano que superó `ORPHAN_RETRY_MAX_DAYS`:
/// ya no se reintenta solo, pero se conserva con su `raw` para revisarlo con el vendedor. Debe caber en 300.
pub const ORPHAN_ABANDONED: &str =
    "Abandonado: el fiado de este abono no llegó en 60 días; revisa con el vendedor";

enum PaymentVerdict {
    Stored,
    Duplicate,
    Rejected(&'static str),
}

/// Aplica un abono válido a su fiado (bloqueándolo mientras suma lo abonado). Idempotente por `(device_id, id)`.
async fn apply_payment(
    sp: &mut Transaction<'_, Postgres>,
    device_id: &str,
    worker_id: &str,
    worker_name: &str,
    payment: &ValidPayment,
) -> Result<PaymentVerdict, sqlx::Error> {
    let known: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM fiado_payments WHERE device_id = $1 AND source_payment_id = $2",
    )
    .bind(device_id)
    .bind(&payment.id)
    .fetch_optional(&mut **sp)
    .await?;
    if known.is_some() {
        return Ok(PaymentVerdict::Duplicate);
    }
    // El fiado se bloquea mientras se suma lo abonado.
    let fiado: Option<(i64, i64, String)> = sqlx::query_as(
        "SELECT id, total - returned, status FROM fiados
          WHERE device_id = $1 AND source_credit_id = $2 FOR UPDATE",
    )
    .bind(device_id)
    .bind(&payment.credit_id)
    .fetch_optional(&mut **sp)
    .await?;
    // El fiado lo creó otro celular (celular nuevo o cambio de vendedor): lo cobra quien hoy tiene la tienda
    // en su ruta, o el mismo trabajador que fio.
    let fiado = match fiado {
        Some(found) => Some(found),
        None => {
            sqlx::query_as(
                "SELECT f.id, f.total - f.returned, f.status FROM fiados f
                  WHERE f.source_credit_id = $1 AND f.origin = 'movil'
                    AND (f.worker_id = $2 OR EXISTS (SELECT 1 FROM route_assignments a
                          WHERE a.customer_id = f.customer_id AND a.worker_id = $2))
                  ORDER BY f.id LIMIT 1 FOR UPDATE OF f",
            )
            .bind(&payment.credit_id)
            .bind(worker_id)
            .fetch_optional(&mut **sp)
            .await?
        }
    };
    let Some((fiado_id, total, status)) = fiado else {
        return Ok(PaymentVerdict::Rejected(FIADO_NOT_RECEIVED));
    };
    // R-T1-1: otra importación del mismo abono pudo ganar el bloqueo y guardarlo mientras esperábamos.
    // Con el fiado ya bloqueado se vuelve a mirar (READ COMMITTED ve ya lo confirmado): si existe es un
    // duplicado, no un «supera el saldo» ni un choque con `uq_fiado_payments_source`.
    let known: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM fiado_payments WHERE device_id = $1 AND source_payment_id = $2",
    )
    .bind(device_id)
    .bind(&payment.id)
    .fetch_optional(&mut **sp)
    .await?;
    if known.is_some() {
        return Ok(PaymentVerdict::Duplicate);
    }
    if status != "active" {
        return Ok(PaymentVerdict::Rejected("El fiado está anulado en el PC"));
    }
    let paid: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount), 0)::bigint FROM fiado_payments
          WHERE fiado_id = $1 AND status = 'active'",
    )
    .bind(fiado_id)
    .fetch_one(&mut **sp)
    .await?;
    if payment.amount > total - paid {
        return Ok(PaymentVerdict::Rejected("El abono supera el saldo del fiado"));
    }
    // Cinturón y tirantes: si aun así el abono ya existe, no se aborta la jornada entera.
    let inserted: Option<i64> = sqlx::query_scalar(
        "INSERT INTO fiado_payments
             (fiado_id, origin, device_id, source_payment_id, amount, method, paid_at,
              received_by, note, created_by)
         VALUES ($1, 'movil', $2, $3, $4, $5, $6, $7, $8, $7)
         ON CONFLICT (device_id, source_payment_id) DO NOTHING
         RETURNING id",
    )
    .bind(fiado_id)
    .bind(device_id)
    .bind(&payment.id)
    .bind(payment.amount)
    .bind(&payment.method)
    .bind(payment.paid_at)
    .bind(worker_name)
    .bind(&payment.note)
    .fetch_optional(&mut **sp)
    .await?;
    Ok(if inserted.is_some() { PaymentVerdict::Stored } else { PaymentVerdict::Duplicate })
}

/// Un abono que llegó ANTES que su fiado (otro lote o jornada del mismo celular que aún no se recibía) quedó guardado
/// como rechazo «fiado no recibido». Al llegar más fiados de ese celular se reintenta: si ya está, el abono se aplica
/// y su rechazo se borra; si no, sigue pendiente. Nunca se pierde un abono por el orden de llegada.
async fn retry_pending_payments(
    sp: &mut Transaction<'_, Postgres>,
    source: &Source<'_>,
    outcome: &mut CreditOutcome,
) -> Result<(), sqlx::Error> {
    // Los huérfanos más viejos que el tope dejan de reintentarse: se marcan con un motivo distinto y
    // visible, sin borrar la fila ni su `raw`.
    sqlx::query(
        "UPDATE fiado_import_rejections SET reason = $3
          WHERE device_id = $1 AND kind = 'payment' AND reason = $2
            AND received_at < NOW() - ($4::int * INTERVAL '1 day')",
    )
    .bind(source.device_id)
    .bind(FIADO_NOT_RECEIVED)
    .bind(ORPHAN_ABANDONED)
    .bind(ORPHAN_RETRY_MAX_DAYS)
    .execute(&mut **sp)
    .await?;
    let pending: Vec<(i64, String, Option<String>, Option<Value>)> = sqlx::query_as(
        "SELECT id, item_id, worker_name, raw FROM fiado_import_rejections
          WHERE device_id = $1 AND kind = 'payment' AND reason = $2
          ORDER BY received_at, id LIMIT $3",
    )
    .bind(source.device_id)
    .bind(FIADO_NOT_RECEIVED)
    .bind(ORPHAN_RETRY_MAX_PER_PASS)
    .fetch_all(&mut **sp)
    .await?;
    for (id, item_id, worker_name, raw) in pending {
        let Some(Ok(payment)) = raw.as_ref().map(validate_payment) else { continue };
        let worker_name = worker_name.as_deref().unwrap_or(source.worker_name);
        match apply_payment(sp, source.device_id, source.worker_id, worker_name, &payment).await? {
            PaymentVerdict::Rejected(reason) if reason == FIADO_NOT_RECEIVED => continue,
            PaymentVerdict::Rejected(reason) => {
                // Su fiado ya llegó pero no admite el abono: deja de reintentarse y queda con el motivo nuevo.
                sqlx::query("UPDATE fiado_import_rejections SET reason = $2 WHERE id = $1")
                    .bind(id)
                    .bind(reason)
                    .execute(&mut **sp)
                    .await?;
            }
            verdict => {
                if matches!(verdict, PaymentVerdict::Stored) {
                    outcome.payments.stored += 1;
                    outcome.warnings.push((
                        "payment".into(),
                        item_id,
                        "abono pendiente aplicado al llegar su fiado".into(),
                    ));
                }
                sqlx::query("DELETE FROM fiado_import_rejections WHERE id = $1").bind(id).execute(&mut **sp).await?;
            }
        }
    }
    Ok(())
}

/// Parte fiada de cada venta de la jornada: suma de los `creditSales` válidos con ese `saleId`.
/// Así una venta con pagos + fiado (100 pagados y 50 fiados de 150) cuadra con su total.
pub fn credit_by_sale(payload: &Value) -> std::collections::HashMap<String, i64> {
    let mut map = std::collections::HashMap::new();
    let Ok(Some(list)) = list(payload, &["creditSales", "credit_sales"], "creditSales") else {
        return map;
    };
    let mut seen = std::collections::HashSet::new();
    for raw in list.iter().take(MAX_PER_WORKDAY) {
        if let Ok(credit) = validate_credit(raw) {
            if let (Some(sale), true) = (credit.sale_id, seen.insert(credit.id)) {
                *map.entry(sale).or_insert(0) += credit.amount;
            }
        }
    }
    map
}
