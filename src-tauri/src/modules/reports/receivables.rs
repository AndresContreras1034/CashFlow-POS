//! R1: cuentas por cobrar — fiados envejecidos y riesgo por tienda. SOLO LECTURA, foto de HOY.
//!
//! El saldo de cada fiado es la misma expresión de la pantalla Fiados (`total − abonos activos`, solo
//! fiados no anulados con saldo > 0), así que `suma de saldos del reporte = total de Fiados`.
//! Edad = hoy − fecha del fiado. Cubetas: 0-7, 8-30, 31-60 y más de 60 días.

use std::collections::HashMap;

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;

/// Tiendas que se devuelven (el resto se dice en `truncated`).
const MAX_STORES: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Risk {
    Red,
    Amber,
    Green,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AgingBucket {
    pub label: &'static str,
    pub amount: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StoreReceivable {
    pub customer_id: Option<i32>,
    pub store_name: String,
    /// Tienda del celular que aún no está vinculada a un cliente del PC.
    pub unlinked: bool,
    pub worker_name: Option<String>,
    pub debt: i64,
    pub buckets: [i64; 4],
    pub overdue: i64,
    pub fiados: i64,
    pub max_days: i32,
    /// Parte de la deuda con más de 30 días, en bps (10.000 = 100 %).
    pub over_30_bps: i64,
    /// Lo abonado sobre lo fiado en toda la historia de la tienda, en bps; `None` sin historia.
    pub paid_ratio_bps: Option<i64>,
    pub sales_12m: i64,
    /// Meses de compra que debe (deuda / promedio mensual de compras de 12 meses), en centésimas de mes.
    pub months_owed_x100: Option<i64>,
    pub risk: Risk,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReceivablesAging {
    pub today: NaiveDate,
    pub total_debt: i64,
    pub total_fiados: i64,
    pub buckets: Vec<AgingBucket>,
    pub overdue_amount: i64,
    pub overdue_count: i64,
    pub red_stores: i64,
    pub stores: Vec<StoreReceivable>,
    pub truncated: bool,
}

const LABELS: [&str; 4] = ["0-7 días", "8-30 días", "31-60 días", "Más de 60 días"];

/// Semáforo (regla simple y explicada): rojo si hay saldo de más de 60 días o debe más de 1,5 meses de lo
/// que compra; ámbar si hay saldo de 31-60 días o vencido; verde en el resto. Siempre dice el motivo.
pub fn classify(buckets: &[i64; 4], overdue: i64, months_owed_x100: Option<i64>) -> (Risk, String) {
    if buckets[3] > 0 {
        return (Risk::Red, "Tiene deuda de más de 60 días".to_string());
    }
    if let Some(months) = months_owed_x100.filter(|months| *months > 150) {
        return (Risk::Red, format!("Debe {} meses de lo que compra", fmt_months(months)));
    }
    if buckets[2] > 0 {
        return (Risk::Amber, "Tiene deuda de 31 a 60 días".to_string());
    }
    if overdue > 0 {
        return (Risk::Amber, "Tiene fiados vencidos".to_string());
    }
    (Risk::Green, "Al día".to_string())
}

/// División entera redondeada a lo más cercano (mitad hacia arriba), sin pasar por decimales.
fn round_div(numerator: i128, denominator: i128) -> i64 {
    ((numerator * 2 + denominator) / (denominator * 2)) as i64
}

/// `numerador / denominador` en bps (10.000 = 100 %); `None` si el denominador es 0.
fn ratio_bps(numerator: i64, denominator: i64) -> Option<i64> {
    (denominator > 0).then(|| round_div(i128::from(numerator) * 10_000, i128::from(denominator)))
}

fn fmt_months(x100: i64) -> String {
    let (whole, frac) = (x100 / 100, x100 % 100);
    if frac == 0 {
        whole.to_string()
    } else {
        format!("{whole},{frac:02}").trim_end_matches('0').to_string()
    }
}

#[derive(sqlx::FromRow)]
struct GroupRow {
    customer_id: Option<i32>,
    store_name: String,
    worker_name: Option<String>,
    debt: i64,
    b0: i64,
    b1: i64,
    b2: i64,
    b3: i64,
    overdue: i64,
    fiados: i64,
    max_days: i32,
    hist_total: i64,
    hist_paid: i64,
}

pub async fn aging(
    pool: &PgPool,
    worker_id: Option<&str>,
    only_overdue: bool,
    min_amount: i64,
) -> Result<ReceivablesAging, AppError> {
    let today: NaiveDate = sqlx::query_scalar("SELECT debt_today()").fetch_one(pool).await?;
    let rows: Vec<GroupRow> = sqlx::query_as(
        "WITH f AS (
             SELECT f.id, f.customer_id, f.store_name, f.worker_id, f.worker_name, f.credit_date, f.due_date, f.total - f.returned AS total,
                    COALESCE(f.customer_id::TEXT, 'k:' || COALESCE(f.store_key, f.store_name)) AS gkey,
                    COALESCE(p.paid, 0)::BIGINT AS paid,
                    ($1::DATE - f.credit_date) AS age
               FROM fiados f
               LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM fiado_payments
                                   WHERE fiado_id = f.id AND status = 'active') p ON TRUE
              WHERE f.status = 'active' AND ($2::TEXT IS NULL OR f.worker_id = $2)
         )
         SELECT MAX(customer_id) AS customer_id, MAX(store_name) AS store_name,
                (ARRAY_AGG(worker_name ORDER BY credit_date DESC))[1] AS worker_name,
                COALESCE(SUM(total - paid) FILTER (WHERE total - paid > 0), 0)::BIGINT AS debt,
                COALESCE(SUM(total - paid) FILTER (WHERE total - paid > 0 AND age <= 7), 0)::BIGINT AS b0,
                COALESCE(SUM(total - paid) FILTER (WHERE total - paid > 0 AND age BETWEEN 8 AND 30), 0)::BIGINT AS b1,
                COALESCE(SUM(total - paid) FILTER (WHERE total - paid > 0 AND age BETWEEN 31 AND 60), 0)::BIGINT AS b2,
                COALESCE(SUM(total - paid) FILTER (WHERE total - paid > 0 AND age > 60), 0)::BIGINT AS b3,
                COALESCE(SUM(total - paid) FILTER (WHERE total - paid > 0 AND due_date < $1), 0)::BIGINT AS overdue,
                (COUNT(*) FILTER (WHERE total - paid > 0))::BIGINT AS fiados,
                COALESCE(MAX(age) FILTER (WHERE total - paid > 0), 0)::INT AS max_days,
                COALESCE(SUM(total), 0)::BIGINT AS hist_total,
                COALESCE(SUM(paid), 0)::BIGINT AS hist_paid
           FROM f GROUP BY gkey
         HAVING COUNT(*) FILTER (WHERE total - paid > 0) > 0",
    )
    .bind(today)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;

    let ids: Vec<i32> = rows.iter().filter_map(|row| row.customer_id).collect();
    let sales: Vec<(i32, i64)> = sqlx::query_as(
        "SELECT customer_id, COALESCE(SUM(total), 0)::BIGINT
           FROM sales
          WHERE status = 'completed' AND courtesy_reason IS NULL AND customer_id = ANY($1)
            AND created_at >= ($2::DATE - 365)::TIMESTAMP AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1)
          GROUP BY customer_id",
    )
    .bind(&ids)
    .bind(today)
    .fetch_all(pool)
    .await?;
    let sales: HashMap<i32, i64> = sales.into_iter().collect();

    let mut totals = [0i64; 4];
    let mut counts = [0i64; 4];
    let mut stores: Vec<StoreReceivable> = Vec::new();
    let (mut total_debt, mut total_fiados, mut overdue_amount) = (0i64, 0i64, 0i64);
    for row in rows {
        // Conteo por cubeta: se pide aparte para no depender del orden de las sumas.
        let buckets = [row.b0, row.b1, row.b2, row.b3];
        let sales_12m = row.customer_id.and_then(|id| sales.get(&id).copied()).unwrap_or(0);
        // deuda / (ventas_12m / 12) en centésimas de mes = deuda × 1.200 / ventas_12m, redondeado.
        let months_owed_x100 = (sales_12m > 0).then(|| round_div(i128::from(row.debt) * 1200, i128::from(sales_12m)));
        let (risk, reason) = classify(&buckets, row.overdue, months_owed_x100);
        for (i, amount) in buckets.iter().enumerate() {
            totals[i] += amount;
        }
        total_debt += row.debt;
        total_fiados += row.fiados;
        overdue_amount += row.overdue;
        let over_30 = row.b2 + row.b3;
        stores.push(StoreReceivable {
            customer_id: row.customer_id,
            store_name: row.store_name,
            unlinked: row.customer_id.is_none(),
            worker_name: row.worker_name,
            debt: row.debt,
            buckets,
            overdue: row.overdue,
            fiados: row.fiados,
            max_days: row.max_days,
            over_30_bps: ratio_bps(over_30, row.debt).unwrap_or(0),
            paid_ratio_bps: ratio_bps(row.hist_paid, row.hist_total),
            sales_12m,
            months_owed_x100,
            risk,
            reason,
        });
    }
    // Conteos por cubeta (fiados con saldo, no tiendas).
    let counted: Vec<(i64, i64)> = sqlx::query_as(
        "WITH f AS (
             SELECT f.total - f.returned - COALESCE(p.paid, 0) AS balance, ($1::DATE - f.credit_date) AS age
               FROM fiados f
               LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM fiado_payments WHERE fiado_id = f.id AND status = 'active') p ON TRUE
              WHERE f.status = 'active' AND ($2::TEXT IS NULL OR f.worker_id = $2)
         )
         SELECT CASE WHEN age <= 7 THEN 0 WHEN age <= 30 THEN 1 WHEN age <= 60 THEN 2 ELSE 3 END::BIGINT AS bucket, COUNT(*)::BIGINT
           FROM f WHERE balance > 0 GROUP BY 1",
    )
    .bind(today)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;
    for (bucket, count) in counted {
        if let Some(slot) = counts.get_mut(bucket as usize) {
            *slot = count;
        }
    }
    let overdue_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::BIGINT FROM fiados f
          WHERE f.status = 'active' AND f.due_date < $1 AND ($2::TEXT IS NULL OR f.worker_id = $2)
            AND f.total - f.returned - COALESCE((SELECT SUM(amount) FROM fiado_payments WHERE fiado_id = f.id AND status = 'active'), 0) > 0",
    )
    .bind(today)
    .bind(worker_id)
    .fetch_one(pool)
    .await?;

    let red_stores = stores.iter().filter(|store| store.risk == Risk::Red).count() as i64;
    stores.retain(|store| store.debt >= min_amount && (!only_overdue || store.overdue > 0));
    let rank = |risk: Risk| match risk {
        Risk::Red => 0,
        Risk::Amber => 1,
        Risk::Green => 2,
    };
    stores.sort_by(|a, b| (rank(a.risk), -a.debt, &a.store_name).cmp(&(rank(b.risk), -b.debt, &b.store_name)));
    let truncated = stores.len() > MAX_STORES;
    stores.truncate(MAX_STORES);

    Ok(ReceivablesAging {
        today,
        total_debt,
        total_fiados,
        buckets: (0..4).map(|i| AgingBucket { label: LABELS[i], amount: totals[i], count: counts[i] }).collect(),
        overdue_amount,
        overdue_count,
        red_stores,
        stores,
        truncated,
    })
}

