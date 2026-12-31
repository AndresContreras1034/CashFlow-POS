//! PERF-04: resumen diario de ventas para los reportes de rango largo.
//!
//! El resumen (`sales_daily_summary`) guarda, por día local, los totales «crudos» que suman los KPIs
//! y la serie. NO es fuente de verdad:
//!  * cada día se calcula con el MISMO código que el cálculo directo (`fetch_raw_totals`), dentro de
//!    una transacción con una sola foto de la base;
//!  * los triggers de la migración 094 marcan «sucio» cualquier día cuyas ventas o renglones cambien
//!    (importar, editar, anular, devolver, completar costos…) y aquí se recalculan ANTES de leer;
//!  * si cambia la zona horaria, todo se reconstruye;
//!  * `rebuild_all` lo borra y lo reconstruye desde las ventas cuando se quiera.
//!
//! Los rangos cortos (< `SUMMARY_MIN_DAYS` días) siguen leyendo directo: allí no hay nada que ganar.

use chrono::NaiveDate;
use sqlx::PgPool;

use super::dto::{DateRange, RankBy, TimeSeriesPoint};
use super::repository::{
    fetch_raw_totals, fetch_variant_totals, CategoryRankingRow, ItemTotals, ProductRankingRow, RawTotals,
    SalesTotals,
};

/// Desde cuántos días (inclusive) un reporte lee del resumen.
pub const SUMMARY_MIN_DAYS: i64 = 62;
/// Días que se recalculan por vuelta.
const BATCH: i64 = 500;

pub fn should_use_summary(range: &DateRange) -> bool {
    (range.to - range.from).num_days() + 1 >= SUMMARY_MIN_DAYS
}

/// Marca todos los días con ventas como pendientes (la zona horaria define el día) y vacía el resumen.
async fn reset(pool: &PgPool, timezone: &str) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM sales_daily_summary").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM sales_daily_variant").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM sales_daily_seller").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM sales_daily_returns").execute(&mut *tx).await?;
    sqlx::query("DELETE FROM sales_daily_dirty").execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO sales_daily_dirty (day, stamp)
         SELECT d, nextval('sales_summary_stamp')
           FROM (SELECT DISTINCT (created_at AT TIME ZONE $1)::DATE AS d FROM sales
                 UNION SELECT DISTINCT (created_at AT TIME ZONE $1)::DATE FROM sale_returns) x",
    )
    .bind(timezone)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO sales_summary_meta (id, timezone) VALUES (1, $1)
         ON CONFLICT (id) DO UPDATE SET timezone = EXCLUDED.timezone, built_at = NOW()",
    )
    .bind(timezone)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// El resumen lo escribe uno a la vez: varios reportes a la vez (o los dos períodos de los indicadores)
/// chocaban al construirlo («Ya existe un registro con esos datos»).
static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Reconstruye el resumen completo desde las ventas (idempotente). Devuelve los días recalculados.
pub async fn rebuild_all(pool: &PgPool, timezone: &str) -> Result<u64, sqlx::Error> {
    {
        let _writing = WRITING.lock().await;
        reset(pool, timezone).await?;
    }
    refresh(pool, timezone, None).await
}

/// Recalcula los días sucios (los de `range`, o todos si es `None`). Devuelve cuántos recalculó.
pub async fn refresh(pool: &PgPool, timezone: &str, range: Option<&DateRange>) -> Result<u64, sqlx::Error> {
    let _writing = WRITING.lock().await;
    let built: Option<String> = sqlx::query_scalar("SELECT timezone FROM sales_summary_meta WHERE id = 1")
        .fetch_optional(pool)
        .await?;
    if built.as_deref() != Some(timezone) {
        reset(pool, timezone).await?;
    }
    let (from, to) = match range {
        Some(range) => (Some(range.from), Some(range.to)),
        None => (None, None),
    };
    let mut done = 0u64;
    loop {
        let dirty: Vec<(NaiveDate, i64)> = sqlx::query_as(
            "SELECT day, stamp FROM sales_daily_dirty
              WHERE ($1::DATE IS NULL OR day >= $1) AND ($2::DATE IS NULL OR day <= $2)
              ORDER BY day LIMIT $3",
        )
        .bind(from)
        .bind(to)
        .bind(BATCH)
        .fetch_all(pool)
        .await?;
        if dirty.is_empty() {
            return Ok(done);
        }
        for (day, stamp) in dirty {
            recompute_day(pool, timezone, day).await?;
            // Solo se limpia si nadie lo volvió a marcar mientras se calculaba.
            sqlx::query("DELETE FROM sales_daily_dirty WHERE day = $1 AND stamp = $2")
                .bind(day)
                .bind(stamp)
                .execute(pool)
                .await?;
            done += 1;
        }
    }
}

