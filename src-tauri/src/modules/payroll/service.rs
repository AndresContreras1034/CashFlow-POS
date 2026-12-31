use std::collections::HashMap;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool};

use super::calc::{self, CycleConfig, CycleMode, LineInput, PeriodKind, ProrationConfig, ProrationMethod};
use super::edit_adjustments::{self, EditAdjustmentItem};
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;

const MAX_WARNINGS: usize = 20;
const MAX_WARNING_CHARS: usize = 300;
const MAX_NOTE_CHARS: usize = 500;

// ------------------------------------------------------------
// Punto de extensión: devoluciones
// ------------------------------------------------------------

/// Total (en centésimas, ≥ 0) de las devoluciones de las ventas de `worker_id`
/// registradas entre `from` y `to` (hora del negocio, ambos incluidos).
///
/// Cuenta el MOMENTO EN QUE SE REGISTRÓ la devolución (`created_at`, en la zona
/// horaria del negocio), no la fecha que eligió quien la registró (`return_date`):
/// así una devolución cargada después de cerrar un período, aunque lleve una
/// fecha de ese período (ya inmutable), se descuenta en el período en curso y no
/// se pierde ni se puede mover a propósito a otra persona u otro mes.
///
/// Se suman las devoluciones CONFIRMADAS (`sale_returns.status = 'confirmed'`)
/// de ventas HECHAS por la persona:
/// devolución → venta → `imported_workday_sales` → `workday_sales_imports.worker_id`.
/// Solo cuentan ventas aún completadas (las anuladas ya salen del total de
/// ventas; restarlas dos veces sería un error). El `deliverer_id` de la
/// devolución (quien lleva el pedido) NO identifica a la vendedora: es otra
/// entidad (`delivery_drivers`). Incluye devoluciones de ventas de períodos
/// anteriores hechas dentro de este (se descuentan cuando ocurren).
/// El cálculo resta el total de la base de la comisión (`calc::compute_line`)
/// y lo guarda en la liquidación (`returns_total`).
pub async fn devoluciones_del_periodo(
    conn: &mut PgConnection,
    worker_id: &str,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<i64, AppError> {
    let total: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(r.total_value), 0)::BIGINT
         FROM sale_returns r
         JOIN sales s ON s.id = r.sale_id
         CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
         WHERE r.status = 'confirmed'
           AND s.status = 'completed'
           AND (r.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN $2 AND $3
           AND EXISTS (
               SELECT 1 FROM imported_workday_sales i
               JOIN workday_sales_imports x
                 ON x.device_id = i.device_id AND x.export_id = i.source_export_id
               WHERE i.sale_id = r.sale_id AND x.worker_id = $1)
           -- Si la venta llegó después de cerrar su período nunca pagó comisión: no se descuenta.
           AND NOT EXISTS (
               SELECT 1 FROM imported_workday_sales i
               JOIN payroll_settlements p ON p.worker_id = $1
                AND (s.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN p.period_start AND p.period_end
               WHERE i.sale_id = r.sale_id AND i.imported_at > p.closed_at)",
    )
    .bind(worker_id)
    .bind(from)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?;
    Ok(total)
}

// ------------------------------------------------------------
// Configuración
// ------------------------------------------------------------

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct PayrollSettings {
    pub period_kind: String,
    pub default_commission_bps: i32,
    /// `commercial` (días fijos) o `calendar` (días reales del período).
    pub proration_method: String,
    pub days_weekly: i32,
    pub days_biweekly: i32,
    pub days_monthly: i32,
    /// `calendar` (por defecto), `every_n_days` o `pay_day` (ver migración 088).
    pub cycle_mode: String,
    pub cycle_days: Option<i32>,
    pub cycle_anchor: Option<NaiveDate>,
    pub cycle_pay_day: Option<i32>,
}

impl PayrollSettings {
    /// Ciclo de corte configurado. `kind` = `period_kind` de las reglas.
    pub fn cycle_config(&self) -> Result<CycleConfig, AppError> {
        Ok(CycleConfig {
            mode: CycleMode::parse(&self.cycle_mode)?,
            kind: PeriodKind::parse(&self.period_kind)?,
            days: self.cycle_days.unwrap_or(15),
            anchor: self.cycle_anchor,
            pay_day: self.cycle_pay_day.unwrap_or(15),
        })
    }

    pub fn proration_config(&self) -> Result<ProrationConfig, AppError> {
        Ok(ProrationConfig {
            method: ProrationMethod::parse(&self.proration_method)?,
            weekly: self.days_weekly,
            biweekly: self.days_biweekly,
            monthly: self.days_monthly,
        })
    }
}

#[derive(Debug, Deserialize)]
pub struct SavePayrollSettingsDto {
    pub period_kind: String,
    pub default_commission_bps: i32,
    pub proration_method: String,
    pub days_weekly: i32,
    pub days_biweekly: i32,
    pub days_monthly: i32,
}

pub async fn get_settings(pool: &PgPool) -> Result<PayrollSettings, AppError> {
    Ok(sqlx::query_as(
        "SELECT period_kind, default_commission_bps, proration_method,
                days_weekly, days_biweekly, days_monthly,
                cycle_mode, cycle_days, cycle_anchor, cycle_pay_day
         FROM payroll_settings WHERE id = 1",
    )
    .fetch_one(pool)
    .await?)
}

/// Resultado de probar el prorrateo con un sueldo de ejemplo (vista previa en pantalla).
#[derive(Debug, Serialize)]
pub struct ProrationPreview {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub proration_num: i32,
    pub proration_den: i32,
    pub amount: i64,
    pub currency_decimals: i16,
}

/// «Sueldo `salary` (de `salary_period`) pagado por `pay_kind` en el período que
/// contiene `on`» con la configuración dada (sin guardarla).
pub async fn preview_proration(
    pool: &PgPool,
    salary: i64,
    salary_period: PeriodKind,
    pay_kind: PeriodKind,
    config: ProrationConfig,
    on: NaiveDate,
) -> Result<ProrationPreview, AppError> {
    calc::validate_amount(salary, "El sueldo de ejemplo")?;
    config.validate()?;
    let (start, end) = calc::period_bounds(pay_kind, on);
    let (num, den) = calc::proration(salary_period, pay_kind, &config, start, end);
    let decimals: i16 = sqlx::query_scalar("SELECT currency_decimals FROM app_settings WHERE id = 1")
        .fetch_one(pool)
        .await?;
    Ok(ProrationPreview {
        period_start: start,
        period_end: end,
        proration_num: num,
        proration_den: den,
        amount: calc::prorated_salary(salary, num, den, decimals.clamp(0, 2) as u8),
        currency_decimals: decimals,
    })
}

fn payroll_event(
    action: &str,
    entity_type: &str,
    entity_id: String,
    summary: String,
    metadata: Value,
) -> NewAuditEvent {
    NewAuditEvent {
        correlation_id: None,
        category: AuditCategory::Business,
        module: AuditModule::Sales,
        action: action.to_string(),
        outcome: AuditOutcome::Success,
        actor: session::current_actor(),
        entity_type: Some(entity_type.to_string()),
        entity_id: Some(entity_id),
        summary,
        changes: None,
        metadata: Some(metadata),
        error_message: None,
    }
}

pub async fn save_settings(
    pool: &PgPool,
    dto: SavePayrollSettingsDto,
) -> Result<PayrollSettings, AppError> {
    let kind = PeriodKind::parse(&dto.period_kind)?;
    calc::validate_bps(dto.default_commission_bps)?;
    let proration = ProrationConfig {
        method: ProrationMethod::parse(&dto.proration_method)?,
        weekly: dto.days_weekly,
        biweekly: dto.days_biweekly,
        monthly: dto.days_monthly,
    };
    proration.validate()?;
    let before = get_settings(pool).await?;
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE payroll_settings SET period_kind = $1, default_commission_bps = $2,
                proration_method = $3, days_weekly = $4, days_biweekly = $5, days_monthly = $6,
                commission_basis = 'total', updated_at = NOW() WHERE id = 1",
    )
    .bind(kind.as_str())
    .bind(dto.default_commission_bps)
    .bind(proration.method.as_str())
    .bind(proration.weekly)
    .bind(proration.biweekly)
    .bind(proration.monthly)
    .execute(&mut *tx)
    .await?;
    audit_repository::insert_event(
        &mut tx,
        payroll_event(
            "payroll.settings",
            "payroll_settings",
            "1".into(),
            "Reglas del pago al personal actualizadas".into(),
            json!({
                "before": before,
                "after": { "period_kind": kind.as_str(),
                           "default_commission_bps": dto.default_commission_bps,
                           "proration": proration },
            }),
        ),
    )
    .await?;
    tx.commit().await?;
    get_settings(pool).await
}

