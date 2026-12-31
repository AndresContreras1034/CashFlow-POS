//! Cálculo puro del pago al personal. Todo en enteros (centésimas) y con el
//! mismo redondeo que el resto del dinero (`types::money`: mitad hacia afuera
//! de cero, una sola vez al final de cada operación).

use chrono::{Datelike, Duration, NaiveDate};
use serde::{Deserialize, Serialize};

use crate::errors::app_error::AppError;
use crate::types::money::{divide_to_currency, format_money, tax_on_net};

/// Tope de cualquier importe configurado (10^13 centésimas): evita desbordes.
pub const MAX_AMOUNT: i64 = 10_000_000_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeriodKind {
    Weekly,
    Biweekly,
    Monthly,
}

impl PeriodKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Weekly => "weekly",
            Self::Biweekly => "biweekly",
            Self::Monthly => "monthly",
        }
    }

    pub fn parse(text: &str) -> Result<Self, AppError> {
        match text {
            "weekly" => Ok(Self::Weekly),
            "biweekly" => Ok(Self::Biweekly),
            "monthly" => Ok(Self::Monthly),
            _ => Err(AppError::validation(
                "El período debe ser semanal, quincenal o mensual",
            )),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Weekly => "semanal",
            Self::Biweekly => "quincenal",
            Self::Monthly => "mensual",
        }
    }
}

/// Primer y último día del período que contiene `on`.
/// Semanal: lunes a domingo. Quincenal: 1–15 y 16–fin de mes. Mensual: el mes.
pub fn period_bounds(kind: PeriodKind, on: NaiveDate) -> (NaiveDate, NaiveDate) {
    match kind {
        PeriodKind::Weekly => {
            let start = on - Duration::days(on.weekday().num_days_from_monday() as i64);
            (start, start + Duration::days(6))
        }
        PeriodKind::Biweekly => {
            let (start, end_day) = if on.day() <= 15 {
                (on.with_day(1).unwrap(), 15)
            } else {
                (on.with_day(16).unwrap(), 0)
            };
            let end = if end_day == 15 {
                on.with_day(15).unwrap()
            } else {
                month_end(on)
            };
            (start, end)
        }
        PeriodKind::Monthly => (on.with_day(1).unwrap(), month_end(on)),
    }
}

fn month_end(on: NaiveDate) -> NaiveDate {
    let first = on.with_day(1).unwrap();
    let next = if first.month() == 12 {
        NaiveDate::from_ymd_opt(first.year() + 1, 1, 1).unwrap()
    } else {
        NaiveDate::from_ymd_opt(first.year(), first.month() + 1, 1).unwrap()
    };
    next - Duration::days(1)
}

// ------------------------------------------------------------
// Ciclo de corte configurable (NOM-6)
// ------------------------------------------------------------

/// Cómo se decide el período que se liquida.
/// - `Calendar` (por defecto): el de siempre (`period_bounds` con el tipo elegido).
/// - `EveryNDays`: ciclos de N días seguidos, anclados a una fecha (`anchor`): el primer
///   ciclo empieza el día del ancla; hacia atrás (antes del ancla) siguen los mismos bloques.
/// - `PayDay`: el período TERMINA en el día de pago D del mes (inclusive) y empieza el día
///   siguiente al día D del mes anterior (D=15 → 16 mar–15 abr).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CycleMode {
    Calendar,
    EveryNDays,
    PayDay,
}

impl CycleMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Calendar => "calendar",
            Self::EveryNDays => "every_n_days",
            Self::PayDay => "pay_day",
        }
    }

    pub fn parse(text: &str) -> Result<Self, AppError> {
        match text {
            "calendar" => Ok(Self::Calendar),
            "every_n_days" => Ok(Self::EveryNDays),
            "pay_day" => Ok(Self::PayDay),
            _ => Err(AppError::validation(
                "El ciclo debe ser calendario, cada N días o con día de pago",
            )),
        }
    }
}

/// Configuración del ciclo. `kind` es el tipo de período «nominal» (semanal/quincenal/mensual):
/// en modo calendario es el período de siempre; en los otros modos es el tipo que se guarda en
/// la liquidación (`period_kind`, que debe cumplir el CHECK existente) y con el que se
/// prorratea el sueldo.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CycleConfig {
    pub mode: CycleMode,
    pub kind: PeriodKind,
    /// Solo `EveryNDays`: 1..=31.
    pub days: i32,
    /// Solo `EveryNDays`: primer día de un ciclo.
    pub anchor: Option<NaiveDate>,
    /// Solo `PayDay`: 1..=28.
    pub pay_day: i32,
}

impl CycleConfig {
    pub fn calendar(kind: PeriodKind) -> Self {
        Self { mode: CycleMode::Calendar, kind, days: 15, anchor: None, pay_day: 15 }
    }

    pub fn validate(&self) -> Result<(), AppError> {
        match self.mode {
            CycleMode::Calendar => Ok(()),
            CycleMode::EveryNDays => {
                if !(1..=31).contains(&self.days) {
                    return Err(AppError::validation(
                        "Los días del ciclo deben estar entre 1 y 31",
                    ));
                }
                match self.anchor {
                    None => Err(AppError::validation(
                        "Falta la fecha de inicio (ancla) del ciclo cada N días",
                    )),
                    Some(a) if !(2000..=2100).contains(&a.year()) => Err(AppError::validation(
                        "La fecha de inicio (ancla) del ciclo debe estar entre los años 2000 y 2100",
                    )),
                    Some(_) => Ok(()),
                }
            }
            CycleMode::PayDay => {
                if !(1..=28).contains(&self.pay_day) {
                    Err(AppError::validation(
                        "El día de pago debe estar entre 1 y 28 (así existe todos los meses)",
                    ))
                } else {
                    Ok(())
                }
            }
        }
    }
}