async fn recompute_day(pool: &PgPool, timezone: &str, day: NaiveDate) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ WRITE").execute(&mut *tx).await?;
    let raw = fetch_raw_totals(&mut tx, &DateRange { from: day, to: day }, timezone).await?;
    let variants = fetch_variant_totals(&mut tx, &DateRange { from: day, to: day }, timezone).await?;
    sqlx::query("DELETE FROM sales_daily_variant WHERE day = $1").bind(day).execute(&mut *tx).await?;
    if !variants.is_empty() {
        let ids: Vec<i32> = variants.iter().map(|v| v.variant_id).collect();
        let units: Vec<i64> = variants.iter().map(|v| v.units_milli).collect();
        let gross: Vec<i64> = variants.iter().map(|v| v.gross_revenue).collect();
        let revenue: Vec<i64> = variants.iter().map(|v| v.revenue).collect();
        let profit: Vec<String> = variants.iter().map(|v| v.profit.clone()).collect();
        let costed: Vec<i64> = variants.iter().map(|v| v.costed_revenue).collect();
        let uncosted: Vec<i64> = variants.iter().map(|v| v.uncosted_milli).collect();
        sqlx::query(
            "INSERT INTO sales_daily_variant (day, variant_id, units_milli, gross_revenue, revenue, profit, costed_revenue, uncosted_milli)
             SELECT $1, v, u, g, r, p::NUMERIC, c, x
               FROM UNNEST($2::INT[], $3::BIGINT[], $4::BIGINT[], $5::BIGINT[], $6::TEXT[], $7::BIGINT[], $8::BIGINT[])
                    AS t(v, u, g, r, p, c, x)",
        )
        .bind(day)
        .bind(&ids)
        .bind(&units)
        .bind(&gross)
        .bind(&revenue)
        .bind(&profit)
        .bind(&costed)
        .bind(&uncosted)
        .execute(&mut *tx)
        .await?;
    }
    recompute_sellers(&mut tx, timezone, day).await?;
    let (s, i) = (&raw.sales, &raw.items);
    let any_sale = s.tickets + s.cancelled_count + s.refunded_count + s.courtesy_count > 0 || i.units_sold_milli != 0;
    if any_sale {
        sqlx::query(
            "INSERT INTO sales_daily_summary (day, tickets, gross_sales, discount_total, tax_total, cancelled_count,
                 refunded_count, courtesy_count, courtesy_value, cogs, units_sold_milli, items_without_cost,
                 courtesy_cost, cogs_costed_non_courtesy, uncosted_tickets, profit_base_net_sales)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
             ON CONFLICT (day) DO UPDATE SET tickets = EXCLUDED.tickets, gross_sales = EXCLUDED.gross_sales,
                 discount_total = EXCLUDED.discount_total, tax_total = EXCLUDED.tax_total,
                 cancelled_count = EXCLUDED.cancelled_count, refunded_count = EXCLUDED.refunded_count,
                 courtesy_count = EXCLUDED.courtesy_count, courtesy_value = EXCLUDED.courtesy_value,
                 cogs = EXCLUDED.cogs, units_sold_milli = EXCLUDED.units_sold_milli,
                 items_without_cost = EXCLUDED.items_without_cost, courtesy_cost = EXCLUDED.courtesy_cost,
                 cogs_costed_non_courtesy = EXCLUDED.cogs_costed_non_courtesy,
                 uncosted_tickets = EXCLUDED.uncosted_tickets, profit_base_net_sales = EXCLUDED.profit_base_net_sales",
        )
        .bind(day)
        .bind(s.tickets)
        .bind(s.gross_sales)
        .bind(s.discount_total)
        .bind(s.tax_total)
        .bind(s.cancelled_count)
        .bind(s.refunded_count)
        .bind(s.courtesy_count)
        .bind(s.courtesy_value)
        .bind(i.cogs)
        .bind(i.units_sold_milli)
        .bind(i.items_without_cost)
        .bind(i.courtesy_cost)
        .bind(i.cogs_costed_non_courtesy)
        .bind(i.uncosted_tickets)
        .bind(i.profit_base_net_sales)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("DELETE FROM sales_daily_summary WHERE day = $1").bind(day).execute(&mut *tx).await?;
    }
    tx.commit().await
}