/// Ciclo de corte que se guarda (NOM-6). `days`/`anchor` solo para `every_n_days`, `pay_day` solo
/// para `pay_day`; lo que no corresponde al modo se ignora y se guarda vacío.
#[derive(Debug, Deserialize)]
pub struct SavePayrollCycleDto {
    pub mode: String,
    pub days: Option<i32>,
    pub anchor: Option<NaiveDate>,
    pub pay_day: Option<i32>,
}

/// Guarda el ciclo de corte. Nunca toca liquidaciones ya cerradas. Si el nuevo ciclo se cruza con
/// liquidaciones existentes, el aviso sale en la vista previa y el cierre se rechaza.
pub async fn save_cycle(pool: &PgPool, dto: SavePayrollCycleDto) -> Result<PayrollSettings, AppError> {
    let mode = CycleMode::parse(&dto.mode)?;
    let before = get_settings(pool).await?;
    let config = CycleConfig {
        mode,
        kind: PeriodKind::parse(&before.period_kind)?,
        days: dto.days.unwrap_or(0),
        anchor: dto.anchor,
        pay_day: dto.pay_day.unwrap_or(0),
    };
    config.validate()?;
    let (days, anchor, pay_day) = match mode {
        CycleMode::Calendar => (None, None, None),
        CycleMode::EveryNDays => (Some(config.days), config.anchor, None),
        CycleMode::PayDay => (None, None, Some(config.pay_day)),
    };
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE payroll_settings SET cycle_mode = $1, cycle_days = $2, cycle_anchor = $3,
                cycle_pay_day = $4, updated_at = NOW() WHERE id = 1",
    )
    .bind(mode.as_str())
    .bind(days)
    .bind(anchor)
    .bind(pay_day)
    .execute(&mut *tx)
    .await?;
    audit_repository::insert_event(
        &mut tx,
        payroll_event(
            "payroll.cycle",
            "payroll_settings",
            "1".into(),
            "Ciclo de corte del pago al personal actualizado".into(),
            json!({
                "before": { "cycle_mode": before.cycle_mode, "cycle_days": before.cycle_days,
                            "cycle_anchor": before.cycle_anchor, "cycle_pay_day": before.cycle_pay_day },
                "after": { "cycle_mode": mode.as_str(), "cycle_days": days,
                           "cycle_anchor": anchor, "cycle_pay_day": pay_day },
            }),
        ),
    )
    .await?;
    tx.commit().await?;
    get_settings(pool).await
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PayrollProfile {
    pub worker_id: String,
    pub name: String,
    pub role: String,
    pub is_active: bool,
    pub base_salary: i64,
    pub salary_period: String,
    pub receives_commission: bool,
    /// `None`: usa la comisión general.
    pub commission_bps: Option<i32>,
    /// Reserva para anticipos en puntos básicos del total a pagar (0 = sin reserva).
    pub advance_reserve_bps: i32,
}

#[derive(Debug, Deserialize)]
pub struct SavePayrollProfileDto {
    pub worker_id: String,
    pub base_salary: i64,
    pub salary_period: String,
    pub receives_commission: bool,
    pub commission_bps: Option<i32>,
}

