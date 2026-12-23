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
    pub decimals: u8,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LineResult {
    pub proration_num: i32,
    pub proration_den: i32,
    pub base_amount: i64,
    pub commission_base: i64,
    pub commission_amount: i64,
    pub total_pay: i64,
}

pub fn compute_line(input: &LineInput) -> LineResult {
    let (num, den) = proration(
        input.salary_period,
        input.pay_period,
        &input.proration,
        input.period_start,
        input.period_end,
    );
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
    LineResult {
        proration_num: num,
        proration_den: den,
        base_amount,
        commission_base,
        commission_amount: commission,
        total_pay: base_amount + commission,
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
            a if a > 0 => format!(" + ajustes por ediciones de ventas ya liquidadas {}", m(a)),
            a => format!(" − ajustes por ediciones de ventas ya liquidadas {}", m(-a)),
        };
        format!(
            "comisión {} % × (ventas {} − devoluciones registradas en el período {}{adjustments}, sin bajar de 0) = {}",
            percent_text(input.commission_bps),
            m(input.sales_total),
            m(input.returns_total),
            m(result.commission_amount)
        )
    } else {
        "sin comisión".to_string()
    };
    format!("{salary}; {commission}; total {}", m(result.total_pay))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    fn input(base: i64, sales: i64) -> LineInput {
        LineInput {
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
        assert!(formula_text(&r, &up).contains("+ ajustes por ediciones de ventas ya liquidadas"));
        r.edit_adjustments = -30_000_000;
        let down = compute_line(&r);
        assert_eq!(down.commission_base, 70_000_000);
        assert!(formula_text(&r, &down).contains("− ajustes por ediciones de ventas ya liquidadas"));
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
}