/// Atribución de cada venta a quien la trajo en su jornada (la misma de la nómina: una fila por
/// venta y vendedor). Las ventas sin atribución quedan con vendedor `''`.
pub(super) const ATTRIBUTED_CTE: &str = "attributed AS (
             SELECT DISTINCT i.sale_id, x.worker_id
               FROM imported_workday_sales i
               JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
         )";

/// Igual, pero solo de las ventas que da `sale_ids` (una consulta con una sola columna): así recalcular
/// un día no recorre todas las ventas importadas.
fn attributed_of(sale_ids: &str) -> String {
    format!(
        "attributed AS (
             SELECT DISTINCT i.sale_id, x.worker_id
               FROM imported_workday_sales i
               JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
              WHERE i.sale_id IN ({sale_ids})
         )"
    )
}

/// Recalcula las filas por vendedor (ventas del día) y las devoluciones (hechas ese día) de un día local.
async fn recompute_sellers(tx: &mut sqlx::PgConnection, timezone: &str, day: NaiveDate) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM sales_daily_seller WHERE day = $1").bind(day).execute(&mut *tx).await?;
    sqlx::query(&format!(
        "INSERT INTO sales_daily_seller (day, worker_id, tickets, sales_total, tax_total, discount_total, credit_total,
                paid_cash, paid_card, paid_transfer, courtesy_count, courtesy_value)
         WITH sel AS (
             SELECT s.id, s.total, s.tax, s.discount, s.subtotal, s.courtesy_reason
               FROM sales s
              WHERE s.status = 'completed'
                AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $2)
                AND s.created_at < (($1::DATE + 1)::TIMESTAMP AT TIME ZONE $2)
         ), {attributed},
         paid AS (
             SELECT sp.sale_id,
                    SUM(sp.amount)::BIGINT AS total,
                    COALESCE(SUM(sp.amount) FILTER (WHERE sp.method = 'cash'), 0)::BIGINT AS cash,
                    COALESCE(SUM(sp.amount) FILTER (WHERE sp.method = 'card'), 0)::BIGINT AS card,
                    COALESCE(SUM(sp.amount) FILTER (WHERE sp.method = 'transfer'), 0)::BIGINT AS transfer
               FROM sale_payments sp WHERE sp.sale_id IN (SELECT id FROM sel) GROUP BY sp.sale_id
         )
         SELECT $1::DATE, COALESCE(a.worker_id, ''),
                COUNT(*) FILTER (WHERE sel.courtesy_reason IS NULL)::BIGINT,
                COALESCE(SUM(sel.total) FILTER (WHERE sel.courtesy_reason IS NULL), 0)::BIGINT,
                COALESCE(SUM(sel.tax) FILTER (WHERE sel.courtesy_reason IS NULL), 0)::BIGINT,
                COALESCE(SUM(sel.discount) FILTER (WHERE sel.courtesy_reason IS NULL), 0)::BIGINT,
                COALESCE(SUM(GREATEST(sel.total - COALESCE(paid.total, 0), 0)) FILTER (WHERE sel.courtesy_reason IS NULL), 0)::BIGINT,
                COALESCE(SUM(paid.cash) FILTER (WHERE sel.courtesy_reason IS NULL), 0)::BIGINT,
                COALESCE(SUM(paid.card) FILTER (WHERE sel.courtesy_reason IS NULL), 0)::BIGINT,
                COALESCE(SUM(paid.transfer) FILTER (WHERE sel.courtesy_reason IS NULL), 0)::BIGINT,
                COUNT(*) FILTER (WHERE sel.courtesy_reason IS NOT NULL)::BIGINT,
                COALESCE(SUM(sel.subtotal) FILTER (WHERE sel.courtesy_reason IS NOT NULL), 0)::BIGINT
           FROM sel
           LEFT JOIN attributed a ON a.sale_id = sel.id
           LEFT JOIN paid ON paid.sale_id = sel.id
          GROUP BY 2",
        attributed = attributed_of("SELECT id FROM sel")
    ))
    .bind(day)
    .bind(timezone)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM sales_daily_returns WHERE day = $1").bind(day).execute(&mut *tx).await?;
    sqlx::query(&format!(
        "INSERT INTO sales_daily_returns (day, worker_id, variant_id, reason_code, destination, units, value, tax)
         WITH {attributed}
         SELECT $1::DATE, COALESCE(a.worker_id, ''), ri.variant_id, r.reason_code, ri.destination,
                SUM(ri.quantity)::BIGINT, SUM(ri.value)::BIGINT, SUM(ri.tax)::BIGINT
           FROM sale_returns r
           JOIN sales s ON s.id = r.sale_id AND s.status = 'completed'
           JOIN sale_return_items ri ON ri.return_id = r.id
           LEFT JOIN attributed a ON a.sale_id = r.sale_id
          WHERE r.status = 'confirmed'
            AND r.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $2)
            AND r.created_at < (($1::DATE + 1)::TIMESTAMP AT TIME ZONE $2)
          GROUP BY 2, 3, 4, 5",
        attributed = attributed_of(
            "SELECT sale_id FROM sale_returns WHERE created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $2) \
             AND created_at < (($1::DATE + 1)::TIMESTAMP AT TIME ZONE $2)"
        )
    ))
    .bind(day)
    .bind(timezone)
    .execute(&mut *tx)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct SumRow {
    tickets: i64,
    gross_sales: i64,
    discount_total: i64,
    tax_total: i64,
    cancelled_count: i64,
    refunded_count: i64,
    courtesy_count: i64,
    courtesy_value: i64,
    cogs: i64,
    units_sold_milli: i64,
    items_without_cost: i64,
    courtesy_cost: i64,
    cogs_costed_non_courtesy: i64,
    uncosted_tickets: i64,
    profit_base_net_sales: i64,
}