const PROFILE_SELECT: &str = "SELECT w.id AS worker_id, w.name, w.role, w.is_active,
            COALESCE(p.base_salary, 0) AS base_salary,
            COALESCE(p.salary_period, 'monthly') AS salary_period,
            COALESCE(p.receives_commission, FALSE) AS receives_commission,
            p.commission_bps,
            COALESCE(p.advance_reserve_bps, 0) AS advance_reserve_bps
     FROM field_workers w LEFT JOIN payroll_profiles p ON p.worker_id = w.id";

pub async fn list_profiles(pool: &PgPool) -> Result<Vec<PayrollProfile>, AppError> {
    Ok(sqlx::query_as(&format!(
        "{PROFILE_SELECT} ORDER BY NOT w.is_active, w.name, w.id"
    ))
    .fetch_all(pool)
    .await?)
}

pub async fn save_profile(
    pool: &PgPool,
    dto: SavePayrollProfileDto,
) -> Result<PayrollProfile, AppError> {
    calc::validate_amount(dto.base_salary, "El sueldo base")?;
    let period = PeriodKind::parse(&dto.salary_period)?;
    if let Some(bps) = dto.commission_bps {
        calc::validate_bps(bps)?;
    }
    let mut tx = pool.begin().await?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT id FROM field_workers WHERE id = $1 FOR SHARE")
            .bind(&dto.worker_id)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(AppError::not_found("La persona no existe en el equipo"));
    }
    sqlx::query(
        "INSERT INTO payroll_profiles
             (worker_id, base_salary, salary_period, receives_commission, commission_bps)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (worker_id) DO UPDATE SET
             base_salary = EXCLUDED.base_salary, salary_period = EXCLUDED.salary_period,
             receives_commission = EXCLUDED.receives_commission,
             commission_bps = EXCLUDED.commission_bps, updated_at = NOW()",
    )
    .bind(&dto.worker_id)
    .bind(dto.base_salary)
    .bind(period.as_str())
    .bind(dto.receives_commission)
    .bind(dto.commission_bps)
    .execute(&mut *tx)
    .await?;
    audit_repository::insert_event(
        &mut tx,
        payroll_event(
            "payroll.profile",
            "payroll_profile",
            dto.worker_id.clone(),
            format!("Condiciones de pago de {} actualizadas", dto.worker_id),
            json!({
                "base_salary": dto.base_salary,
                "salary_period": period.as_str(),
                "receives_commission": dto.receives_commission,
                "commission_bps": dto.commission_bps,
            }),
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(sqlx::query_as(&format!("{PROFILE_SELECT} WHERE w.id = $1"))
        .bind(&dto.worker_id)
        .fetch_one(pool)
        .await?)
}

/// Reserva para anticipos de una persona (0..=10000 puntos básicos del total a pagar). No cambia
/// liquidaciones ya cerradas (guardan su propia foto). Si la persona no tenía perfil, se crea uno
/// vacío (sin sueldo ni comisión: sigue sin poder liquidarse hasta configurarlo).
pub async fn save_advance_reserve(
    pool: &PgPool,
    worker_id: &str,
    bps: i32,
) -> Result<PayrollProfile, AppError> {
    if !(0..=10_000).contains(&bps) {
        return Err(AppError::validation(
            "La reserva para anticipos debe estar entre 0 y 100 %",
        ));
    }
    let mut tx = pool.begin().await?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT id FROM field_workers WHERE id = $1 FOR SHARE")
            .bind(worker_id)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(AppError::not_found("La persona no existe en el equipo"));
    }
    sqlx::query(
        "INSERT INTO payroll_profiles (worker_id, advance_reserve_bps) VALUES ($1, $2)
         ON CONFLICT (worker_id) DO UPDATE SET advance_reserve_bps = EXCLUDED.advance_reserve_bps,
                                               updated_at = NOW()",
    )
    .bind(worker_id)
    .bind(bps)
    .execute(&mut *tx)
    .await?;
    audit_repository::insert_event(
        &mut tx,
        payroll_event(
            "payroll.advance_reserve",
            "payroll_profile",
            worker_id.to_string(),
            format!("Reserva para anticipos de {worker_id} actualizada"),
            json!({ "advance_reserve_bps": bps }),
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(sqlx::query_as(&format!("{PROFILE_SELECT} WHERE w.id = $1"))
        .bind(worker_id)
        .fetch_one(pool)
        .await?)
}

// ------------------------------------------------------------
// Liquidaciones guardadas
// ------------------------------------------------------------

#[derive(Debug, Serialize, Clone, sqlx::FromRow)]
pub struct Settlement {
    pub id: i64,
    pub worker_id: String,
    pub worker_name: String,
    pub period_kind: String,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub currency_decimals: i16,
    pub base_salary: i64,
    pub salary_period: String,
    pub proration_num: i32,
    pub proration_den: i32,
    pub base_amount: i64,
    pub sales_count: i64,
    pub sales_total: i64,
    pub returns_total: i64,
    pub commission_base: i64,
    pub receives_commission: bool,
    /// Dato histórico (siempre `total` desde la migración 065: no hay IVA).
    #[serde(skip)]
    pub commission_basis: String,
    pub commission_bps: i32,
    pub commission_amount: i64,
    pub total_pay: i64,
    pub formula: String,
    pub warnings: Value,
    /// `commercial` o `calendar`, y la configuración completa usada al cerrar.
    pub proration_method: String,
    pub proration_config: Value,
    pub closed_by: Option<String>,
    pub closed_at: String,
    pub paid_on: Option<NaiveDate>,
    pub paid_note: Option<String>,
    /// Ajustes por ediciones de ventas de períodos ya liquidados que entraron a la base (con signo;
    /// ya incluidos en `commission_base`). Foto: no cambia después de cerrar.
    pub edit_adjustments_total: i64,
    /// Detalle: `[{sale_id, invoice, edit_id, revision, delta, applied_on, …}]`.
    pub edit_adjustments: Value,
    /// Ciclo con el que se cerró (`calendar`, `every_n_days`, `pay_day`). Foto.
    pub cycle_mode: String,
    /// Parte de la comisión que corresponde a fiado pendiente al cerrar. Informativa: el negocio
    /// absorbe el fiado impago, no se descuenta. Foto.
    pub commission_on_credit: i64,
    /// Reserva para anticipos al cerrar (porcentaje en puntos básicos y monto). Foto.
    pub advance_reserve_bps: i32,
    pub advance_reserve: i64,
}

const SETTLEMENT_COLUMNS: &str = "id, worker_id, worker_name, period_kind, period_start, period_end,
            currency_decimals, base_salary, salary_period, proration_num, proration_den,
            base_amount, sales_count, sales_total, returns_total, commission_base,
            receives_commission, commission_basis, commission_bps, commission_amount,
            total_pay, formula, warnings, proration_method, proration_config, closed_by,
            to_char(closed_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI') AS closed_at,
            paid_on, paid_note, edit_adjustments_total, edit_adjustments,
            cycle_mode, commission_on_credit, advance_reserve_bps, advance_reserve";

fn settlement_select() -> String {
    format!("SELECT {SETTLEMENT_COLUMNS} FROM payroll_settlements")
}

// ------------------------------------------------------------
// Cálculo de un período
// ------------------------------------------------------------

/// Cifras de una persona en el período. Si ya hay liquidación cerrada, las
/// cifras son las guardadas (no cambian aunque se cambie el %).
#[derive(Debug, Serialize)]
pub struct PayrollLine {
    pub worker_id: String,
    pub name: String,
    pub role: String,
    pub is_active: bool,
    /// Tiene sueldo o comisión configurados: solo así se puede liquidar.
    pub configured: bool,
    pub base_salary: i64,
    pub salary_period: String,
    pub proration_num: i32,
    pub proration_den: i32,
    pub proration_method: String,
    pub base_amount: i64,
    pub sales_count: i64,
    pub sales_total: i64,
    pub returns_total: i64,
    pub commission_base: i64,
    pub receives_commission: bool,
    pub commission_bps: i32,
    /// `true` si es el porcentaje propio de la persona; `false`, el general.
    pub own_commission: bool,
    pub commission_amount: i64,
    pub total_pay: i64,
    /// Jornadas del período con ventas por resolver (cifra de ventas incompleta).
    pub pending_workdays: i64,
    /// Suma (con signo) de los ajustes por ediciones de ventas de períodos ya liquidados que entran
    /// en la base de esta liquidación (P4b). Con liquidación cerrada, la cifra guardada.
    pub edit_adjustments_total: i64,
    /// Cada ajuste con su venta y edición de referencia (los que no cuentan, p. ej. venta anulada,
    /// llevan `counted = false`).
    pub edit_adjustments: Vec<EditAdjustmentItem>,
    /// Informativo, no cambia el cálculo: fiado que sigue pendiente de las ventas del período
    /// (la comisión se paga sobre lo vendido, incluye lo fiado). Cifra de hoy, no de la foto.
    pub credit_pending: i64,
    /// Parte de `commission_amount` que corresponde al fiado pendiente (misma base y porcentaje).
    /// El negocio absorbe el fiado impago: NO se descuenta. Con liquidación cerrada, la foto.
    pub commission_on_credit: i64,
    /// Reserva para anticipos (perfil) y su monto sobre `total_pay`; lo que se paga ahora.
    pub advance_reserve_bps: i32,
    pub advance_reserve: i64,
    pub net_to_pay_now: i64,
    pub formula: String,
    pub settlement: Option<Settlement>,
}

#[derive(Debug, Serialize)]
pub struct PayrollPreview {
    pub period_kind: String,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    /// Hoy en Bogotá.
    pub today: NaiveDate,
    /// El período no ha terminado: las cifras todavía crecen y no se puede cerrar.
    pub in_progress: bool,
    pub currency_decimals: i16,
    pub default_commission_bps: i32,
    /// Modo de ciclo con el que se calculó el período (`calendar` si no hay ciclo configurado).
    pub cycle_mode: String,
    /// Liquidaciones ya cerradas que se cruzan con este período sin coincidir con él (no se
    /// reabren ni se solapan: el cierre se rechaza). Una línea de texto por cada una.
    pub overlap_warnings: Vec<String>,
    pub proration: ProrationConfig,
    /// Ventas completadas del período que NO se pueden atribuir a ninguna persona
    /// del equipo (ventas hechas en esta computadora, de entregas o de rutas, o de
    /// una persona que ya no está en el equipo): no entran en ninguna comisión.
    pub unattributed_count: i64,
    pub unattributed_total: i64,
    pub lines: Vec<PayrollLine>,
}

#[derive(sqlx::FromRow)]
struct SalesRow {
    worker_id: String,
    sales_count: i64,
    sales_total: i64,
}

#[derive(sqlx::FromRow)]
struct PendingRow {
    worker_id: String,
    pending: i64,
}

/// TODAS las ventas completadas (`status = 'completed'`: sin anuladas ni
/// reembolsadas) atribuibles a cada persona, por día del negocio. La única
/// atribución que guarda el sistema es la de las jornadas importadas del
/// celular: `imported_workday_sales` → `workday_sales_imports.worker_id`. Cuenta
/// cada venta una vez, sin importar cuántas jornadas o dispositivos la trajeron.
async fn sales_by_worker(
    conn: &mut PgConnection,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<HashMap<String, (i64, i64)>, AppError> {
    let rows: Vec<SalesRow> = sqlx::query_as(
        "SELECT a.worker_id,
                COUNT(*)::BIGINT AS sales_count,
                COALESCE(SUM(s.total), 0)::BIGINT AS sales_total
         FROM (SELECT DISTINCT i.sale_id, x.worker_id
               FROM imported_workday_sales i
               JOIN workday_sales_imports x
                 ON x.device_id = i.device_id AND x.export_id = i.source_export_id) a
         JOIN sales s ON s.id = a.sale_id
         CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
         WHERE s.status = 'completed'
           AND (s.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN $1 AND $2
         GROUP BY a.worker_id",
    )
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| (r.worker_id, (r.sales_count, r.sales_total)))
        .collect())
}

/// Fiado todavía por cobrar de las ventas completadas de cada persona en el período
/// (total del fiado activo − abonos vigentes). Solo informativo: no entra en ningún cálculo.
async fn credit_pending_by_worker(
    conn: &mut PgConnection,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<HashMap<String, i64>, AppError> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT a.worker_id,
                COALESCE(SUM(GREATEST(f.total - f.returned - COALESCE(p.paid, 0), 0)), 0)::BIGINT
         FROM (SELECT DISTINCT i.sale_id, i.device_id, i.source_sale_id, x.worker_id
               FROM imported_workday_sales i
               JOIN workday_sales_imports x
                 ON x.device_id = i.device_id AND x.export_id = i.source_export_id) a
         JOIN sales s ON s.id = a.sale_id
         JOIN fiados f ON f.device_id = a.device_id AND f.source_sale_id = a.source_sale_id
                      AND f.status = 'active'
         LEFT JOIN LATERAL (SELECT SUM(fp.amount) AS paid FROM fiado_payments fp
                             WHERE fp.fiado_id = f.id AND fp.status = 'active') p ON TRUE
         CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
         WHERE s.status = 'completed'
           AND (s.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN $1 AND $2
         GROUP BY a.worker_id",
    )
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.into_iter().collect())
}

/// Ventas completadas del período que no se atribuyen a nadie del equipo.
async fn unattributed_sales(
    conn: &mut PgConnection,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<(i64, i64), AppError> {
    Ok(sqlx::query_as(
        "SELECT COUNT(*)::BIGINT, COALESCE(SUM(s.total), 0)::BIGINT
         FROM sales s
         CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
         WHERE s.status = 'completed'
           AND (s.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN $1 AND $2
           AND NOT EXISTS (
               SELECT 1 FROM imported_workday_sales i
               JOIN workday_sales_imports x
                 ON x.device_id = i.device_id AND x.export_id = i.source_export_id
               JOIN field_workers w ON w.id = x.worker_id
               WHERE i.sale_id = s.id)",
    )
    .bind(from)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?)
}

/// Jornadas del período (por día en que abrió el turno) con ventas rechazadas
/// por reintentar: lo que falta resolver. Misma regla que el panel de jornadas.
async fn pending_by_worker(
    conn: &mut PgConnection,
    from: NaiveDate,
    to: NaiveDate,
) -> Result<HashMap<String, i64>, AppError> {
    let rows: Vec<PendingRow> = sqlx::query_as(
        "SELECT worker_id, COUNT(*)::BIGINT AS pending FROM (
             SELECT DISTINCT ON (device_id, shift_id) worker_id, result
             FROM workday_sales_imports
             WHERE payload IS NOT NULL
               AND left(payload -> 'shift' ->> 'opened_at', 10) BETWEEN $1 AND $2
             ORDER BY device_id, shift_id, id DESC
         ) latest
         WHERE jsonb_path_exists(result, '$.rejected[*] ? (@.retryable != false)')
         GROUP BY worker_id",
    )
    .bind(from.to_string())
    .bind(to.to_string())
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.into_iter().map(|r| (r.worker_id, r.pending)).collect())
}

struct Env {
    decimals: u8,
    today: NaiveDate,
}

async fn env(conn: &mut PgConnection) -> Result<Env, AppError> {
    let (decimals, today): (i16, NaiveDate) = sqlx::query_as(
        "SELECT currency_decimals, (NOW() AT TIME ZONE timezone)::DATE
         FROM app_settings WHERE id = 1",
    )
    .fetch_one(&mut *conn)
    .await?;
    Ok(Env {
        decimals: decimals.clamp(0, 2) as u8,
        today,
    })
}

async fn build_lines(
    conn: &mut PgConnection,
    kind: PeriodKind,
    start: NaiveDate,
    end: NaiveDate,
    settings: &PayrollSettings,
    decimals: u8,
    only: Option<&[String]>,
) -> Result<Vec<PayrollLine>, AppError> {
    let profiles: Vec<PayrollProfile> = sqlx::query_as(&format!(
        "{PROFILE_SELECT} ORDER BY NOT w.is_active, w.name, w.id"
    ))
    .fetch_all(&mut *conn)
    .await?;
    let proration = settings.proration_config()?;
    let sales = sales_by_worker(conn, start, end).await?;
    let pending = pending_by_worker(conn, start, end).await?;
    let credit_pending = credit_pending_by_worker(conn, start, end).await?;
    let closed: Vec<Settlement> = sqlx::query_as(&format!(
        "{} WHERE period_start = $1 AND period_end = $2",
        settlement_select()
    ))
    .bind(start)
    .bind(end)
    .fetch_all(&mut *conn)
    .await?;
    let mut closed: HashMap<String, Settlement> = closed
        .into_iter()
        .map(|r| (r.worker_id.clone(), r))
        .collect();

    let mut out = Vec::new();
    for p in profiles {
        if let Some(only) = only {
            if !only.contains(&p.worker_id) {
                continue;
            }
        }
        let (sales_count, sales_total) = sales.get(&p.worker_id).copied().unwrap_or((0, 0));
        let pending_workdays = pending.get(&p.worker_id).copied().unwrap_or(0);
        let snapshot = closed.remove(&p.worker_id);
        // Personas dadas de baja sin nada en el período no estorban en la lista.
        if !p.is_active && snapshot.is_none() && sales_count == 0 && pending_workdays == 0 {
            continue;
        }
        let returns_total = devoluciones_del_periodo(conn, &p.worker_id, start, end).await?;
        // Ajustes de períodos ya liquidados: ventas editadas (P4b) y devoluciones anuladas (H2). Con liquidación cerrada
        // manda lo guardado en ella; si no, lo pendiente registrado hasta el fin del período. Sin
        // comisión no se consumen: siguen pendientes.
        let (adjustment_items, adjustments_total) = match &snapshot {
            Some(s) => (
                edit_adjustments::of_settlement(conn, s.id).await?,
                s.edit_adjustments_total,
            ),
            None => {
                let items = edit_adjustments::pending_for_worker(conn, &p.worker_id, end).await?;
                let total = if p.receives_commission {
                    edit_adjustments::counted_total(&items)
                } else {
                    0
                };
                (items, total)
            }
        };
        let credit_pending_amount = credit_pending.get(&p.worker_id).copied().unwrap_or(0);
        let bps = p.commission_bps.unwrap_or(settings.default_commission_bps);
        let custom_length = match settings.cycle_config()?.mode {
            CycleMode::Calendar => None,
            CycleMode::EveryNDays => calc::every_n_days_length(kind, start, end),
            _ => calc::custom_length(kind, start, end),
        };
        let input = LineInput {
            custom_length,
            base_salary: p.base_salary,
            salary_period: PeriodKind::parse(&p.salary_period)?,
            pay_period: kind,
            period_start: start,
            period_end: end,
            proration,
            sales_total,
            returns_total,
            edit_adjustments: adjustments_total,
            receives_commission: p.receives_commission,
            commission_bps: bps,
            credit_pending: credit_pending_amount,
            advance_reserve_bps: p.advance_reserve_bps,
            decimals,
        };
        let result = calc::compute_line(&input);
        let formula = calc::formula_text(&input, &result);
        let mut line = PayrollLine {
            worker_id: p.worker_id,
            name: p.name,
            role: p.role,
            is_active: p.is_active,
            configured: p.base_salary > 0 || p.receives_commission,
            base_salary: p.base_salary,
            salary_period: p.salary_period,
            proration_num: result.proration_num,
            proration_den: result.proration_den,
            proration_method: proration.method.as_str().to_string(),
            base_amount: result.base_amount,
            sales_count,
            sales_total,
            returns_total,
            commission_base: result.commission_base,
            receives_commission: p.receives_commission,
            commission_bps: bps,
            own_commission: p.commission_bps.is_some(),
            commission_amount: result.commission_amount,
            total_pay: result.total_pay,
            pending_workdays,
            edit_adjustments_total: adjustments_total,
            edit_adjustments: adjustment_items,
            credit_pending: credit_pending_amount,
            commission_on_credit: result.commission_on_credit,
            advance_reserve_bps: p.advance_reserve_bps,
            advance_reserve: result.advance_reserve,
            net_to_pay_now: result.net_to_pay_now,
            formula,
            settlement: None,
        };
        // Con liquidación cerrada manda lo guardado, no lo que diga hoy la configuración.
        if let Some(s) = snapshot {
            line.configured = true;
            line.base_salary = s.base_salary;
            line.salary_period = s.salary_period.clone();
            line.proration_num = s.proration_num;
            line.proration_den = s.proration_den;
            line.proration_method = s.proration_method.clone();
            line.base_amount = s.base_amount;
            line.sales_count = s.sales_count;
            line.sales_total = s.sales_total;
            line.returns_total = s.returns_total;
            line.commission_base = s.commission_base;
            line.receives_commission = s.receives_commission;
            line.commission_bps = s.commission_bps;
            line.commission_amount = s.commission_amount;
            line.total_pay = s.total_pay;
            line.edit_adjustments_total = s.edit_adjustments_total;
            line.commission_on_credit = s.commission_on_credit;
            line.advance_reserve_bps = s.advance_reserve_bps;
            line.advance_reserve = s.advance_reserve;
            line.net_to_pay_now = s.total_pay - s.advance_reserve;
            line.formula = s.formula.clone();
            line.settlement = Some(s);
        }
        out.push(line);
    }
    Ok(out)
}

/// Período que contiene `on` según el ciclo configurado. En modo `calendar` (por defecto) es
/// exactamente `period_bounds(kind, on)` con el tipo que pide quien llama. Con ciclo
/// personalizado MANDA el ciclo: `kind` se ignora y el tipo nominal (para el sueldo y para
/// `period_kind`, que debe cumplir el CHECK existente) es el de las reglas (`period_kind`).
fn resolve_period(
    settings: &PayrollSettings,
    kind: PeriodKind,
    on: NaiveDate,
) -> Result<(PeriodKind, NaiveDate, NaiveDate, CycleMode), AppError> {
    let cfg = settings.cycle_config()?;
    if cfg.mode == CycleMode::Calendar {
        let (start, end) = calc::period_bounds(kind, on);
        Ok((kind, start, end, CycleMode::Calendar))
    } else {
        cfg.validate()?;
        let (start, end) = calc::cycle_bounds(&cfg, on);
        Ok((cfg.kind, start, end, cfg.mode))
    }
}

/// Liquidaciones cerradas que se cruzan con `start..=end` sin ser exactamente ese período.
async fn overlapping_settlements(
    conn: &mut PgConnection,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<Vec<String>, AppError> {
    let rows: Vec<(String, NaiveDate, NaiveDate)> = sqlx::query_as(
        "SELECT worker_name, period_start, period_end FROM payroll_settlements
         WHERE period_start <= $2 AND period_end >= $1
           AND NOT (period_start = $1 AND period_end = $2)
         ORDER BY period_start, worker_name LIMIT 50",
    )
    .bind(start)
    .bind(end)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(name, s, e)| {
            format!(
                "{name} ya tiene una liquidación cerrada del {s} al {e} que se cruza con este período ({start} a {end}): no se reabre ni se solapa, el cierre se rechazará"
            )
        })
        .collect())
}

pub async fn preview(
    pool: &PgPool,
    kind: PeriodKind,
    on: NaiveDate,
) -> Result<PayrollPreview, AppError> {
    let settings = get_settings(pool).await?;
    let (kind, start, end, cycle_mode) = resolve_period(&settings, kind, on)?;
    let mut conn = pool.acquire().await?;
    let env = env(&mut conn).await?;
    let lines = build_lines(&mut conn, kind, start, end, &settings, env.decimals, None).await?;
    let (unattributed_count, unattributed_total) = unattributed_sales(&mut conn, start, end).await?;
    let overlap_warnings = overlapping_settlements(&mut conn, start, end).await?;
    Ok(PayrollPreview {
        period_kind: kind.as_str().to_string(),
        period_start: start,
        period_end: end,
        today: env.today,
        in_progress: env.today <= end,
        currency_decimals: env.decimals as i16,
        default_commission_bps: settings.default_commission_bps,
        cycle_mode: cycle_mode.as_str().to_string(),
        overlap_warnings,
        proration: settings.proration_config()?,
        unattributed_count,
        unattributed_total,
        lines,
    })
}

// ------------------------------------------------------------
// Cerrar, pagar, historial
// ------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct CloseResult {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    /// Liquidaciones creadas ahora.
    pub created: Vec<Settlement>,
    /// Personas que ya tenían liquidación de este período: no se tocó nada.
    pub already_closed: Vec<String>,
    /// Personas sin sueldo ni comisión configurados: no se liquidan.
    pub not_configured: Vec<String>,
}

