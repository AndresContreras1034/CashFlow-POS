//! R8: mezcla de pago — qué parte de lo vendido se cobró (por método) y qué parte quedó fiada.
//! SOLO LECTURA, del resumen diario por vendedor (migración 096).
//!
//! Por venta completada y sin cortesía: fiado = max(total − pagado, 0). Si se pagó de más (vuelto mal
//! registrado) la diferencia se muestra como «pagado de más», no se esconde. La suma de ventas es la
//! misma `gross_sales` de los KPIs. Cobranza efectiva = abonos vigentes de fiado cobrados en el rango
//! ÷ lo fiado en el rango (por día de negocio del abono).

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use super::dto::DateRange;
use super::summary;
use crate::db::DbPool;
use crate::errors::app_error::AppError;

const MAX_RANGE_DAYS: i64 = 1_830;

#[derive(Debug, Clone, Serialize, PartialEq, Eq, sqlx::FromRow)]
pub struct MixTotals {
    pub sales: i64,
    pub tickets: i64,
    pub cash: i64,
    pub card: i64,
    pub transfer: i64,
    pub credit: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MixMonth {
    pub month: NaiveDate,
    pub totals: MixTotals,
    pub credit_bps: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PaymentMix {
    pub date_from: NaiveDate,
    pub date_to: NaiveDate,
    pub totals: MixTotals,
    /// Cobrado de más: pagos − (ventas − fiado). Debe ser 0; si no, hay ventas con pagos que no cuadran.
    pub overpaid: i64,
    pub credit_bps: Option<i64>,
    /// Puntos (en bps) que subió o bajó el fiado frente al período anterior de igual largo.
    pub credit_change_bps: Option<i64>,
    pub collected: i64,
    pub collection_bps: Option<i64>,
    pub months: Vec<MixMonth>,
}

fn bps(numerator: i64, denominator: i64) -> Option<i64> {
    (denominator > 0).then(|| ((i128::from(numerator) * 20_000 + i128::from(denominator)) / (i128::from(denominator) * 2)) as i64)
}

/// Lectura del resumen para un rango; `worker_id` filtra a una persona (`""` = sin vendedor).
pub async fn mix_totals(pool: &PgPool, from: NaiveDate, to: NaiveDate, worker_id: Option<&str>) -> Result<MixTotals, sqlx::Error> {
    sqlx::query_as(
        "SELECT COALESCE(SUM(sales_total), 0)::BIGINT AS sales, COALESCE(SUM(tickets), 0)::BIGINT AS tickets,
                COALESCE(SUM(paid_cash), 0)::BIGINT AS cash, COALESCE(SUM(paid_card), 0)::BIGINT AS card,
                COALESCE(SUM(paid_transfer), 0)::BIGINT AS transfer, COALESCE(SUM(credit_total), 0)::BIGINT AS credit
           FROM sales_daily_seller WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3)",
    )
    .bind(from)
    .bind(to)
    .bind(worker_id)
    .fetch_one(pool)
    .await
}

/// El mismo cálculo directo sobre las ventas (fuente de verdad), para las pruebas de igualdad.
pub async fn mix_totals_direct(pool: &PgPool, timezone: &str, from: NaiveDate, to: NaiveDate) -> Result<MixTotals, sqlx::Error> {
    sqlx::query_as(
        "WITH sel AS (
             SELECT s.id, s.total FROM sales s
              WHERE s.status = 'completed' AND s.courtesy_reason IS NULL
                AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
                AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
         ), paid AS (
             SELECT sp.sale_id, SUM(sp.amount) AS total,
                    COALESCE(SUM(sp.amount) FILTER (WHERE sp.method = 'cash'), 0) AS cash,
                    COALESCE(SUM(sp.amount) FILTER (WHERE sp.method = 'card'), 0) AS card,
                    COALESCE(SUM(sp.amount) FILTER (WHERE sp.method = 'transfer'), 0) AS transfer
               FROM sale_payments sp JOIN sel ON sel.id = sp.sale_id GROUP BY sp.sale_id
         )
         SELECT COALESCE(SUM(sel.total), 0)::BIGINT AS sales, COUNT(*)::BIGINT AS tickets,
                COALESCE(SUM(paid.cash), 0)::BIGINT AS cash, COALESCE(SUM(paid.card), 0)::BIGINT AS card,
                COALESCE(SUM(paid.transfer), 0)::BIGINT AS transfer,
                COALESCE(SUM(GREATEST(sel.total - COALESCE(paid.total, 0), 0)), 0)::BIGINT AS credit
           FROM sel LEFT JOIN paid ON paid.sale_id = sel.id",
    )
    .bind(from)
    .bind(to)
    .bind(timezone)
    .fetch_one(pool)
    .await
}

