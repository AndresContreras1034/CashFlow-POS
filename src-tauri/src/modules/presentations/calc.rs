//! Aritmética exacta de presentaciones: enteros y `i128`, nunca flotantes.
//!
//! Los importes van en centésimas. Una presentación contiene `units` unidades
//! base (entero). Una venta de presentaciones se convierte a líneas en unidades
//! base cuya suma es EXACTAMENTE el importe vendido (ver `split_sale_line`).

pub const MIN_UNITS: i32 = 2;
pub const MAX_UNITS: i32 = 100_000;
pub const MAX_PRICE: i64 = 10_000_000_000_000;
const BPS: i128 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PriceRule {
    /// Precio unitario de la variante × unidades.
    Unidad { unit_price: i64 },
    /// Precio de otra presentación (la caja) repartido por unidades.
    Caja { reference_price: i64, reference_units: i32 },
    /// Precio fijo escrito por el administrador.
    Manual { price: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcError {
    Units,
    Price,
    Step,
    Adjust,
    Overflow,
    NotWhole,
}

/// Unidades de una fracción de caja: `pack × num / den`. Solo si es entero.
pub fn fraction_units(pack_units: i32, num: i32, den: i32) -> Result<i32, CalcError> {
    if pack_units < MIN_UNITS || num < 1 || den < 1 {
        return Err(CalcError::Units);
    }
    let total = i64::from(pack_units) * i64::from(num);
    if total % i64::from(den) != 0 {
        return Err(CalcError::NotWhole);
    }
    i32::try_from(total / i64::from(den)).map_err(|_| CalcError::Overflow)
}

/// Unidades base que descuenta vender `quantity` presentaciones de `units`.
pub fn base_units(quantity: i32, units: i32) -> Option<i32> {
    if quantity <= 0 || units < 1 {
        return None;
    }
    quantity.checked_mul(units)
}

/// Cuántas presentaciones completas caben en `stock` unidades (piso, también
/// con stock negativo: -1 unidad en cajas de 12 es -1 caja, no 0).
pub fn stock_in_presentations(stock: i32, units: i32) -> i32 {
    if units < 1 {
        return stock;
    }
    stock.div_euclid(units)
}

fn round_to_step(value: i128, step: i64) -> i128 {
    let step = i128::from(step);
    // Mitad hacia arriba, valores siempre no negativos.
    (value + step / 2) / step * step
}

/// Precio de una presentación según su regla, con ajuste (puntos base) y
/// redondeo al múltiplo `step` más cercano. Un solo redondeo al final.
pub fn compute_price(
    rule: PriceRule,
    units: i32,
    adjust_bps: i32,
    step: i64,
) -> Result<i64, CalcError> {
    if !(MIN_UNITS..=MAX_UNITS).contains(&units) {
        return Err(CalcError::Units);
    }
    if step < 1 {
        return Err(CalcError::Step);
    }
    if !(-9_000..=100_000).contains(&adjust_bps) {
        return Err(CalcError::Adjust);
    }
    let factor = BPS + i128::from(adjust_bps);
    let (numerator, denominator) = match rule {
        PriceRule::Manual { price } => {
            if !(0..=MAX_PRICE).contains(&price) {
                return Err(CalcError::Price);
            }
            // El precio manual es el que escribió el administrador: ni ajuste
            // ni redondeo lo cambian.
            return Ok(price);
        }
        PriceRule::Unidad { unit_price } => {
            if !(0..=MAX_PRICE).contains(&unit_price) {
                return Err(CalcError::Price);
            }
            (i128::from(unit_price) * i128::from(units), 1_i128)
        }
        PriceRule::Caja {
            reference_price,
            reference_units,
        } => {
            if !(0..=MAX_PRICE).contains(&reference_price) {
                return Err(CalcError::Price);
            }
            if reference_units < MIN_UNITS {
                return Err(CalcError::Units);
            }
            (
                i128::from(reference_price) * i128::from(units),
                i128::from(reference_units),
            )
        }
    };
    let scaled_den = denominator * BPS;
    // Mitad hacia arriba antes de ajustar al paso.
    let raw = (numerator * factor * 2 + scaled_den) / (scaled_den * 2);
    let rounded = round_to_step(raw, step);
    if rounded > i128::from(MAX_PRICE) {
        return Err(CalcError::Overflow);
    }
    Ok(rounded as i64)
}

/// Línea guardada en `sale_items` (unidades base).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredLine {
    pub quantity: i32,
    pub unit_price: i64,
    pub discount: i64,
    pub subtotal: i64,
}

/// Convierte una línea vendida (`quantity` presentaciones de `units`, precio
/// `unit_price` cada una, descuento `discount`) en una o dos líneas en unidades
/// base cuyo importe bruto suma exactamente `quantity × unit_price` y cuyo
/// descuento suma exactamente `discount`.
///
/// Con `units == 1` (producto normal) devuelve la misma línea, sin cambios.
/// Si el precio no se reparte entero entre las unidades, se usan dos líneas
/// con el mismo producto: `U − r` unidades al precio piso y `r` unidades al
/// precio piso + 1 centésima (ningún dato se pierde ni se inventa).
pub fn split_sale_line(
    quantity: i32,
    units: i32,
    unit_price: i64,
    discount: i64,
) -> Result<Vec<StoredLine>, CalcError> {
    if units == 1 {
        let gross = unit_price
            .checked_mul(i64::from(quantity))
            .ok_or(CalcError::Overflow)?;
        return Ok(vec![StoredLine {
            quantity,
            unit_price,
            discount,
            subtotal: gross - discount,
        }]);
    }
    let total_units = base_units(quantity, units).ok_or(CalcError::Overflow)?;
    let gross = unit_price
        .checked_mul(i64::from(quantity))
        .ok_or(CalcError::Overflow)?;
    if discount < 0 || discount > gross {
        return Err(CalcError::Price);
    }
    let total = i64::from(total_units);
    let floor = gross / total;
    let remainder = (gross % total) as i32; // < total_units: cabe en i32
    let mut parts: Vec<(i32, i64)> = Vec::with_capacity(2);
    if total_units - remainder > 0 {
        parts.push((total_units - remainder, floor));
    }
    if remainder > 0 {
        parts.push((remainder, floor + 1));
    }
    let mut left = discount;
    Ok(parts
        .into_iter()
        .map(|(qty, price)| {
            let line_gross = price * i64::from(qty);
            let line_discount = left.min(line_gross);
            left -= line_discount;
            StoredLine {
                quantity: qty,
                unit_price: price,
                discount: line_discount,
                subtotal: line_gross - line_discount,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fractions_must_be_whole() {
        assert_eq!(fraction_units(12, 1, 2), Ok(6));
        assert_eq!(fraction_units(12, 1, 4), Ok(3));
        assert_eq!(fraction_units(12, 3, 4), Ok(9));
        assert_eq!(fraction_units(10, 1, 4), Err(CalcError::NotWhole));
        assert_eq!(fraction_units(7, 1, 2), Err(CalcError::NotWhole));
        assert_eq!(fraction_units(1, 1, 1), Err(CalcError::Units));
        assert_eq!(fraction_units(12, 0, 2), Err(CalcError::Units));
        assert_eq!(fraction_units(12, 1, 0), Err(CalcError::Units));
    }

    #[test]
    fn base_units_is_exact_and_checked() {
        assert_eq!(base_units(3, 6), Some(18));
        assert_eq!(base_units(0, 6), None);
        assert_eq!(base_units(i32::MAX, 2), None);
    }

    #[test]
    fn stock_in_presentations_floors_also_negatives() {
        assert_eq!(stock_in_presentations(30, 12), 2);
        assert_eq!(stock_in_presentations(11, 12), 0);
        assert_eq!(stock_in_presentations(-1, 12), -1);
        assert_eq!(stock_in_presentations(-12, 12), -1);
    }

    #[test]
    fn price_by_unit_with_adjust_and_rounding() {
        // 1.250,00 por unidad × 12 = 15.000,00 (centésimas: 125000 × 12).
        let rule = PriceRule::Unidad { unit_price: 125_000 };
        assert_eq!(compute_price(rule, 12, 0, 1), Ok(1_500_000));
        // −5 % de ajuste: 1.425.000.
        assert_eq!(compute_price(rule, 12, -500, 1), Ok(1_425_000));
        // +3 % = 1.545.000; redondeado a 5.000,00 (500_000)? paso 50.000.
        assert_eq!(compute_price(rule, 12, 300, 50_000), Ok(1_550_000));
    }

    #[test]
    fn price_by_box_is_proportional_to_the_box() {
        // Caja de 12 a 15.000,00; media caja (6) = 7.500,00.
        let rule = PriceRule::Caja {
            reference_price: 1_500_000,
            reference_units: 12,
        };
        assert_eq!(compute_price(rule, 6, 0, 1), Ok(750_000));
        // Un cuarto (3) con +10 % = 412.500.
        assert_eq!(compute_price(rule, 3, 1_000, 1), Ok(412_500));
    }

    #[test]
    fn rounding_is_half_up_and_single() {
        // 100 × 3 / 2... caja de 4 a 1.001: 3 unidades = 750,75 → 751.
        let rule = PriceRule::Caja {
            reference_price: 1_001,
            reference_units: 4,
        };
        assert_eq!(compute_price(rule, 3, 0, 1), Ok(751));
        assert_eq!(compute_price(rule, 3, 0, 100), Ok(800));
        assert_eq!(compute_price(rule, 2, 0, 1), Ok(501)); // 500,5 sube
    }

    #[test]
    fn manual_price_is_untouched_and_inputs_are_validated() {
        let manual = PriceRule::Manual { price: 123_457 };
        assert_eq!(compute_price(manual, 6, 500, 100), Ok(123_457));
        assert_eq!(
            compute_price(PriceRule::Manual { price: -1 }, 6, 0, 1),
            Err(CalcError::Price)
        );
        assert_eq!(compute_price(manual, 1, 0, 1), Err(CalcError::Units));
        assert_eq!(compute_price(manual, 6, 0, 0), Err(CalcError::Step));
        assert_eq!(compute_price(manual, 6, -9_001, 1), Err(CalcError::Adjust));
        assert_eq!(
            compute_price(
                PriceRule::Unidad { unit_price: MAX_PRICE },
                100_000,
                0,
                1
            ),
            Err(CalcError::Overflow)
        );
    }

    fn sums(lines: &[StoredLine]) -> (i32, i64, i64) {
        (
            lines.iter().map(|l| l.quantity).sum(),
            lines.iter().map(|l| l.unit_price * i64::from(l.quantity)).sum(),
            lines.iter().map(|l| l.discount).sum(),
        )
    }

    #[test]
    fn plain_line_is_unchanged() {
        let lines = split_sale_line(3, 1, 1_000, 500).unwrap();
        assert_eq!(
            lines,
            vec![StoredLine { quantity: 3, unit_price: 1_000, discount: 500, subtotal: 2_500 }]
        );
    }

    #[test]
    fn divisible_presentation_becomes_one_base_line() {
        // 2 medias cajas (6 u) a 7.500,00 = 15.000,00 → 12 u a 1.250,00.
        let lines = split_sale_line(2, 6, 750_000, 0).unwrap();
        assert_eq!(
            lines,
            vec![StoredLine { quantity: 12, unit_price: 125_000, discount: 0, subtotal: 1_500_000 }]
        );
    }

    #[test]
    fn indivisible_price_splits_exactly_in_two_lines() {
        // 1 caja de 12 a 1.000 (10,00): 83 y 84 centésimas.
        let lines = split_sale_line(1, 12, 1_000, 0).unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(sums(&lines), (12, 1_000, 0));
        assert_eq!(lines[0].unit_price + 1, lines[1].unit_price);
    }

    #[test]
    fn discount_is_distributed_without_loss() {
        let lines = split_sale_line(3, 7, 1_001, 1_003).unwrap();
        let (qty, gross, discount) = sums(&lines);
        assert_eq!((qty, gross, discount), (21, 3_003, 1_003));
        assert_eq!(lines.iter().map(|l| l.subtotal).sum::<i64>(), 2_000);
        assert!(split_sale_line(3, 7, 1_001, 3_004).is_err());
    }

    #[test]
    fn every_small_case_conserves_amounts() {
        for units in 2..=13 {
            for qty in 1..=4 {
                for price in [0_i64, 1, 7, 999, 1_000, 12_345] {
                    for discount in [0_i64, 1, 5] {
                        let gross = price * i64::from(qty);
                        if discount > gross {
                            continue;
                        }
                        let lines = split_sale_line(qty, units, price, discount).unwrap();
                        assert_eq!(sums(&lines), (qty * units, gross, discount));
                        assert!(lines.iter().all(|l| l.quantity > 0 && l.subtotal >= 0));
                    }
                }
            }
        }
    }
}