fn first_of_month(on: NaiveDate) -> NaiveDate {
    on.with_day(1).unwrap()
}

/// Día `day` (1..=28) del mes anterior al de `on`.
fn day_of_previous_month(on: NaiveDate, day: u32) -> NaiveDate {
    (first_of_month(on) - Duration::days(1)).with_day(day).unwrap()
}

/// Primer y último día del ciclo que contiene `on`. Con configuración inválida (no validada)
/// cae al período calendario, nunca entra en pánico.
pub fn cycle_bounds(config: &CycleConfig, on: NaiveDate) -> (NaiveDate, NaiveDate) {
    match (config.mode, config.anchor) {
        (CycleMode::EveryNDays, Some(anchor)) if (1..=31).contains(&config.days) => {
            let n = config.days as i64;
            let start = anchor + Duration::days((on - anchor).num_days().div_euclid(n) * n);
            (start, start + Duration::days(n - 1))
        }
        (CycleMode::PayDay, _) if (1..=28).contains(&config.pay_day) => {
            let d = config.pay_day as u32;
            let end = if on.day() <= d {
                on.with_day(d).unwrap()
            } else {
                // Día D del mes siguiente.
                (month_end(on) + Duration::days(1)).with_day(d).unwrap()
            };
            // Empieza el día después del día D del mes anterior (con D=28, 1.º de marzo si es
            // el caso de febrero: nunca depende de que exista el día 29).
            (day_of_previous_month(end, d) + Duration::days(1), end)
        }
        _ => period_bounds(config.kind, on),
    }
}

/// Fecha de pago del ciclo que contiene `on`: su último día (inclusive). Si `on` es ese día,
/// devuelve `on` (faltan 0 días). En modo calendario es el fin del período calendario.
pub fn next_pay_date(config: &CycleConfig, on: NaiveDate) -> NaiveDate {
    cycle_bounds(config, on).1
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProrationMethod {
    /// Días fijos por tipo de período (por defecto 7 / 15 / 30).
    Commercial,
    /// Días reales del calendario del período pagado.
    Calendar,
}

impl ProrationMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Commercial => "commercial",
            Self::Calendar => "calendar",
        }
    }

    pub fn parse(text: &str) -> Result<Self, AppError> {
        match text {
            "commercial" => Ok(Self::Commercial),
            "calendar" => Ok(Self::Calendar),
            _ => Err(AppError::validation(
                "El método de prorrateo debe ser días comerciales o días reales del calendario",
            )),
        }
    }
}

/// Configuración del prorrateo. Se guarda dentro de cada liquidación cerrada.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProrationConfig {
    pub method: ProrationMethod,
    pub weekly: i32,
    pub biweekly: i32,
    pub monthly: i32,
}

impl Default for ProrationConfig {
    fn default() -> Self {
        Self {
            method: ProrationMethod::Commercial,
            weekly: 7,
            biweekly: 15,
            monthly: 30,
        }
    }
}

impl ProrationConfig {
    pub fn days(&self, kind: PeriodKind) -> i32 {
        match kind {
            PeriodKind::Weekly => self.weekly,
            PeriodKind::Biweekly => self.biweekly,
            PeriodKind::Monthly => self.monthly,
        }
    }

    pub fn validate(&self) -> Result<(), AppError> {
        for (label, days) in [
            ("semana", self.weekly),
            ("quincena", self.biweekly),
            ("mes", self.monthly),
        ] {
            if !(1..=366).contains(&days) {
                return Err(AppError::Validation(format!(
                    "Los días comerciales de la {label} deben estar entre 1 y 366"
                )));
            }
        }
        Ok(())
    }
}

/// Fracción del sueldo que corresponde al período pagado `start..=end`.
///
/// Mismo tipo de período → 1/1 (sueldo completo, sin importar cuántos días
/// tenga el mes). Distinto tipo:
/// - Comerciales: `días del período de pago / días del período del sueldo`,
///   con los días configurados (7/15/30 por defecto).
/// - Calendario: `días reales del período pagado / días reales del período del
///   sueldo que contiene el primer día del pago` (p. ej. sueldo mensual pagado
///   del 16 al 31 de diciembre = 16/31).
pub fn proration(
    salary_period: PeriodKind,
    pay_period: PeriodKind,
    config: &ProrationConfig,
    start: NaiveDate,
    end: NaiveDate,
) -> (i32, i32) {
    if salary_period == pay_period {
        return (1, 1);
    }
    match config.method {
        ProrationMethod::Commercial => (config.days(pay_period), config.days(salary_period)),
        ProrationMethod::Calendar => {
            let (s, e) = period_bounds(salary_period, start);
            (
                ((end - start).num_days() + 1) as i32,
                ((e - s).num_days() + 1) as i32,
            )
        }
    }
}

pub fn prorated_salary(base: i64, num: i32, den: i32, decimals: u8) -> i64 {
    if num == den {
        return base;
    }
    divide_to_currency(base * num as i64, den as i64, decimals).unwrap_or(0)
}

/// Comisión = base × porcentaje, redondeada una sola vez a la precisión de la
/// moneda. `bps`: puntos básicos (150 = 1,5 %), 0..=10000.
pub fn commission_amount(base: i64, bps: i32, decimals: u8) -> i64 {
    tax_on_net(base.max(0), bps, decimals)
}

pub fn validate_bps(bps: i32) -> Result<(), AppError> {
    if !(0..=10_000).contains(&bps) {
        return Err(AppError::validation(
            "El porcentaje de comisión debe estar entre 0 y 100",
        ));
    }
    Ok(())
}