pub async fn payment_mix(pool: &PgPool, from: NaiveDate, to: NaiveDate, worker_id: Option<&str>) -> Result<PaymentMix, AppError> {
    if to < from {
        return Err(AppError::Validation("La fecha final no puede ser anterior a la inicial".into()));
    }
    let days = (to - from).num_days() + 1;
    if days > MAX_RANGE_DAYS {
        return Err(AppError::Validation("El rango es demasiado largo para este reporte".into()));
    }
    let timezone: String = sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(pool).await?;
    let previous_from = from - chrono::Duration::days(days);
    summary::refresh(pool, &timezone, Some(&DateRange { from: previous_from, to })).await?;
    let totals = mix_totals(pool, from, to, worker_id).await?;
    let previous = mix_totals(pool, previous_from, from - chrono::Duration::days(1), worker_id).await?;
    let months: Vec<(NaiveDate, i64, i64, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT DATE_TRUNC('month', day::TIMESTAMP)::DATE, SUM(sales_total)::BIGINT, SUM(tickets)::BIGINT, SUM(paid_cash)::BIGINT,
                SUM(paid_card)::BIGINT, SUM(paid_transfer)::BIGINT, SUM(credit_total)::BIGINT
           FROM sales_daily_seller WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3)
          GROUP BY 1 ORDER BY 1",
    )
    .bind(from)
    .bind(to)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;
    let collected: i64 = sqlx::query_scalar(
        // Solo abonos a lo fiado EN el período: los de deudas viejas daban «cobraste el 500 %».
        "SELECT COALESCE(SUM(p.amount), 0)::BIGINT FROM fiado_payments p
           JOIN fiados f ON f.id = p.fiado_id AND f.status = 'active' AND f.credit_date BETWEEN $1 AND $2
          WHERE p.status = 'active' AND (p.paid_at AT TIME ZONE $3)::DATE BETWEEN $1 AND $2
            AND ($4::TEXT IS NULL OR f.worker_id = $4)",
    )
    .bind(from)
    .bind(to)
    .bind(&timezone)
    .bind(worker_id)
    .fetch_one(pool)
    .await?;
    let credit_bps = bps(totals.credit, totals.sales);
    Ok(PaymentMix {
        date_from: from,
        date_to: to,
        overpaid: (totals.cash + totals.card + totals.transfer + totals.credit - totals.sales).max(0),
        credit_bps,
        credit_change_bps: credit_bps.zip(bps(previous.credit, previous.sales)).map(|(now, before)| now - before),
        collected,
        collection_bps: bps(collected, totals.credit),
        months: months
            .into_iter()
            .map(|(month, sales, tickets, cash, card, transfer, credit)| {
                let totals = MixTotals { sales, tickets, cash, card, transfer, credit };
                MixMonth { month, credit_bps: bps(credit, sales), totals }
            })
            .collect(),
        totals,
    })
}

#[tauri::command]
pub async fn get_payment_mix(
    pool: State<'_, DbPool>,
    date_from: NaiveDate,
    date_to: NaiveDate,
    worker_id: Option<String>,
) -> Result<PaymentMix, String> {
    payment_mix(&pool, date_from, date_to, worker_id.as_deref()).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::bps;

    #[test]
    fn los_porcentajes_no_dividen_por_cero() {
        assert_eq!(bps(1, 4), Some(2_500));
        assert_eq!(bps(5, 0), None);
    }
}