/// Totales del rango leídos del resumen (después de recalcular los días sucios del rango).
pub(super) async fn raw_totals(pool: &PgPool, range: &DateRange, timezone: &str) -> Result<RawTotals, sqlx::Error> {
    refresh(pool, timezone, Some(range)).await?;
    let row: SumRow = sqlx::query_as(
        "SELECT COALESCE(SUM(tickets),0)::BIGINT AS tickets, COALESCE(SUM(gross_sales),0)::BIGINT AS gross_sales,
                COALESCE(SUM(discount_total),0)::BIGINT AS discount_total, COALESCE(SUM(tax_total),0)::BIGINT AS tax_total,
                COALESCE(SUM(cancelled_count),0)::BIGINT AS cancelled_count, COALESCE(SUM(refunded_count),0)::BIGINT AS refunded_count,
                COALESCE(SUM(courtesy_count),0)::BIGINT AS courtesy_count, COALESCE(SUM(courtesy_value),0)::BIGINT AS courtesy_value,
                COALESCE(SUM(cogs),0)::BIGINT AS cogs, COALESCE(SUM(units_sold_milli),0)::BIGINT AS units_sold_milli,
                COALESCE(SUM(items_without_cost),0)::BIGINT AS items_without_cost, COALESCE(SUM(courtesy_cost),0)::BIGINT AS courtesy_cost,
                COALESCE(SUM(cogs_costed_non_courtesy),0)::BIGINT AS cogs_costed_non_courtesy,
                COALESCE(SUM(uncosted_tickets),0)::BIGINT AS uncosted_tickets,
                COALESCE(SUM(profit_base_net_sales),0)::BIGINT AS profit_base_net_sales
           FROM sales_daily_summary WHERE day >= $1 AND day <= $2",
    )
    .bind(range.from)
    .bind(range.to)
    .fetch_one(pool)
    .await?;
    Ok(RawTotals {
        sales: SalesTotals {
            tickets: row.tickets,
            gross_sales: row.gross_sales,
            discount_total: row.discount_total,
            tax_total: row.tax_total,
            cancelled_count: row.cancelled_count,
            refunded_count: row.refunded_count,
            courtesy_count: row.courtesy_count,
            courtesy_value: row.courtesy_value,
        },
        items: ItemTotals {
            cogs: row.cogs,
            // Igual que el cálculo directo: la suma en milésimas dividida entre 1000 (no la suma de divisiones).
            units_sold: row.units_sold_milli / 1000,
            units_sold_milli: row.units_sold_milli,
            items_without_cost: row.items_without_cost,
            courtesy_cost: row.courtesy_cost,
            cogs_costed_non_courtesy: row.cogs_costed_non_courtesy,
            uncosted_tickets: row.uncosted_tickets,
            profit_base_net_sales: row.profit_base_net_sales,
        },
    })
}