pub fn validate_amount(amount: i64, label: &str) -> Result<(), AppError> {
    if !(0..=MAX_AMOUNT).contains(&amount) {
        return Err(AppError::Validation(format!(
            "{label} debe ser un monto de cero o más (y no exagerado)"
        )));
    }
    Ok(())
}

/// Entradas del cálculo de una persona en un período.
#[derive(Debug, Clone)]
pub struct LineInput {
    /// Días de un ciclo personalizado que no dura lo que dice su tipo (ver `custom_length`).
    pub custom_length: Option<i32>,
    pub base_salary: i64,
    pub salary_period: PeriodKind,
    pub pay_period: PeriodKind,
    /// Primer y último día del período que se paga.
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub proration: ProrationConfig,
    /// Suma de las ventas completadas (no anuladas) atribuidas a la persona.
    pub sales_total: i64,
    pub returns_total: i64,
    /// Ajustes por ediciones de ventas de períodos ya liquidados (con signo). 0 si no hay.
    pub edit_adjustments: i64,
    pub receives_commission: bool,
    /// Porcentaje que aplica (el propio o el general), en puntos básicos.
    pub commission_bps: i32,
    /// Fiado todavía pendiente de las ventas del período (informativo; el negocio lo absorbe).
    pub credit_pending: i64,
    /// Reserva para anticipos, en puntos básicos del total a pagar (0 = sin reserva).
    pub advance_reserve_bps: i32,
    pub decimals: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LineResult {
    pub proration_num: i32,
    pub proration_den: i32,
    pub base_amount: i64,
    pub commission_base: i64,
    pub commission_amount: i64,
    /// Parte de `commission_amount` que corresponde a fiado pendiente (NO se descuenta).
    pub commission_on_credit: i64,
    pub total_pay: i64,
    /// Parte del total que se aparta como reserva para anticipos (≤ total_pay).
    pub advance_reserve: i64,
    /// `total_pay - advance_reserve`.
    pub net_to_pay_now: i64,
}

/// Cada 15 días con reglas «mensual» no es un mes: se paga por los días del ciclo, no el
/// sueldo completo. `None` si el período dura lo que su tipo dice.
pub fn custom_length(pay_period: PeriodKind, start: NaiveDate, end: NaiveDate) -> Option<i32> {
    let length = ((end - start).num_days() + 1) as i32;
    let nominal = match pay_period {
        PeriodKind::Weekly => 7..=7,
        PeriodKind::Biweekly => 13..=16,
        PeriodKind::Monthly => 28..=31,
    };
    (!nominal.contains(&length)).then_some(length)
}

/// En ciclos «cada N días» solo 7, 15 y 30 son una semana, quincena o mes: 14 o 28 días se pagan por
/// días, o al año saldría una quincena o un mes de más.
pub fn every_n_days_length(pay_period: PeriodKind, start: NaiveDate, end: NaiveDate) -> Option<i32> {
    let length = ((end - start).num_days() + 1) as i32;
    let exact = match pay_period {
        PeriodKind::Weekly => 7,
        PeriodKind::Biweekly => 15,
        PeriodKind::Monthly => 30,
    };
    (length != exact).then_some(length)
}

/// Parte de la comisión que corresponde al fiado pendiente: misma base y mismo porcentaje sobre
/// el fiado (acotado a la base de comisión, que ya descuenta devoluciones), redondeada una sola
/// vez y sin superar la comisión total. Solo informativo: no baja el pago.
pub fn commission_on_credit(
    credit_pending: i64,
    commission_base: i64,
    bps: i32,
    total_commission: i64,
    decimals: u8,
) -> i64 {
    let credit_base = credit_pending.max(0).min(commission_base.max(0));
    commission_amount(credit_base, bps, decimals).min(total_commission)
}

/// Reserva para anticipos: `bps` del total, redondeo mitad hacia arriba una sola vez, ≤ total.
pub fn advance_reserve(total_pay: i64, bps: i32, decimals: u8) -> i64 {
    if bps <= 0 || total_pay <= 0 {
        return 0;
    }
    tax_on_net(total_pay, bps.min(10_000), decimals).clamp(0, total_pay)
}

pub fn compute_line(input: &LineInput) -> LineResult {
    // Con «días reales» el prorrateo de abajo ya usa la duración del ciclo.
    let by_length = input.custom_length.filter(|_| {
        input.proration.method == ProrationMethod::Commercial || input.salary_period == input.pay_period
    });
    let (num, den) = match by_length {
        Some(length) => (length, input.proration.days(input.salary_period)),
        None => proration(
        input.salary_period,
        input.pay_period,
        &input.proration,
        input.period_start,
        input.period_end,
    ),
    };
    let base_amount = prorated_salary(input.base_salary, num, den, input.decimals);
    // Las devoluciones restan de la base; si superan las ventas, la base es 0
    // (la comisión nunca es negativa: no se le cobra a la persona).
    // Los ajustes por edición (P4b) suman o restan a la misma base, con la misma regla de 0.
    let commission_base = (input.sales_total - input.returns_total + input.edit_adjustments).max(0);
    let commission = if input.receives_commission {
        commission_amount(commission_base, input.commission_bps, input.decimals)
    } else {
        0
    };
    let on_credit = if input.receives_commission {
        commission_on_credit(
            input.credit_pending,
            commission_base,
            input.commission_bps,
            commission,
            input.decimals,
        )
    } else {
        0
    };
    let total_pay = base_amount + commission;
    let reserve = advance_reserve(total_pay, input.advance_reserve_bps, input.decimals);
    LineResult {
        proration_num: num,
        proration_den: den,
        base_amount,
        commission_base,
        commission_amount: commission,
        commission_on_credit: on_credit,
        total_pay,
        advance_reserve: reserve,
        net_to_pay_now: total_pay - reserve,
    }
}

/// `150` → «1,5». Hasta dos decimales, sin ceros de más.
pub fn percent_text(bps: i32) -> String {
    let whole = bps / 100;
    let frac = bps % 100;
    match frac {
        0 => whole.to_string(),
        f if f % 10 == 0 => format!("{whole},{}", f / 10),
        f => format!("{whole},{f:02}"),
    }
}

/// La fórmula con los números usados, para guardarla en la liquidación.
pub fn formula_text(input: &LineInput, result: &LineResult) -> String {
    let m = |v: i64| format_money(v, input.decimals);
    let salary = if result.proration_num == result.proration_den {
        format!(
            "Sueldo base {} ({}) = {}",
            m(input.base_salary),
            input.salary_period.label(),
            m(result.base_amount)
        )
    } else {
        let days = match input.proration.method {
            ProrationMethod::Commercial => "días comerciales",
            ProrationMethod::Calendar => "días reales del calendario",
        };
        format!(
            "Sueldo base {} ({}) × {}/{} {} del pago {} = {}",
            m(input.base_salary),
            input.salary_period.label(),
            result.proration_num,
            result.proration_den,
            days,
            input.pay_period.label(),
            m(result.base_amount)
        )
    };
    let commission = if input.receives_commission {
        let adjustments = match input.edit_adjustments {
            0 => String::new(),
            a if a > 0 => format!(" + ajustes de períodos ya liquidados {}", m(a)),
            a => format!(" − ajustes de períodos ya liquidados {}", m(-a)),
        };
        let base = format!(
            "comisión {} % × (ventas {} − devoluciones registradas en el período {}{adjustments}, sin bajar de 0) = {}",
            percent_text(input.commission_bps),
            m(input.sales_total),
            m(input.returns_total),
            m(result.commission_amount)
        );
        if result.commission_on_credit > 0 {
            format!(
                "{base} (de esa comisión, {} corresponde a fiado pendiente de {}: se paga sobre lo vendido, el negocio absorbe el fiado impago y no se descuenta a la persona)",
                m(result.commission_on_credit),
                m(input.credit_pending.min(result.commission_base))
            )
        } else {
            base
        }
    } else {
        "sin comisión".to_string()
    };
    let mut text = format!("{salary}; {commission}; total {}", m(result.total_pay));
    if input.advance_reserve_bps > 0 {
        text.push_str(&format!(
            "; reserva para anticipos {} % de {} = {}; a pagar ahora {}",
            percent_text(input.advance_reserve_bps),
            m(result.total_pay),
            m(result.advance_reserve),
            m(result.net_to_pay_now)
        ));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn input(base: i64, sales: i64) -> LineInput {
        LineInput {
            custom_length: None,
            base_salary: base,
            salary_period: PeriodKind::Monthly,
            pay_period: PeriodKind::Monthly,
            period_start: d("2026-11-01"),
            period_end: d("2026-11-30"),
            proration: ProrationConfig::default(),
            sales_total: sales,
            returns_total: 0,
            edit_adjustments: 0,
            receives_commission: true,
            commission_bps: 150,
            credit_pending: 0,
            advance_reserve_bps: 0,
            decimals: 0,
        }
    }

    #[test]
    fn periodos_semanal_quincenal_mensual() {
        // Semana que cruza mes y año: lunes 28-dic-2026 a domingo 3-ene-2027.
        assert_eq!(period_bounds(PeriodKind::Weekly, d("2027-01-01")), (d("2026-12-28"), d("2027-01-03")));
        assert_eq!(period_bounds(PeriodKind::Weekly, d("2026-12-28")), (d("2026-12-28"), d("2027-01-03")));
        assert_eq!(period_bounds(PeriodKind::Weekly, d("2027-01-03")), (d("2026-12-28"), d("2027-01-03")));
        assert_eq!(period_bounds(PeriodKind::Biweekly, d("2026-12-15")), (d("2026-12-01"), d("2026-12-15")));
        assert_eq!(period_bounds(PeriodKind::Biweekly, d("2026-12-16")), (d("2026-12-16"), d("2026-12-31")));
        assert_eq!(period_bounds(PeriodKind::Biweekly, d("2028-02-20")), (d("2028-02-16"), d("2028-02-29")));
        assert_eq!(period_bounds(PeriodKind::Monthly, d("2026-12-31")), (d("2026-12-01"), d("2026-12-31")));
        assert_eq!(period_bounds(PeriodKind::Monthly, d("2027-02-10")), (d("2027-02-01"), d("2027-02-28")));
    }

    #[test]
    fn comision_exacta_con_decimales() {
        // 1,5 % de $ 1.234.567 (COP sin decimales) = 18.518,505 → 18.519 (mitad hacia afuera).
        let sales = 123_456_700;
        let r = compute_line(&input(0, sales));
        assert_eq!(r.commission_amount, 1_851_900);
        // Con 2 decimales: 1,5 % de 1.234.567,00 = 18.518,505 → 18.518,51.
        let mut two = input(0, sales);
        two.decimals = 2;
        assert_eq!(compute_line(&two).commission_amount, 1_851_851);
        // Caso de 0,5 exacto hacia arriba: 1,5 % de $ 100 = 1,5 → 2 (COP).
        assert_eq!(compute_line(&input(0, 10_000)).commission_amount, 200);
        // Porcentaje con decimales: 1,25 % de $ 10.000 = $ 125.
        let mut p = input(0, 1_000_000);
        p.commission_bps = 125;
        assert_eq!(compute_line(&p).commission_amount, 12_500);
    }

    #[test]
    fn sin_ventas_y_comision_cero() {
        let r = compute_line(&input(150_000_000, 0));
        assert_eq!((r.commission_amount, r.total_pay), (0, 150_000_000));
        let mut zero = input(150_000_000, 99_999_999);
        zero.commission_bps = 0;
        assert_eq!(compute_line(&zero).commission_amount, 0);
        let mut off = input(0, 99_999_999);
        off.receives_commission = false;
        assert_eq!(compute_line(&off).total_pay, 0);
    }

    #[test]
    fn sueldo_prorrateado() {
        // $ 1.500.000 mensual pagado por quincena: mitad exacta.
        let mut q = input(150_000_000, 0);
        q.pay_period = PeriodKind::Biweekly;
        assert_eq!(compute_line(&q).base_amount, 75_000_000);
        // Semanal: 7/30 de $ 1.500.000 = $ 350.000.
        q.pay_period = PeriodKind::Weekly;
        assert_eq!(compute_line(&q).base_amount, 35_000_000);
        // Sueldo semanal pagado por mes: 30/7 → $ 100.000 × 30/7 = 428.571,43 → 428.571.
        let mut w = input(10_000_000, 0);
        w.salary_period = PeriodKind::Weekly;
        assert_eq!(compute_line(&w).base_amount, 42_857_100);
        // Mismo tipo: sueldo completo, sin importar si el mes tiene 28 o 31 días.
        assert_eq!(compute_line(&input(150_000_000, 0)).base_amount, 150_000_000);
    }

    #[test]
    fn prorrateo_comercial_ajustable_y_calendario() {
        // Sueldo mensual $ 1.500.000 pagado por quincena.
        let mut q = input(150_000_000, 0);
        q.pay_period = PeriodKind::Biweekly;
        q.period_start = d("2026-11-01");
        q.period_end = d("2026-11-15");
        // Por defecto 15/30 → $ 750.000.
        assert_eq!(compute_line(&q).base_amount, 75_000_000);
        // Mes comercial de 31 días: 15/31 de $ 1.500.000 = 725.806,45 → 725.806 (COP).
        q.proration.monthly = 31;
        let r = compute_line(&q);
        assert_eq!((r.proration_num, r.proration_den, r.base_amount), (15, 31, 72_580_600));
        // Quincena de 14 días sobre mes de 28: sigue siendo la mitad.
        q.proration = ProrationConfig { method: ProrationMethod::Commercial, weekly: 7, biweekly: 14, monthly: 28 };
        assert_eq!(compute_line(&q).base_amount, 75_000_000);

        // Calendario: segunda quincena de diciembre = 16/31.
        q.proration = ProrationConfig { method: ProrationMethod::Calendar, ..ProrationConfig::default() };
        q.period_start = d("2026-12-16");
        q.period_end = d("2026-12-31");
        let r = compute_line(&q);
        assert_eq!((r.proration_num, r.proration_den), (16, 31));
        assert_eq!(r.base_amount, 77_419_400); // 1.500.000 × 16/31 = 774.193,55 → 774.194 pesos
        // Febrero 2027: del 1 al 15 son 15/28.
        q.period_start = d("2027-02-01");
        q.period_end = d("2027-02-15");
        let r = compute_line(&q);
        assert_eq!((r.proration_num, r.proration_den), (15, 28));
        // Mismo tipo siempre es el sueldo completo, con cualquier método.
        let mut m = input(150_000_000, 0);
        m.proration.method = ProrationMethod::Calendar;
        m.period_start = d("2027-02-01");
        m.period_end = d("2027-02-28");
        assert_eq!(compute_line(&m).base_amount, 150_000_000);
        // Sueldo semanal pagado por mes de 30 días (calendario): 30/7.
        let mut w = input(10_000_000, 0);
        w.salary_period = PeriodKind::Weekly;
        w.proration.method = ProrationMethod::Calendar;
        w.period_start = d("2026-11-01");
        w.period_end = d("2026-11-30");
        let r = compute_line(&w);
        assert_eq!((r.proration_num, r.proration_den), (30, 7));
        let f = formula_text(&w, &r);
        assert!(f.contains("días reales del calendario"), "{f}");
        assert!(ProrationConfig { weekly: 0, ..ProrationConfig::default() }.validate().is_err());
        assert!(ProrationConfig { monthly: 367, ..ProrationConfig::default() }.validate().is_err());
        assert!(ProrationConfig::default().validate().is_ok());
        assert!(ProrationMethod::parse("otro").is_err());
    }

    #[test]
    fn devoluciones_restan_y_no_dejan_comision_negativa() {
        let mut r = input(0, 100_000_000);
        r.returns_total = 40_000_000;
        assert_eq!(compute_line(&r).commission_base, 60_000_000);
        assert_eq!(compute_line(&r).commission_amount, 900_000);
        r.returns_total = 200_000_000;
        let over = compute_line(&r);
        assert_eq!((over.commission_base, over.commission_amount), (0, 0));
    }

    #[test]
    fn ajustes_por_edicion_suman_o_restan_a_la_base_sin_bajar_de_cero() {
        let mut r = input(0, 100_000_000);
        r.edit_adjustments = 5_000_001;
        let up = compute_line(&r);
        // Base 1.050.000,01 → 1,5 % = 15.750,00015 → redondea una sola vez.
        assert_eq!(up.commission_base, 105_000_001);
        assert_eq!(up.commission_amount, commission_amount(105_000_001, 150, 0));
        assert!(formula_text(&r, &up).contains("+ ajustes de períodos ya liquidados"));
        r.edit_adjustments = -30_000_000;
        let down = compute_line(&r);
        assert_eq!(down.commission_base, 70_000_000);
        assert!(formula_text(&r, &down).contains("− ajustes de períodos ya liquidados"));
        r.edit_adjustments = -500_000_000;
        assert_eq!(compute_line(&r).commission_base, 0);
        // Sin ajustes la fórmula es la de siempre.
        r.edit_adjustments = 0;
        assert!(!formula_text(&r, &compute_line(&r)).contains("ajustes"));
        // Sin comisión no hay nada que ajustar.
        r.edit_adjustments = 9_999;
        r.receives_commission = false;
        assert_eq!(compute_line(&r).commission_amount, 0);
    }

    // ------------------------- NOM-6: ciclos -------------------------

    fn cycle(mode: CycleMode, days: i32, anchor: Option<&str>, pay_day: i32) -> CycleConfig {
        CycleConfig { mode, kind: PeriodKind::Biweekly, days, anchor: anchor.map(d), pay_day }
    }

    #[test]
    fn ciclo_calendario_es_identico_a_period_bounds() {
        for kind in [PeriodKind::Weekly, PeriodKind::Biweekly, PeriodKind::Monthly] {
            for on in ["2026-12-31", "2027-02-28", "2028-02-29", "2027-01-01"] {
                assert_eq!(cycle_bounds(&CycleConfig::calendar(kind), d(on)), period_bounds(kind, d(on)));
            }
        }
    }

    #[test]
    fn ciclo_cada_n_dias_con_ancla() {
        let c = cycle(CycleMode::EveryNDays, 15, Some("2026-01-01"), 15);
        assert_eq!(cycle_bounds(&c, d("2026-01-01")), (d("2026-01-01"), d("2026-01-15")));
        assert_eq!(cycle_bounds(&c, d("2026-01-15")), (d("2026-01-01"), d("2026-01-15")));
        assert_eq!(cycle_bounds(&c, d("2026-01-16")), (d("2026-01-16"), d("2026-01-30")));
        // Fin de mes: el ciclo cruza a febrero.
        assert_eq!(cycle_bounds(&c, d("2026-01-31")), (d("2026-01-31"), d("2026-02-14")));
        // Año nuevo: 364 días desde el ancla → 24 ciclos completos (360 días) + 4.
        assert_eq!(cycle_bounds(&c, d("2026-12-31")), (d("2026-12-27"), d("2027-01-10")));
        assert_eq!(cycle_bounds(&c, d("2027-01-05")), (d("2026-12-27"), d("2027-01-10")));
        // 29 de febrero (bisiesto): ancla 1-feb-2028.
        let leap = cycle(CycleMode::EveryNDays, 15, Some("2028-02-01"), 15);
        assert_eq!(cycle_bounds(&leap, d("2028-02-29")), (d("2028-02-16"), d("2028-03-01")));
        // Febrero normal con N=31.
        let n31 = cycle(CycleMode::EveryNDays, 31, Some("2027-01-01"), 15);
        assert_eq!(cycle_bounds(&n31, d("2027-02-10")), (d("2027-02-01"), d("2027-03-03")));
        // N=1: cada día es un ciclo.
        let n1 = cycle(CycleMode::EveryNDays, 1, Some("2026-01-01"), 15);
        assert_eq!(cycle_bounds(&n1, d("2026-06-07")), (d("2026-06-07"), d("2026-06-07")));
    }

    #[test]
    fn ciclo_con_ancla_en_el_futuro_sigue_hacia_atras() {
        let c = cycle(CycleMode::EveryNDays, 15, Some("2026-03-10"), 15);
        assert_eq!(cycle_bounds(&c, d("2026-03-10")), (d("2026-03-10"), d("2026-03-24")));
        assert_eq!(cycle_bounds(&c, d("2026-03-09")), (d("2026-02-23"), d("2026-03-09")));
        assert_eq!(cycle_bounds(&c, d("2026-03-01")), (d("2026-02-23"), d("2026-03-09")));
        assert_eq!(cycle_bounds(&c, d("2025-12-31")), (d("2025-12-25"), d("2026-01-08")));
    }

    #[test]
    fn ciclo_con_dia_de_pago_termina_en_ese_dia() {
        let c = cycle(CycleMode::PayDay, 15, None, 15);
        assert_eq!(cycle_bounds(&c, d("2026-04-10")), (d("2026-03-16"), d("2026-04-15")));
        // El día de pago pertenece al ciclo que termina (inclusive).
        assert_eq!(cycle_bounds(&c, d("2026-04-15")), (d("2026-03-16"), d("2026-04-15")));
        assert_eq!(cycle_bounds(&c, d("2026-04-16")), (d("2026-04-16"), d("2026-05-15")));
        // Año nuevo y febrero.
        assert_eq!(cycle_bounds(&c, d("2026-01-10")), (d("2025-12-16"), d("2026-01-15")));
        assert_eq!(cycle_bounds(&c, d("2026-12-20")), (d("2026-12-16"), d("2027-01-15")));
        assert_eq!(cycle_bounds(&c, d("2027-02-20")), (d("2027-02-16"), d("2027-03-15")));
        // D=28: febrero (normal y bisiesto) no depende de que exista un día 29.
        let c28 = cycle(CycleMode::PayDay, 15, None, 28);
        assert_eq!(cycle_bounds(&c28, d("2027-03-05")), (d("2027-03-01"), d("2027-03-28")));
        assert_eq!(cycle_bounds(&c28, d("2027-02-10")), (d("2027-01-29"), d("2027-02-28")));
        assert_eq!(cycle_bounds(&c28, d("2028-03-10")), (d("2028-02-29"), d("2028-03-28")));
        assert_eq!(cycle_bounds(&c28, d("2027-03-29")), (d("2027-03-29"), d("2027-04-28")));
        // D=1: del 2 al 1.º del mes siguiente.
        let c1 = cycle(CycleMode::PayDay, 15, None, 1);
        assert_eq!(cycle_bounds(&c1, d("2026-04-01")), (d("2026-03-02"), d("2026-04-01")));
        assert_eq!(cycle_bounds(&c1, d("2026-04-02")), (d("2026-04-02"), d("2026-05-01")));
        assert_eq!(cycle_bounds(&c1, d("2026-01-01")), (d("2025-12-02"), d("2026-01-01")));
    }

    #[test]
    fn los_ciclos_no_dejan_huecos_ni_se_solapan() {
        let configs = [
            cycle(CycleMode::EveryNDays, 15, Some("2026-03-10"), 15),
            cycle(CycleMode::EveryNDays, 7, Some("2030-01-01"), 15),
            cycle(CycleMode::PayDay, 15, None, 1),
            cycle(CycleMode::PayDay, 15, None, 15),
            cycle(CycleMode::PayDay, 15, None, 28),
        ];
        for c in configs {
            let mut day = d("2027-12-20");
            for _ in 0..800 {
                let (s, e) = cycle_bounds(&c, day);
                assert!(s <= day && day <= e, "{c:?} {day}");
                // El día siguiente al fin abre el ciclo siguiente.
                assert_eq!(cycle_bounds(&c, e + Duration::days(1)).0, e + Duration::days(1), "{c:?} {day}");
                assert_eq!(cycle_bounds(&c, s).1, e);
                day += Duration::days(1);
            }
        }
    }

    #[test]
    fn proxima_fecha_de_pago() {
        let c = cycle(CycleMode::PayDay, 15, None, 15);
        assert_eq!(next_pay_date(&c, d("2026-04-10")), d("2026-04-15"));
        assert_eq!(next_pay_date(&c, d("2026-04-15")), d("2026-04-15"));
        assert_eq!(next_pay_date(&c, d("2026-04-16")), d("2026-05-15"));
        let n = cycle(CycleMode::EveryNDays, 15, Some("2026-01-01"), 15);
        assert_eq!(next_pay_date(&n, d("2026-01-20")), d("2026-01-30"));
        assert_eq!(next_pay_date(&CycleConfig::calendar(PeriodKind::Biweekly), d("2026-02-10")), d("2026-02-15"));
    }

    #[test]
    fn ciclo_valida_con_mensajes_en_espanol() {
        let msg = |c: CycleConfig| c.validate().unwrap_err().to_string();
        assert!(msg(cycle(CycleMode::EveryNDays, 0, Some("2026-01-01"), 15)).contains("entre 1 y 31"));
        assert!(msg(cycle(CycleMode::EveryNDays, 32, Some("2026-01-01"), 15)).contains("entre 1 y 31"));
        assert!(msg(cycle(CycleMode::EveryNDays, 15, None, 15)).contains("ancla"));
        assert!(msg(cycle(CycleMode::EveryNDays, 15, Some("1999-12-31"), 15)).contains("ancla"));
        assert!(msg(cycle(CycleMode::PayDay, 15, None, 0)).contains("entre 1 y 28"));
        assert!(msg(cycle(CycleMode::PayDay, 15, None, 29)).contains("entre 1 y 28"));
        assert!(cycle(CycleMode::EveryNDays, 31, Some("2026-01-01"), 15).validate().is_ok());
        assert!(cycle(CycleMode::PayDay, 15, None, 28).validate().is_ok());
        assert!(CycleConfig::calendar(PeriodKind::Monthly).validate().is_ok());
        assert!(CycleMode::parse("diario").is_err());
        // Configuración sin validar nunca entra en pánico: cae al calendario.
        let bad = cycle(CycleMode::EveryNDays, 0, None, 99);
        assert_eq!(cycle_bounds(&bad, d("2026-04-10")), period_bounds(PeriodKind::Biweekly, d("2026-04-10")));
    }

    // ------------------------- NOM-8 / NOM-9: dinero real (COP) -------------------------

    /// Sueldo $ 1.300.000 quincenal, comisión 1,5 %, ventas $ 8.450.000 (de ellas $ 1.200.000
    /// fiado), devoluciones $ 230.000, reserva 10 %. En centésimas.
    const SALARY: i64 = 130_000_000;
    const SALES: i64 = 845_000_000;
    const RETURNS: i64 = 23_000_000;
    const CREDIT: i64 = 120_000_000;
    // Base = 8.450.000 − 230.000 = 8.220.000; comisión = 1,5 % = 123.300.
    const BASE: i64 = 822_000_000;
    const COMMISSION: i64 = 12_330_000;
    // Fiado: 1,5 % de 1.200.000 = 18.000.
    const ON_CREDIT: i64 = 1_800_000;
    // Total = 1.300.000 + 123.300 = 1.423.300; reserva 10 % = 142.330; ahora 1.280.970.
    const TOTAL: i64 = 142_330_000;
    const RESERVE: i64 = 14_233_000;
    const NOW: i64 = 128_097_000;

    fn real_case() -> LineInput {
        let mut i = input(SALARY, SALES);
        i.salary_period = PeriodKind::Biweekly;
        i.pay_period = PeriodKind::Biweekly;
        i.period_start = d("2026-11-01");
        i.period_end = d("2026-11-15");
        i.returns_total = RETURNS;
        i.credit_pending = CREDIT;
        i.advance_reserve_bps = 1_000;
        i
    }

    #[test]
    fn ejemplo_real_comision_fiado_y_reserva() {
        let i = real_case();
        let r = compute_line(&i);
        assert_eq!(r.commission_base, BASE);
        assert_eq!(r.commission_amount, COMMISSION);
        assert_eq!(r.commission_on_credit, ON_CREDIT);
        assert_eq!(r.total_pay, TOTAL);
        assert_eq!(r.advance_reserve, RESERVE);
        assert_eq!(r.net_to_pay_now, NOW);
        // El fiado NO baja el pago: mismo total sin fiado.
        let mut sin = i.clone();
        sin.credit_pending = 0;
        assert_eq!(compute_line(&sin).total_pay, TOTAL);
        let f = formula_text(&i, &r);
        assert!(f.contains("fiado pendiente"), "{f}");
        assert!(f.contains("reserva para anticipos 10 %"), "{f}");
        assert!(f.contains("a pagar ahora $") || f.contains("a pagar ahora"), "{f}");
        // Con 0 todo es idéntico a antes: la fórmula no menciona fiado ni reserva.
        let mut plain = i.clone();
        plain.credit_pending = 0;
        plain.advance_reserve_bps = 0;
        let rp = compute_line(&plain);
        assert_eq!((rp.advance_reserve, rp.net_to_pay_now, rp.commission_on_credit), (0, TOTAL, 0));
        let fp = formula_text(&plain, &rp);
        assert!(!fp.contains("fiado") && !fp.contains("reserva"), "{fp}");
    }

    #[test]
    fn fiado_acotado_por_la_base_y_la_comision() {
        // Devoluciones se llevan casi toda la base: el fiado no puede pasar de la base.
        let mut i = input(0, 100_000_000);
        i.returns_total = 90_000_000;
        i.credit_pending = 50_000_000;
        let r = compute_line(&i);
        assert_eq!((r.commission_base, r.commission_amount, r.commission_on_credit), (10_000_000, 150_000, 150_000));
        // Sin comisión no hay parte de fiado.
        i.receives_commission = false;
        assert_eq!(compute_line(&i).commission_on_credit, 0);
        // Fiado negativo (dato raro) cuenta 0.
        i.receives_commission = true;
        i.credit_pending = -5;
        assert_eq!(compute_line(&i).commission_on_credit, 0);
        // Redondeo propio, nunca más que el total: 1,5 % de 100 pesos = 1,5 → 2 pesos.
        assert_eq!(commission_on_credit(10_000, 10_000, 150, 200, 0), 200);
        assert_eq!(commission_on_credit(10_000, 10_000, 150, 100, 0), 100);
    }

    #[test]
    fn reserva_redondea_una_vez_y_nunca_supera_el_total() {
        assert_eq!(advance_reserve(1_000, 1_500, 0), 200); // 1,5 pesos → 2 (mitad hacia arriba)
        assert_eq!(advance_reserve(1_000, 1_000, 0), 100);
        assert_eq!(advance_reserve(50, 10_000, 0), 50); // redondearía a 100 > total: se acota
        assert_eq!(advance_reserve(142_330_001, 1_000, 2), 14_233_000); // 2 decimales: al centavo
        assert_eq!(advance_reserve(142_330_005, 1_000, 2), 14_233_001); // 14.233.000,5 → ,01
        assert_eq!(advance_reserve(142_330_000, 0, 0), 0);
        assert_eq!(advance_reserve(142_330_000, 10_000, 0), 142_330_000);
        assert_eq!(advance_reserve(0, 5_000, 0), 0);
    }

    #[test]
    fn validaciones() {
        assert!(validate_bps(0).is_ok() && validate_bps(10_000).is_ok());
        assert!(validate_bps(-1).is_err() && validate_bps(10_001).is_err());
        assert!(validate_amount(0, "x").is_ok());
        assert!(validate_amount(-1, "x").is_err());
        assert!(validate_amount(MAX_AMOUNT + 1, "x").is_err());
        assert!(PeriodKind::parse("diario").is_err());
    }

    #[test]
    fn texto_de_porcentaje_y_formula() {
        assert_eq!(percent_text(150), "1,5");
        assert_eq!(percent_text(125), "1,25");
        assert_eq!(percent_text(200), "2");
        assert_eq!(percent_text(5), "0,05");
        let i = input(150_000_000, 100_000_000);
        let f = formula_text(&i, &compute_line(&i));
        assert!(f.contains("1,5 %") && f.contains("devoluciones"), "{f}");
    }
    #[test]
    fn un_ciclo_de_15_dias_no_paga_el_mes_completo() {
        let mut q = input(150_000_000, 0);
        assert_eq!(custom_length(PeriodKind::Monthly, d("2027-01-01"), d("2027-01-31")), None);
        q.custom_length = custom_length(PeriodKind::Monthly, d("2027-01-01"), d("2027-01-15"));
        assert_eq!(compute_line(&q).base_amount, 75_000_000);
    }
    #[test]
    fn cada_14_o_28_dias_no_es_quincena_ni_mes() {
        let start = d("2027-01-01");
        assert_eq!(every_n_days_length(PeriodKind::Biweekly, start, d("2027-01-14")), Some(14));
        assert_eq!(every_n_days_length(PeriodKind::Monthly, start, d("2027-01-28")), Some(28));
        assert_eq!(every_n_days_length(PeriodKind::Biweekly, start, d("2027-01-15")), None);
        assert_eq!(every_n_days_length(PeriodKind::Monthly, start, d("2027-01-30")), None);
    }
}
