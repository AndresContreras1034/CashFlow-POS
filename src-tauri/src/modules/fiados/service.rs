//! Listado, alta, abonos y anulaciones de fiados (solo administrador).

use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;

pub const MAX_ROWS: i64 = 2000;
/// Tope por importe (centésimas): evita desbordes y errores de digitación absurdos.
pub const MAX_AMOUNT: i64 = 1_000_000_000_000;
const METHODS: [&str; 3] = ["cash", "transfer", "card"];
const STATUSES: [&str; 5] = ["open", "overdue", "paid", "voided", "pending"];

#[derive(Debug, Deserialize)]
pub struct FiadoFilter {
    /// Hoy en la zona horaria del negocio (de ahí salen vencimiento y antigüedad).
    pub today: NaiveDate,
    /// `pending` = con saldo (abiertos y vencidos), `open`, `overdue`, `paid`, `voided`. Vacío = todos.
    pub status: Option<String>,
    pub search: Option<String>,
    pub worker_id: Option<String>,
    pub customer_id: Option<i32>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct FiadoRow {
    pub id: i64,
    pub origin: String,
    pub customer_id: Option<i32>,
    pub customer_name: Option<String>,
    pub customer_address: Option<String>,
    pub store_name: String,
    pub worker_id: Option<String>,
    pub worker_name: Option<String>,
    pub credit_date: NaiveDate,
    pub due_date: Option<NaiveDate>,
    pub total: i64,
    pub paid: i64,
    /// Descontado por devoluciones de mercancía.
    pub returned: i64,
    pub balance: i64,
    pub last_payment_at: Option<DateTime<Utc>>,
    pub payments_count: i64,
    /// `open`, `overdue`, `paid` o `voided`.
    pub status: String,
    pub days_old: i32,
    pub days_overdue: i32,
    pub note: Option<String>,
    /// Se cobra al entregar y todavía no se ha marcado la entrega.
    pub awaiting_delivery: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct FiadoPayment {
    pub id: i64,
    pub fiado_id: i64,
    pub origin: String,
    pub amount: i64,
    pub method: String,
    pub paid_at: DateTime<Utc>,
    pub received_by: Option<String>,
    pub note: Option<String>,
    pub status: String,
    pub voided_at: Option<DateTime<Utc>>,
    pub void_reason: Option<String>,
    pub created_by: String,
}

#[derive(Debug, Serialize)]
pub struct FiadoDetail {
    #[serde(flatten)]
    pub fiado: FiadoRow,
    pub payments: Vec<FiadoPayment>,
    pub void_reason: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct FiadoWorker {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct FiadoList {
    pub data: Vec<FiadoRow>,
    pub workers: Vec<FiadoWorker>,
    /// Hay más filas que `MAX_ROWS`: se muestran las primeras.
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateFiadoDto {
    pub customer_id: i32,
    pub amount: i64,
    pub credit_date: NaiveDate,
    pub due_date: Option<NaiveDate>,
    pub worker_id: Option<String>,
    pub note: Option<String>,
    pub performed_by: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PaymentDto {
    pub amount: i64,
    pub method: Option<String>,
    pub note: Option<String>,
    pub performed_by: Option<String>,
    /// Una por orden: repetirla devuelve el primer resultado en vez de cobrar otra vez.
    #[serde(default)]
    pub idempotency_key: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct VoidDto {
    pub reason: String,
    pub performed_by: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct RejectedImport {
    pub id: i64,
    pub kind: String,
    pub item_id: String,
    pub worker_name: Option<String>,
    pub reason: String,
    pub received_at: DateTime<Utc>,
}

fn actor(declared: Option<String>) -> String {
    session::current_actor()
        .or_else(|| declared.map(|a| a.trim().chars().take(100).collect()))
        .filter(|a: &String| !a.is_empty())
        .unwrap_or_else(|| "administrador".to_string())
}

fn clean_text(value: Option<String>, label: &str, max: usize) -> Result<Option<String>, AppError> {
    let Some(value) = value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    if value.chars().count() > max {
        return Err(AppError::validation(&format!("{label} admite hasta {max} caracteres")));
    }
    if value.contains(['<', '>']) {
        return Err(AppError::validation(&format!("{label} no puede llevar etiquetas HTML")));
    }
    Ok(Some(value))
}

fn check_amount(amount: i64) -> Result<(), AppError> {
    if amount <= 0 {
        return Err(AppError::validation("El importe debe ser mayor que cero"));
    }
    if amount > MAX_AMOUNT {
        return Err(AppError::validation("El importe es demasiado grande"));
    }
    Ok(())
}

const ROW_SQL: &str = "SELECT f.id, f.origin, f.customer_id, c.name AS customer_name,
        c.address AS customer_address, f.store_name, f.worker_id, f.worker_name,
        f.credit_date, f.due_date, f.total,
        COALESCE(p.paid, 0)::bigint AS paid,
        f.returned, (f.total - f.returned - COALESCE(p.paid, 0))::bigint AS balance,
        p.last_at AS last_payment_at, COALESCE(p.n, 0)::bigint AS payments_count,
        CASE WHEN f.status = 'voided' THEN 'voided'
             WHEN f.total - f.returned - COALESCE(p.paid, 0) <= 0 THEN 'paid'
             WHEN f.due_date IS NOT NULL AND f.due_date < $1 AND NOT w.awaiting THEN 'overdue'
             ELSE 'open' END AS status,
        ($1::date - f.credit_date)::int AS days_old,
        CASE WHEN f.due_date IS NOT NULL AND f.due_date < $1 AND NOT w.awaiting THEN ($1::date - f.due_date)::int ELSE 0 END AS days_overdue,
        f.note,
        w.awaiting AS awaiting_delivery
   FROM fiados f
   LEFT JOIN customers c ON c.id = f.customer_id
   LEFT JOIN LATERAL (SELECT SUM(amount) AS paid, MAX(paid_at) AS last_at, COUNT(*) AS n
                        FROM fiado_payments WHERE fiado_id = f.id AND status = 'active') p ON TRUE
   -- «Por entregar» solo con entrega programada y reciente: sin día, o olvidada, se cobra como cualquier fiado.
   LEFT JOIN LATERAL (SELECT (f.on_delivery AND f.status = 'active' AND EXISTS (
            SELECT 1 FROM imported_workday_sales iw JOIN sales s ON s.id = iw.sale_id
             WHERE iw.device_id = f.device_id AND iw.source_sale_id = f.source_sale_id
               AND s.delivery_date >= $1::date - 30
               AND NOT EXISTS (SELECT 1 FROM delivery_results dr WHERE dr.sale_id = s.id AND dr.status = 'delivered')
        )) AS awaiting) w ON TRUE";

pub async fn list(pool: &PgPool, filter: FiadoFilter) -> Result<FiadoList, AppError> {
    let status = filter.status.filter(|s| !s.is_empty());
    if let Some(status) = &status {
        if !STATUSES.contains(&status.as_str()) {
            return Err(AppError::validation("Estado de fiado no válido"));
        }
    }
    let search = filter.search.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let worker = filter.worker_id.filter(|s| !s.is_empty());
    let mut data: Vec<FiadoRow> = sqlx::query_as(&format!(
        "SELECT * FROM ({ROW_SQL}) x
          WHERE ($2::text IS NULL OR x.status = $2 OR ($2 = 'pending' AND x.status IN ('open', 'overdue')))
            AND ($3::text IS NULL OR COALESCE(x.customer_name, x.store_name) ILIKE
                 '%' || replace(replace(replace($3, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')
            AND ($4::text IS NULL OR x.worker_id = $4)
            AND ($5::int IS NULL OR x.customer_id = $5)
          ORDER BY (x.status IN ('paid', 'voided')),
                   -- Los cerrados, del más nuevo al más viejo: con tope, que no se escondan los recientes.
                   CASE WHEN x.status IN ('paid', 'voided') THEN NULL ELSE COALESCE(x.due_date, x.credit_date) END,
                   CASE WHEN x.status IN ('paid', 'voided') THEN -x.id ELSE x.id END
          LIMIT $6"
    ))
    .bind(filter.today)
    .bind(&status)
    .bind(&search)
    .bind(&worker)
    .bind(filter.customer_id)
    .bind(MAX_ROWS + 1)
    .fetch_all(pool)
    .await?;
    let truncated = data.len() as i64 > MAX_ROWS;
    data.truncate(MAX_ROWS as usize);
    let workers = sqlx::query_as(
        "SELECT worker_id AS id, MAX(worker_name) AS name FROM fiados
          WHERE worker_id IS NOT NULL GROUP BY worker_id ORDER BY MAX(worker_name)",
    )
    .fetch_all(pool)
    .await?;
    Ok(FiadoList { data, workers, truncated })
}

/// Totales de lo que los clientes deben, sobre TODOS los fiados con saldo (sin el tope de `MAX_ROWS`).
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct FiadoTotals {
    /// Suma de los saldos de los fiados abiertos y vencidos.
    pub balance: i64,
    pub overdue_balance: i64,
    pub overdue_count: i64,
    /// Cantidad de fiados con saldo.
    pub open_count: i64,
}

/// Suma en la base, con la misma regla de estado que el listado (`ROW_SQL`), para que una lista
/// cortada en 2.000 filas nunca produzca un total menor al real.
pub async fn totals(pool: &PgPool, today: NaiveDate) -> Result<FiadoTotals, AppError> {
    let totals = sqlx::query_as(&format!(
        "SELECT COALESCE(SUM(x.balance), 0)::bigint AS balance,
                COALESCE(SUM(x.balance) FILTER (WHERE x.status = 'overdue'), 0)::bigint AS overdue_balance,
                (COUNT(*) FILTER (WHERE x.status = 'overdue'))::bigint AS overdue_count,
                COUNT(*)::bigint AS open_count
           FROM ({ROW_SQL}) x
          WHERE x.status IN ('open', 'overdue')"
    ))
    .bind(today)
    .fetch_one(pool)
    .await?;
    Ok(totals)
}

pub async fn get(pool: &PgPool, id: i64, today: NaiveDate) -> Result<FiadoDetail, AppError> {
    let fiado: FiadoRow = sqlx::query_as(&format!("{ROW_SQL} WHERE f.id = $2"))
        .bind(today)
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("El fiado no existe"))?;
    let payments = sqlx::query_as(
        "SELECT id, fiado_id, origin, amount, method, paid_at, received_by, note, status,
                voided_at, void_reason, created_by
           FROM fiado_payments WHERE fiado_id = $1 ORDER BY paid_at, id",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    let void_reason = sqlx::query_scalar("SELECT void_reason FROM fiados WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await?;
    Ok(FiadoDetail { fiado, payments, void_reason })
}

pub async fn list_rejected(pool: &PgPool) -> Result<Vec<RejectedImport>, AppError> {
    Ok(sqlx::query_as(
        "SELECT id, kind, item_id, worker_name, reason, received_at
           FROM fiado_import_rejections ORDER BY id DESC LIMIT 50",
    )
    .fetch_all(pool)
    .await?)
}

async fn audit(
    tx: &mut Transaction<'_, Postgres>,
    actor: &str,
    action: &str,
    entity: (&str, i64),
    summary: String,
    metadata: serde_json::Value,
) -> Result<(), AppError> {
    audit_repository::insert_event(
        tx,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Debts,
            action: action.to_string(),
            outcome: AuditOutcome::Success,
            actor: Some(actor.to_string()),
            entity_type: Some(entity.0.to_string()),
            entity_id: Some(entity.1.to_string()),
            summary,
            changes: None,
            metadata: Some(metadata),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

pub async fn create(pool: &PgPool, dto: CreateFiadoDto, today: NaiveDate) -> Result<i64, AppError> {
    check_amount(dto.amount)?;
    if let Some(due) = dto.due_date {
        if due < dto.credit_date {
            return Err(AppError::validation("El vencimiento no puede ser anterior al fiado"));
        }
    }
    if dto.credit_date > today {
        return Err(AppError::validation("La fecha del fiado no puede ser futura"));
    }
    let note = clean_text(dto.note, "La nota", 500)?;
    let actor = actor(dto.performed_by);
    let mut tx = pool.begin().await?;
    let customer: Option<(String, bool)> =
        sqlx::query_as("SELECT name, is_active FROM customers WHERE id = $1")
            .bind(dto.customer_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((customer_name, active)) = customer else {
        return Err(AppError::validation("El cliente no existe"));
    };
    if !active {
        return Err(AppError::validation("El cliente está inactivo"));
    }
    // Trabajador: el elegido o, si no, quien atiende esa tienda en la ruta.
    let worker_id = match dto.worker_id.filter(|w| !w.is_empty()) {
        Some(worker) => Some(worker),
        None => sqlx::query_scalar("SELECT worker_id FROM route_assignments WHERE customer_id = $1")
            .bind(dto.customer_id)
            .fetch_optional(&mut *tx)
            .await?,
    };
    let worker_name: Option<String> = match &worker_id {
        Some(worker) => Some(
            sqlx::query_scalar("SELECT name FROM field_workers WHERE id = $1")
                .bind(worker)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::validation("El trabajador no existe"))?,
        ),
        None => None,
    };
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO fiados (origin, worker_id, worker_name, customer_id, store_name,
                             credit_date, due_date, total, note, created_by)
         VALUES ('pc', $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
    )
    .bind(&worker_id)
    .bind(&worker_name)
    .bind(dto.customer_id)
    .bind(&customer_name)
    .bind(dto.credit_date)
    .bind(dto.due_date)
    .bind(dto.amount)
    .bind(&note)
    .bind(&actor)
    .fetch_one(&mut *tx)
    .await?;
    audit(
        &mut tx,
        &actor,
        "fiado.create",
        ("fiado", id),
        format!("Fiado #{id} a {customer_name}"),
        json!({ "amount": dto.amount, "due_date": dto.due_date, "customer_id": dto.customer_id }),
    )
    .await?;
    tx.commit().await?;
    Ok(id)
}

/// Orden de abono tal como la pidió la pantalla; identifica un reintento.
struct PaymentRequest<'a> {
    key: Uuid,
    kind: &'a str,
    target_id: i64,
    amount: i64,
    method: &'a str,
}

/// Aparta la clave de la orden. `Some` = ya se aplicó antes: se devuelve aquel resultado y no se
/// escribe nada. Dos envíos simultáneos con la misma clave: el segundo espera aquí al primero.
async fn claim_request(tx: &mut Transaction<'_, Postgres>, request: &PaymentRequest<'_>) -> Result<Option<serde_json::Value>, AppError> {
    let inserted = sqlx::query(
        "INSERT INTO fiado_payment_requests (idempotency_key, kind, target_id, amount, method)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (idempotency_key) DO NOTHING",
    )
    .bind(request.key)
    .bind(request.kind)
    .bind(request.target_id)
    .bind(request.amount)
    .bind(request.method)
    .execute(&mut **tx)
    .await?;
    if inserted.rows_affected() == 1 {
        return Ok(None);
    }
    let (kind, target_id, amount, method, result): (String, i64, i64, String, Option<serde_json::Value>) = sqlx::query_as(
        "SELECT kind, target_id, amount, method, result FROM fiado_payment_requests WHERE idempotency_key = $1",
    )
    .bind(request.key)
    .fetch_one(&mut **tx)
    .await?;
    if (kind.as_str(), target_id, amount, method.as_str()) != (request.kind, request.target_id, request.amount, request.method) {
        return Err(AppError::conflict(
            "Esta solicitud ya se envió con datos distintos. Cierra el abono, revisa el saldo e inténtalo de nuevo",
        ));
    }
    result.map(Some).ok_or_else(|| AppError::conflict("El abono ya se envió. Revisa el saldo antes de repetirlo"))
}

/// Guarda lo que se respondió, en la misma transacción que el abono.
async fn finish_request(tx: &mut Transaction<'_, Postgres>, key: Uuid, result: serde_json::Value) -> Result<(), AppError> {
    sqlx::query("UPDATE fiado_payment_requests SET result = $2 WHERE idempotency_key = $1")
        .bind(key)
        .bind(result)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn register_payment(pool: &PgPool, fiado_id: i64, dto: PaymentDto) -> Result<i64, AppError> {
    check_amount(dto.amount)?;
    let method = dto.method.unwrap_or_else(|| "cash".to_string());
    if !METHODS.contains(&method.as_str()) {
        return Err(AppError::validation("Método de pago no válido"));
    }
    let note = clean_text(dto.note, "La nota", 300)?;
    let actor = actor(dto.performed_by);
    let mut tx = pool.begin().await?;
    if let Some(key) = dto.idempotency_key {
        let request = PaymentRequest { key, kind: "fiado", target_id: fiado_id, amount: dto.amount, method: &method };
        if let Some(previous) = claim_request(&mut tx, &request).await? {
            tx.rollback().await?;
            return serde_json::from_value(previous).map_err(|_| AppError::conflict("El abono ya se envió. Revisa el saldo antes de repetirlo"));
        }
    }
    let head: Option<(i64, String, String, i64)> = sqlx::query_as(
        "SELECT total - returned, status, store_name,
                COALESCE((SELECT SUM(amount) FROM fiado_payments WHERE fiado_id = fiados.id AND status = 'active'), 0)::bigint
           FROM fiados WHERE id = $1 FOR UPDATE",
    )
    .bind(fiado_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((total, status, store, paid)) = head else {
        return Err(AppError::not_found("El fiado no existe"));
    };
    if status != "active" {
        return Err(AppError::conflict("El fiado está anulado"));
    }
    if dto.amount > total - paid {
        return Err(AppError::validation("El abono supera el saldo del fiado"));
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO fiado_payments (fiado_id, origin, amount, method, paid_at, received_by, note, created_by)
         VALUES ($1, 'pc', $2, $3, NOW(), $4, $5, $4) RETURNING id",
    )
    .bind(fiado_id)
    .bind(dto.amount)
    .bind(&method)
    .bind(&actor)
    .bind(&note)
    .fetch_one(&mut *tx)
    .await?;
    audit(
        &mut tx,
        &actor,
        "fiado.payment",
        ("fiado", fiado_id),
        format!("Abono al fiado #{fiado_id} de {store}"),
        json!({ "payment_id": id, "amount": dto.amount, "method": method, "balance_after": total - paid - dto.amount }),
    )
    .await?;
    if let Some(key) = dto.idempotency_key {
        finish_request(&mut tx, key, json!(id)).await?;
    }
    tx.commit().await?;
    Ok(id)
}

// ---------------------------------------------------------------------------------------------
// ADM-09 · Abono por cliente: se reparte al fiado más viejo primero
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct CustomerPaymentDto {
    pub amount: i64,
    pub method: Option<String>,
    pub note: Option<String>,
    pub performed_by: Option<String>,
    /// Una por orden: repetirla devuelve el primer resultado en vez de cobrar otra vez.
    #[serde(default)]
    pub idempotency_key: Option<Uuid>,
}

/// Qué le toca a cada fiado del cliente.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PaymentAllocation {
    pub fiado_id: i64,
    pub credit_date: NaiveDate,
    pub balance_before: i64,
    pub applied: i64,
    pub balance_after: i64,
    /// Solo cuando se aplicó de verdad.
    pub payment_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomerPaymentPlan {
    pub customer_id: i32,
    pub customer_name: String,
    /// Lo que debe el cliente en total (suma de los saldos de sus fiados activos).
    pub total_balance: i64,
    pub amount: i64,
    pub allocations: Vec<PaymentAllocation>,
    /// Lo que queda debiendo después del abono.
    pub balance_after: i64,
    pub applied: bool,
}

/// Reparte `amount` entre los saldos `(id, fecha, saldo)` ya ordenados del más viejo al más nuevo:
/// cada fiado se salda por completo antes de pasar al siguiente y el ÚLTIMO fiado tocado absorbe el
/// residuo, así que la suma de lo aplicado es exactamente `amount` (enteros, sin redondeo).
pub fn allocate_oldest_first(balances: &[(i64, NaiveDate, i64)], amount: i64) -> Vec<(i64, i64)> {
    let mut left = amount;
    let mut out = Vec::new();
    for (id, _, balance) in balances {
        if left <= 0 {
            break;
        }
        let take = (*balance).min(left);
        if take > 0 {
            out.push((*id, take));
            left -= take;
        }
    }
    out
}

async fn customer_balances(
    tx: &mut Transaction<'_, Postgres>,
    customer_id: i32,
    lock: bool,
) -> Result<Vec<(i64, NaiveDate, i64)>, AppError> {
    // Más viejo primero (fecha del fiado y, si empatan, el que se creó antes).
    let sql = format!(
        "SELECT f.id, f.credit_date,
                (f.total - f.returned - COALESCE((SELECT SUM(amount) FROM fiado_payments p WHERE p.fiado_id = f.id AND p.status = 'active'), 0))::bigint
           FROM fiados f
          WHERE f.customer_id = $1 AND f.status = 'active'
          ORDER BY f.credit_date, f.id{}",
        if lock { " FOR UPDATE OF f" } else { "" }
    );
    let rows: Vec<(i64, NaiveDate, i64)> = sqlx::query_as(&sql).bind(customer_id).fetch_all(&mut **tx).await?;
    Ok(rows.into_iter().filter(|(_, _, balance)| *balance > 0).collect())
}

fn plan_of(
    customer_id: i32,
    customer_name: String,
    balances: &[(i64, NaiveDate, i64)],
    amount: i64,
    applied: bool,
) -> Result<CustomerPaymentPlan, AppError> {
    let total: i64 = balances.iter().map(|(_, _, b)| b).sum();
    if total == 0 {
        return Err(AppError::validation("El cliente no tiene fiados con saldo"));
    }
    if amount > total {
        return Err(AppError::validation(&format!(
            "El abono supera lo que debe el cliente (saldo total {total})"
        )));
    }
    let shares = allocate_oldest_first(balances, amount);
    let allocations = shares
        .iter()
        .map(|(id, take)| {
            let (_, date, before) = balances.iter().find(|(b, _, _)| b == id).expect("el reparto sale de los saldos");
            PaymentAllocation {
                fiado_id: *id,
                credit_date: *date,
                balance_before: *before,
                applied: *take,
                balance_after: before - take,
                payment_id: None,
            }
        })
        .collect();
    Ok(CustomerPaymentPlan { customer_id, customer_name, total_balance: total, amount, allocations, balance_after: total - amount, applied })
}

async fn customer_name(tx: &mut Transaction<'_, Postgres>, customer_id: i32) -> Result<String, AppError> {
    sqlx::query_scalar("SELECT name FROM customers WHERE id = $1")
        .bind(customer_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::validation("El cliente no existe"))
}

/// Vista previa: cómo se repartiría el abono. No escribe nada.
pub async fn preview_customer_payment(pool: &PgPool, customer_id: i32, amount: i64) -> Result<CustomerPaymentPlan, AppError> {
    check_amount(amount)?;
    let mut tx = pool.begin().await?;
    let name = customer_name(&mut tx, customer_id).await?;
    let balances = customer_balances(&mut tx, customer_id, false).await?;
    tx.rollback().await?;
    plan_of(customer_id, name, &balances, amount, false)
}

/// Aplica el abono del cliente: un abono por cada fiado tocado, todo en una transacción.
pub async fn register_customer_payment(pool: &PgPool, customer_id: i32, dto: CustomerPaymentDto) -> Result<CustomerPaymentPlan, AppError> {
    check_amount(dto.amount)?;
    let method = dto.method.unwrap_or_else(|| "cash".to_string());
    if !METHODS.contains(&method.as_str()) {
        return Err(AppError::validation("Método de pago no válido"));
    }
    let note = clean_text(dto.note, "La nota", 270)?;
    let actor = actor(dto.performed_by);
    let mut tx = pool.begin().await?;
    if let Some(key) = dto.idempotency_key {
        let request = PaymentRequest { key, kind: "customer", target_id: i64::from(customer_id), amount: dto.amount, method: &method };
        if let Some(previous) = claim_request(&mut tx, &request).await? {
            tx.rollback().await?;
            return serde_json::from_value(previous).map_err(|_| AppError::conflict("El abono ya se envió. Revisa el saldo antes de repetirlo"));
        }
    }
    let name = customer_name(&mut tx, customer_id).await?;
    // Con los fiados bloqueados: dos abonos a la vez no se pisan ni pasan del saldo.
    let balances = customer_balances(&mut tx, customer_id, true).await?;
    let mut plan = plan_of(customer_id, name, &balances, dto.amount, true)?;
    let tag = match &note {
        Some(text) => format!("Abono por cliente · {text}"),
        None => "Abono por cliente".to_string(),
    };
    for allocation in &mut plan.allocations {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO fiado_payments (fiado_id, origin, amount, method, paid_at, received_by, note, created_by)
             VALUES ($1, 'pc', $2, $3, NOW(), $4, $5, $4) RETURNING id",
        )
        .bind(allocation.fiado_id)
        .bind(allocation.applied)
        .bind(&method)
        .bind(&actor)
        .bind(&tag)
        .fetch_one(&mut *tx)
        .await?;
        allocation.payment_id = Some(id);
    }
    audit(
        &mut tx,
        &actor,
        "fiado.customer_payment",
        ("customer", i64::from(customer_id)),
        format!("Abono de {} a {} repartido en {} fiado(s)", dto.amount, plan.customer_name, plan.allocations.len()),
        json!({
            "amount": dto.amount, "method": method, "balance_after": plan.balance_after,
            "allocations": plan.allocations.iter().map(|a| json!({ "fiado_id": a.fiado_id, "applied": a.applied, "payment_id": a.payment_id })).collect::<Vec<_>>(),
        }),
    )
    .await?;
    if let Some(key) = dto.idempotency_key {
        finish_request(&mut tx, key, json!(plan)).await?;
    }
    tx.commit().await?;
    Ok(plan)
}

pub async fn void_payment(pool: &PgPool, payment_id: i64, dto: VoidDto) -> Result<i64, AppError> {
    let reason = clean_text(Some(dto.reason), "El motivo", 200)?
        .ok_or_else(|| AppError::validation("Escribe el motivo de la anulación"))?;
    let actor = actor(dto.performed_by);
    let mut tx = pool.begin().await?;
    let row: Option<(i64, String, i64)> = sqlx::query_as(
        "SELECT fiado_id, status, amount FROM fiado_payments WHERE id = $1 FOR UPDATE",
    )
    .bind(payment_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((fiado_id, status, amount)) = row else {
        return Err(AppError::not_found("El abono no existe"));
    };
    if status != "active" {
        return Err(AppError::conflict("El abono ya estaba anulado"));
    }
    sqlx::query(
        "UPDATE fiado_payments SET status = 'voided', voided_at = NOW(), void_reason = $2, voided_by = $3
          WHERE id = $1",
    )
    .bind(payment_id)
    .bind(&reason)
    .bind(&actor)
    .execute(&mut *tx)
    .await?;
    audit(
        &mut tx,
        &actor,
        "fiado.payment_void",
        ("fiado", fiado_id),
        format!("Abono #{payment_id} anulado en el fiado #{fiado_id}"),
        json!({ "payment_id": payment_id, "amount": amount, "reason": reason }),
    )
    .await?;
    tx.commit().await?;
    Ok(fiado_id)
}

pub async fn void(pool: &PgPool, fiado_id: i64, dto: VoidDto) -> Result<(), AppError> {
    let reason = clean_text(Some(dto.reason), "El motivo", 200)?
        .ok_or_else(|| AppError::validation("Escribe el motivo de la anulación"))?;
    let actor = actor(dto.performed_by);
    let mut tx = pool.begin().await?;
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT status, store_name FROM fiados WHERE id = $1 FOR UPDATE")
            .bind(fiado_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((status, store)) = row else {
        return Err(AppError::not_found("El fiado no existe"));
    };
    if status != "active" {
        return Err(AppError::conflict("El fiado ya estaba anulado"));
    }
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fiado_payments WHERE fiado_id = $1 AND status = 'active'",
    )
    .bind(fiado_id)
    .fetch_one(&mut *tx)
    .await?;
    if active > 0 {
        return Err(AppError::conflict("Anula primero los abonos de este fiado"));
    }
    sqlx::query(
        "UPDATE fiados SET status = 'voided', voided_at = NOW(), void_reason = $2, voided_by = $3 WHERE id = $1",
    )
    .bind(fiado_id)
    .bind(&reason)
    .bind(&actor)
    .execute(&mut *tx)
    .await?;
    audit(
        &mut tx,
        &actor,
        "fiado.void",
        ("fiado", fiado_id),
        format!("Fiado #{fiado_id} de {store} anulado"),
        json!({ "reason": reason }),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Da por perdido lo que falta de un fiado incobrable. Lo ya abonado se conserva; el saldo queda en cero
/// (se suma a lo descontado) y el motivo queda en la nota y en la auditoría.
pub async fn write_off(pool: &PgPool, fiado_id: i64, dto: VoidDto) -> Result<(), AppError> {
    let reason = clean_text(Some(dto.reason), "El motivo", 200)?
        .ok_or_else(|| AppError::validation("Escribe el motivo"))?;
    let actor = actor(dto.performed_by);
    let mut tx = pool.begin().await?;
    let row: Option<(String, String, i64)> =
        sqlx::query_as("SELECT status, store_name, total - returned FROM fiados WHERE id = $1 FOR UPDATE")
            .bind(fiado_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((status, store, owed)) = row else {
        return Err(AppError::not_found("El fiado no existe"));
    };
    let paid: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount), 0)::bigint FROM fiado_payments WHERE fiado_id = $1 AND status = 'active'",
    )
    .bind(fiado_id)
    .fetch_one(&mut *tx)
    .await?;
    let balance = owed - paid;
    if status != "active" || balance <= 0 {
        return Err(AppError::conflict("Este fiado no tiene saldo por cobrar"));
    }
    sqlx::query(
        "UPDATE fiados SET returned = returned + $2, note = concat_ws(' · ', note, 'Dado por perdido: ' || $3) WHERE id = $1",
    )
    .bind(fiado_id)
    .bind(balance)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;
    audit(
        &mut tx,
        &actor,
        "fiado.write_off",
        ("fiado", fiado_id),
        format!("Fiado #{fiado_id} de {store} dado por perdido"),
        json!({ "reason": reason, "amount": balance }),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, day).unwrap()
    }

    #[test]
    fn the_oldest_is_paid_first_and_the_parts_add_up_exactly() {
        let balances = [(1, d(1), 30_000), (2, d(5), 50_000), (3, d(9), 20_000)];
        assert_eq!(allocate_oldest_first(&balances, 30_000), vec![(1, 30_000)]);
        assert_eq!(allocate_oldest_first(&balances, 30_001), vec![(1, 30_000), (2, 1)]);
        assert_eq!(allocate_oldest_first(&balances, 100_000), vec![(1, 30_000), (2, 50_000), (3, 20_000)]);
        for amount in 1..=100_000_i64 {
            let parts = allocate_oldest_first(&balances, amount);
            assert_eq!(parts.iter().map(|(_, a)| a).sum::<i64>(), amount, "{amount}");
            // Solo el último fiado tocado puede quedar a medias.
            for (i, (id, take)) in parts.iter().enumerate() {
                let balance = balances.iter().find(|(b, _, _)| b == id).unwrap().2;
                assert!(i == parts.len() - 1 || *take == balance);
            }
        }
        assert!(allocate_oldest_first(&balances, 0).is_empty());
    }
}