/// Cierra la liquidación del período de cada persona de `worker_ids`.
///
/// Se calcula aquí, con la configuración de este momento, y se guarda la foto
/// (cifras, porcentaje y fórmula). Repetir la orden no duplica: la persona que
/// ya tiene liquidación de ese período se devuelve en `already_closed`. Un
/// período que se cruza con otro ya liquidado de la misma persona se rechaza
/// (se pagaría dos veces el mismo día). No se cierra un período en curso.
pub async fn close_period(
    pool: &PgPool,
    kind: PeriodKind,
    on: NaiveDate,
    worker_ids: Vec<String>,
    warnings: Vec<String>,
) -> Result<CloseResult, AppError> {
    if worker_ids.is_empty() {
        return Err(AppError::validation("Elige al menos una persona"));
    }
    let settings = get_settings(pool).await?;
    let (kind, start, end, cycle_mode) = resolve_period(&settings, kind, on)?;
    let warnings: Vec<String> = warnings
        .into_iter()
        .map(|w| w.trim().chars().take(MAX_WARNING_CHARS).collect::<String>())
        .filter(|w| !w.is_empty())
        .take(MAX_WARNINGS)
        .collect();
    let proration = settings.proration_config()?;

    let mut tx = pool.begin().await?;
    // Dos cierres simultáneos no pueden duplicar ni cruzarse.
    sqlx::query("LOCK TABLE payroll_settlements IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    // Los ajustes pendientes no cambian mientras se calcula el cierre.
    edit_adjustments::lock_pending(&mut tx).await?;
    let env = env(&mut tx).await?;
    if env.today <= end {
        return Err(AppError::validation(
            "El período todavía no termina: espera a que acabe para cerrar la liquidación",
        ));
    }
    let lines = build_lines(
        &mut tx,
        kind,
        start,
        end,
        &settings,
        env.decimals,
        Some(&worker_ids),
    )
    .await?;
    for id in &worker_ids {
        if !lines.iter().any(|l| &l.worker_id == id) {
            return Err(AppError::Validation(format!(
                "La persona «{id}» no existe en el equipo o no tuvo actividad en el período"
            )));
        }
    }

    let mut result = CloseResult {
        period_start: start,
        period_end: end,
        created: Vec::new(),
        already_closed: Vec::new(),
        not_configured: Vec::new(),
    };
    for line in lines {
        if line.settlement.is_some() {
            result.already_closed.push(line.name);
            continue;
        }
        if !line.configured {
            result.not_configured.push(line.name);
            continue;
        }
        let overlap: Option<(NaiveDate, NaiveDate)> = sqlx::query_as(
            "SELECT period_start, period_end FROM payroll_settlements
             WHERE worker_id = $1 AND period_start <= $3 AND period_end >= $2 LIMIT 1",
        )
        .bind(&line.worker_id)
        .bind(start)
        .bind(end)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((s, e)) = overlap {
            return Err(AppError::Validation(format!(
                "{} ya tiene una liquidación que se cruza con este período ({s} a {e}){}",
                line.name,
                if cycle_mode == CycleMode::Calendar {
                    ""
                } else {
                    ": un período ya cerrado no se reabre ni se solapa; ajusta el ciclo o la fecha ancla"
                }
            )));
        }
        let mut all_warnings = warnings.clone();
        if line.pending_workdays > 0 {
            all_warnings.push(format!(
                "{} {} con ventas por resolver al cerrar: la cifra de ventas podía estar incompleta",
                line.pending_workdays,
                if line.pending_workdays == 1 { "jornada" } else { "jornadas" }
            ));
        }
        // Solo lo que cuenta (venta completada) y solo si cobra comisión se consume.
        let counted_items: Vec<&EditAdjustmentItem> = if line.receives_commission {
            line.edit_adjustments.iter().filter(|i| i.counted).collect()
        } else {
            Vec::new()
        };
        let saved: Settlement = sqlx::query_as(&format!(
            "INSERT INTO payroll_settlements
                (worker_id, worker_name, period_kind, period_start, period_end, currency_decimals,
                 base_salary, salary_period, proration_num, proration_den, base_amount,
                 sales_count, sales_total, returns_total, commission_base, receives_commission,
                 commission_basis, commission_bps, commission_amount, total_pay, formula,
                 warnings, closed_by, proration_method, proration_config,
                 edit_adjustments_total, edit_adjustments,
                 cycle_mode, commission_on_credit, advance_reserve_bps, advance_reserve)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'total',$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30)
             RETURNING {SETTLEMENT_COLUMNS}"
        ))
        .bind(&line.worker_id)
        .bind(&line.name)
        .bind(kind.as_str())
        .bind(start)
        .bind(end)
        .bind(env.decimals as i16)
        .bind(line.base_salary)
        .bind(&line.salary_period)
        .bind(line.proration_num)
        .bind(line.proration_den)
        .bind(line.base_amount)
        .bind(line.sales_count)
        .bind(line.sales_total)
        .bind(line.returns_total)
        .bind(line.commission_base)
        .bind(line.receives_commission)
        .bind(line.commission_bps)
        .bind(line.commission_amount)
        .bind(line.total_pay)
        .bind(&line.formula)
        .bind(json!(all_warnings))
        .bind(session::current_actor())
        .bind(proration.method.as_str())
        .bind(json!(proration))
        .bind(line.edit_adjustments_total)
        .bind(json!(counted_items))
        .bind(cycle_mode.as_str())
        .bind(line.commission_on_credit)
        .bind(line.advance_reserve_bps)
        .bind(line.advance_reserve)
        .fetch_one(&mut *tx)
        .await?;
        edit_adjustments::settle(&mut tx, &counted_items, saved.id).await?;
        audit_repository::insert_event(
            &mut tx,
            payroll_event(
                "payroll.close",
                "payroll_settlement",
                saved.id.to_string(),
                format!("Liquidación de {} del {start} al {end} cerrada", line.name),
                json!({
                    "worker_id": line.worker_id, "period_start": start, "period_end": end,
                    "total_pay": line.total_pay, "commission_bps": line.commission_bps,
                    "formula": line.formula,
                    "edit_adjustments_total": line.edit_adjustments_total,
                    "edit_adjustments": counted_items,
                    "cycle_mode": cycle_mode.as_str(),
                    "commission_on_credit": line.commission_on_credit,
                    "advance_reserve": line.advance_reserve,
                }),
            ),
        )
        .await?;
        result.created.push(saved);
    }
    tx.commit().await?;
    Ok(result)
}