/// Fiados envejecidos y riesgo por tienda, al día de hoy. Filtros: vendedor, solo vencidos, monto mínimo.
#[tauri::command]
pub async fn get_receivables_aging(
    pool: State<'_, DbPool>,
    worker_id: Option<String>,
    only_overdue: Option<bool>,
    min_amount: Option<i64>,
) -> Result<ReceivablesAging, String> {
    aging(&pool, worker_id.as_deref().filter(|w| !w.is_empty()), only_overdue.unwrap_or(false), min_amount.unwrap_or(0).max(0))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_semaforo_explica_su_motivo() {
        assert_eq!(classify(&[0, 0, 0, 5], 0, None).0, Risk::Red);
        let (risk, reason) = classify(&[10, 0, 0, 0], 0, Some(240));
        assert_eq!((risk, reason.as_str()), (Risk::Red, "Debe 2,4 meses de lo que compra"));
        assert_eq!(classify(&[0, 0, 7, 0], 0, Some(100)).0, Risk::Amber);
        assert_eq!(classify(&[10, 0, 0, 0], 3, None).0, Risk::Amber);
        assert_eq!(classify(&[10, 0, 0, 0], 0, Some(150)), (Risk::Green, "Al día".to_string()));
        assert_eq!(fmt_months(300), "3");
        assert_eq!(fmt_months(155), "1,55");
    }
}