#[derive(sqlx::FromRow)]
struct BucketRow {
    bucket: NaiveDate,
    tickets: i64,
    gross_sales: i64,
    gross_profit: i64,
}

/// Serie por día/mes leída del resumen. Un período aparece solo si tuvo al menos un ticket que no es cortesía.
pub(super) async fn series(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    granularity: &str,
) -> Result<Vec<TimeSeriesPoint>, sqlx::Error> {
    refresh(pool, timezone, Some(range)).await?;
    let rows: Vec<BucketRow> = sqlx::query_as(
        "SELECT DATE_TRUNC($3::TEXT, day::TIMESTAMP)::DATE AS bucket,
                SUM(tickets)::BIGINT AS tickets,
                SUM(gross_sales)::BIGINT AS gross_sales,
                SUM(profit_base_net_sales - cogs_costed_non_courtesy)::BIGINT AS gross_profit
           FROM sales_daily_summary
          WHERE day >= $1 AND day <= $2
          GROUP BY 1 HAVING SUM(tickets) > 0
          ORDER BY 1 ASC",
    )
    .bind(range.from)
    .bind(range.to)
    .bind(granularity)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| TimeSeriesPoint {
            bucket: row.bucket,
            partial: false,
            tickets: row.tickets,
            gross_sales: row.gross_sales,
            gross_profit: row.gross_profit,
        })
        .collect())
}