pub async fn list_settlements(pool: &PgPool, limit: i64) -> Result<Vec<Settlement>, AppError> {
    Ok(sqlx::query_as(&format!(
        "{} ORDER BY period_start DESC, worker_name, id LIMIT $1",
        settlement_select()
    ))
    .bind(limit.clamp(1, 1000))
    .fetch_all(pool)
    .await?)
}

/// Marca una liquidación como pagada (una sola vez; después no cambia).
pub async fn mark_paid(
    pool: &PgPool,
    id: i64,
    paid_on: NaiveDate,
    note: Option<String>,
) -> Result<Settlement, AppError> {
    let note = note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    if note.as_deref().map_or(0, |n| n.chars().count()) > MAX_NOTE_CHARS {
        return Err(AppError::Validation(format!(
            "La nota admite hasta {MAX_NOTE_CHARS} caracteres"
        )));
    }
    let mut tx = pool.begin().await?;
    let today = env(&mut tx).await?.today;
    if paid_on > today {
        return Err(AppError::validation("La fecha de pago no puede ser futura"));
    }
    let current: Option<Option<NaiveDate>> =
        sqlx::query_scalar("SELECT paid_on FROM payroll_settlements WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    match current {
        None => return Err(AppError::not_found("Liquidación no encontrada")),
        Some(Some(_)) => {
            return Err(AppError::conflict(
                "Esta liquidación ya está marcada como pagada",
            ))
        }
        Some(None) => {}
    }
    sqlx::query(
        "UPDATE payroll_settlements
         SET paid_on = $2, paid_note = $3, paid_marked_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .bind(paid_on)
    .bind(&note)
    .execute(&mut *tx)
    .await?;
    audit_repository::insert_event(
        &mut tx,
        payroll_event(
            "payroll.paid",
            "payroll_settlement",
            id.to_string(),
            format!("Liquidación {id} marcada como pagada el {paid_on}"),
            json!({ "paid_on": paid_on, "note": note }),
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(sqlx::query_as(&format!("{} WHERE id = $1", settlement_select()))
        .bind(id)
        .fetch_one(pool)
        .await?)
}

// ------------------------------------------------------------
// NOM-7: aviso de pago próximo
// ------------------------------------------------------------

/// Aviso estructurado: faltan 0–5 días para la fecha de pago del ciclo configurado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PayrollDueNotice {
    /// Último día (inclusive) del ciclo en curso = fecha de pago.
    pub pay_date: NaiveDate,
    /// 0 = hoy es el día de pago.
    pub days_left: i64,
    pub cycle_start: NaiveDate,
    pub cycle_end: NaiveDate,
    /// Personas activas con sueldo o comisión configurados y SIN liquidación (ni cruzada) en el ciclo.
    pub people_unsettled: i64,
}

/// Días de antelación del aviso.
pub const DUE_NOTICE_DAYS: i64 = 5;

/// `None` si el ciclo es `calendar` (no hay ciclo configurado) o faltan más de 5 días.
pub async fn payroll_due_notice(
    pool: &PgPool,
    today: NaiveDate,
) -> Result<Option<PayrollDueNotice>, AppError> {
    let settings = get_settings(pool).await?;
    let cfg = settings.cycle_config()?;
    if cfg.mode == CycleMode::Calendar {
        return Ok(None);
    }
    cfg.validate()?;
    let (cycle_start, cycle_end) = calc::cycle_bounds(&cfg, today);
    let pay_date = calc::next_pay_date(&cfg, today);
    let days_left = (pay_date - today).num_days();
    if !(0..=DUE_NOTICE_DAYS).contains(&days_left) {
        return Ok(None);
    }
    let people_unsettled: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::BIGINT
         FROM field_workers w
         JOIN payroll_profiles p ON p.worker_id = w.id
         WHERE w.is_active AND (p.base_salary > 0 OR p.receives_commission)
           AND NOT EXISTS (SELECT 1 FROM payroll_settlements s
                            WHERE s.worker_id = w.id
                              AND s.period_start <= $2 AND s.period_end >= $1)",
    )
    .bind(cycle_start)
    .bind(cycle_end)
    .fetch_one(pool)
    .await?;
    Ok(Some(PayrollDueNotice {
        pay_date,
        days_left,
        cycle_start,
        cycle_end,
        people_unsettled,
    }))
}

/// Igual que `payroll_due_notice` con «hoy» en la zona horaria del negocio.
pub async fn payroll_due_notice_today(pool: &PgPool) -> Result<Option<PayrollDueNotice>, AppError> {
    let today: NaiveDate =
        sqlx::query_scalar("SELECT (NOW() AT TIME ZONE timezone)::DATE FROM app_settings WHERE id = 1")
            .fetch_one(pool)
            .await?;
    payroll_due_notice(pool, today).await
}
