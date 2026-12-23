//! Cuadre de caja de la jornada (ADM-01). El celular manda `cash` (apertura, esperado,
//! contado, nota); aquí se guarda por celular y turno y se consulta por rango de días.
//! Dinero siempre en enteros. Idempotente: la clave (device_id, shift_id) es única.

use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use sqlx::{PgPool, Postgres, Transaction};

use super::schema::WorkdayCash;
use super::WorkdayImportError;

/// Tope de filas por consulta: 400 días × decenas de vendedores cabe de sobra.
const MAX_ROWS: i64 = 20_000;
/// Rango máximo de una consulta (mismo criterio que el tablero de jornadas).
const MAX_RANGE_DAYS: i64 = 400;
const MAX_NOTE_CHARS: usize = 500;

/// De dónde viene la caja que se guarda.
pub(super) struct CashSource<'a> {
    pub device_id: &'a str,
    pub export_id: &'a str,
    pub shift_id: &'a str,
    pub worker_id: &'a str,
    pub opened_at: &'a str,
    pub exported_at: &'a str,
}

/// Día del turno: los 10 primeros caracteres de `opened_at` (criterio del tablero y la nómina).
fn workday_of(opened_at: &str) -> Result<NaiveDate, String> {
    opened_at
        .get(..10)
        .and_then(|day| NaiveDate::parse_from_str(day, "%Y-%m-%d").ok())
        .ok_or_else(|| "shift.opened_at no empieza con un día válido (AAAA-MM-DD)".to_string())
}

/// Guarda la caja de un turno. Si ese turno ya tenía caja (otro lote, otro reenvío), manda la
/// exportación más reciente por `exported_at`; una más vieja nunca pisa a una más nueva.
pub(super) async fn store(
    tx: &mut Transaction<'_, Postgres>,
    source: &CashSource<'_>,
    cash: &WorkdayCash,
) -> Result<(), WorkdayImportError> {
    let workday = workday_of(source.opened_at)?;
    let exported_at: Option<DateTime<Utc>> = DateTime::parse_from_rfc3339(source.exported_at.trim())
        .ok()
        .map(|moment| moment.with_timezone(&Utc));
    let notes: Option<String> = cash
        .notes
        .as_deref()
        .map(str::trim)
        .filter(|note| !note.is_empty())
        .map(|note| note.chars().take(MAX_NOTE_CHARS).collect());
    sqlx::query(
        "INSERT INTO workday_cash
             (device_id, shift_id, export_id, exported_at, worker_id, workday,
              opening_amount, closing_expected, closing_counted, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (device_id, shift_id) DO UPDATE
            SET export_id = EXCLUDED.export_id,
                exported_at = EXCLUDED.exported_at,
                worker_id = EXCLUDED.worker_id,
                workday = EXCLUDED.workday,
                opening_amount = EXCLUDED.opening_amount,
                closing_expected = EXCLUDED.closing_expected,
                closing_counted = EXCLUDED.closing_counted,
                notes = EXCLUDED.notes,
                updated_at = NOW()
          WHERE EXCLUDED.exported_at IS NOT NULL
            AND EXCLUDED.exported_at >= COALESCE(workday_cash.exported_at, '-infinity'::timestamptz)",
    )
    .bind(source.device_id)
    .bind(source.shift_id)
    .bind(source.export_id)
    .bind(exported_at)
    .bind(source.worker_id)
    .bind(workday)
    .bind(cash.opening_amount)
    .bind(cash.closing_expected)
    .bind(cash.closing_counted)
    .bind(notes)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Una jornada con su cuadre. `difference` = contado − esperado (negativo = faltante).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
pub struct WorkdayCashRow {
    pub device_id: String,
    pub shift_id: String,
    pub worker_id: String,
    pub worker_name: String,
    pub workday: NaiveDate,
    pub opening_amount: i64,
    pub closing_expected: i64,
    pub closing_counted: i64,
    pub difference: i64,
    pub notes: Option<String>,
}

/// Cuadres de caja de los días `from..=to`, por día y vendedor.
pub async fn list_workday_cash(
    pool: &PgPool,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<Vec<WorkdayCashRow>, WorkdayImportError> {
    if to < from {
        return Err("La fecha final no puede ser anterior a la inicial"
            .to_string()
            .into());
    }
    if (to - from).num_days() > MAX_RANGE_DAYS {
        return Err(format!("El rango admite hasta {MAX_RANGE_DAYS} días").into());
    }
    Ok(sqlx::query_as(
        "SELECT c.device_id, c.shift_id, c.worker_id,
                COALESCE(NULLIF(btrim(w.name), ''), c.worker_id) AS worker_name,
                c.workday, c.opening_amount, c.closing_expected, c.closing_counted,
                c.difference, c.notes
           FROM workday_cash c
           LEFT JOIN field_workers w ON w.id = c.worker_id
          WHERE c.workday BETWEEN $1 AND $2
          ORDER BY c.workday, worker_name, c.shift_id
          LIMIT $3",
    )
    .bind(from)
    .bind(to)
    .bind(MAX_ROWS)
    .fetch_all(pool)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_dia_del_turno_son_los_diez_primeros_caracteres() {
        assert_eq!(
            workday_of("2026-12-17T09:00:00-05:00").unwrap(),
            NaiveDate::from_ymd_opt(2026, 12, 17).unwrap()
        );
        assert!(workday_of("ayer").is_err());
        assert!(workday_of("2026-13-45T00:00:00Z").is_err());
        assert!(workday_of("").is_err());
    }
}