/// «Más vendidos» leído del resumen por variante. Mismo orden, desempate y redondeo que el cálculo directo.
pub(super) async fn product_rows(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    category_id: Option<i32>,
    limit: i64,
    rank_by: RankBy,
) -> Result<Vec<ProductRankingRow>, sqlx::Error> {
    refresh(pool, timezone, Some(range)).await?;
    let order_by = match rank_by {
        RankBy::Units => "units DESC, variant_id ASC",
        RankBy::Revenue => "revenue DESC, variant_id ASC",
        RankBy::Profit => "profit DESC, variant_id ASC",
    };
    let query = format!(
        "WITH product_totals AS (
             SELECT t.variant_id,
                    COALESCE(SUM(t.units_milli), 0)::BIGINT / 1000 AS units,
                    COALESCE(SUM(t.units_milli), 0)::BIGINT AS units_milli,
                    COALESCE(SUM(t.gross_revenue), 0)::BIGINT AS gross_revenue,
                    COALESCE(SUM(t.revenue), 0)::BIGINT AS revenue,
                    COALESCE(SUM(t.profit), 0)::BIGINT AS profit,
                    COALESCE(SUM(t.costed_revenue), 0)::BIGINT AS costed_revenue,
                    COALESCE(SUM(t.uncosted_milli), 0)::BIGINT / 1000 AS uncosted_units
               FROM sales_daily_variant t
              WHERE t.day >= $1 AND t.day <= $2
              GROUP BY t.variant_id
         ), total_sales AS (
             SELECT COALESCE(SUM(gross_sales), 0)::BIGINT AS amount
               FROM sales_daily_summary WHERE day >= $1 AND day <= $2
         )
         SELECT p.id AS product_id, v.id AS variant_id, p.name AS product_name, v.attributes,
                product_totals.units, product_totals.units_milli, product_totals.gross_revenue,
                product_totals.revenue, product_totals.profit, product_totals.costed_revenue,
                product_totals.uncosted_units, total_sales.amount AS total_sales
           FROM product_totals
           JOIN product_variants v ON v.id = product_totals.variant_id
           JOIN products p ON p.id = v.product_id
           CROSS JOIN total_sales
          WHERE ($3::INT IS NULL OR p.category_id = $3)
          ORDER BY {order_by}
          LIMIT $4"
    );
    sqlx::query_as::<_, ProductRankingRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(category_id)
        .bind(limit)
        .fetch_all(pool)
        .await
}

/// «Ventas por categoría» leído del resumen por variante.
pub(super) async fn category_rows(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
) -> Result<Vec<CategoryRankingRow>, sqlx::Error> {
    refresh(pool, timezone, Some(range)).await?;
    sqlx::query_as::<_, CategoryRankingRow>(
        "WITH category_totals AS (
             SELECT c.id AS category_id, c.name AS category_name,
                    COALESCE(SUM(t.units_milli), 0)::BIGINT / 1000 AS units,
                    COALESCE(SUM(t.gross_revenue), 0)::BIGINT AS gross_revenue,
                    COALESCE(SUM(t.revenue), 0)::BIGINT AS revenue,
                    COALESCE(SUM(t.profit), 0)::BIGINT AS profit,
                    COALESCE(SUM(t.costed_revenue), 0)::BIGINT AS costed_revenue,
                    COALESCE(SUM(t.uncosted_milli), 0)::BIGINT / 1000 AS uncosted_units
               FROM sales_daily_variant t
               JOIN product_variants v ON v.id = t.variant_id
               JOIN products p ON p.id = v.product_id
               JOIN categories c ON c.id = p.category_id
              WHERE t.day >= $1 AND t.day <= $2
              GROUP BY c.id, c.name
         ), total_sales AS (
             SELECT COALESCE(SUM(gross_sales), 0)::BIGINT AS amount
               FROM sales_daily_summary WHERE day >= $1 AND day <= $2
         )
         SELECT category_totals.*, total_sales.amount AS total_sales
           FROM category_totals CROSS JOIN total_sales
          ORDER BY revenue DESC, category_id ASC",
    )
    .bind(range.from)
    .bind(range.to)
    .fetch_all(pool)
    .await
}

/// Calienta el resumen al arrancar, en segundo plano: no bloquea el arranque ni la pantalla y, si algo
/// falla, solo queda en el log (las lecturas recalculan por su cuenta lo que haga falta).
pub fn spawn_warm_up(pool: PgPool) {
    tauri::async_runtime::spawn(async move {
        let timezone: Result<String, sqlx::Error> =
            sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(&pool).await;
        match timezone {
            Ok(timezone) => match refresh(&pool, &timezone, None).await {
                Ok(days) => tracing::info!(days, "Resumen diario de ventas calentado"),
                Err(error) => tracing::warn!(%error, "No se pudo calentar el resumen diario de ventas"),
            },
            Err(error) => tracing::warn!(%error, "Resumen diario: no se pudo leer la zona horaria"),
        }
    });
}
