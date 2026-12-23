//! Cálculo del valor devuelto. Aritmética entera exacta (i128), sin flotantes.
//!
//! Una venta guarda por cada ítem `subtotal` (bruto menos descuento de la
//! línea) e `tax` (IVA ya repartido sobre el total). El descuento global no se
//! guarda por ítem: se reconstruye con el MISMO reparto proporcional que usa la
//! venta (`allocate_proportionally`), así que lo devuelto coincide con lo cobrado.
//!
//! Varias devoluciones parciales de una línea se calculan de forma ACUMULADA:
//! el valor de devolver `k` de `Q` unidades es `f(k) = redondeo(total·k/Q)` y
//! cada devolución vale `f(ya + ahora) − f(ya)`. Así la suma de todas las
//! devoluciones nunca se desvía por redondeos y devolver todo cuesta
//! exactamente lo que se cobró.

use crate::modules::sales::repository::allocate_proportionally;

/// Valor neto cobrado por línea (después del descuento global, IVA incluido).
/// `lines`: `(descuento de la línea, subtotal de la línea)`. `None` si los
/// datos de la venta son incoherentes (el descuento total no cubre las líneas).
pub fn net_per_line(sale_discount: i64, lines: &[(i64, i64)]) -> Option<Vec<i64>> {
    let line_discounts: i64 = lines.iter().map(|(discount, _)| *discount).sum();
    let global = sale_discount.checked_sub(line_discounts)?;
    if global < 0 {
        return None;
    }
    let subtotals: Vec<i64> = lines.iter().map(|(_, subtotal)| *subtotal).collect();
    let shares = allocate_proportionally(global, &subtotals);
    Some(
        subtotals
            .iter()
            .zip(shares)
            .map(|(subtotal, share)| subtotal - share)
            .collect(),
    )
}

/// `f(k)`: parte de `total` que corresponde a `k` de `q` unidades, redondeada
/// (mitad hacia arriba) al paso de la moneda. `f(0) = 0` y `f(q) = total`.
pub fn cumulative_share(total: i64, k: i64, q: i64, currency_decimals: u8) -> i64 {
    if total <= 0 || k <= 0 || q <= 0 {
        return 0;
    }
    if k >= q {
        return total;
    }
    let step = 10_i128.pow(2 - u32::from(currency_decimals.min(2)));
    let numerator = i128::from(total) * i128::from(k);
    let unit = i128::from(q) * step;
    let rounded = (numerator + unit / 2) / unit * step;
    rounded.min(i128::from(total)) as i64
}

/// Valor e IVA de devolver `quantity` unidades de una línea de `sold`, de las
/// que ya se devolvieron `already`. El IVA nunca supera el valor.
pub fn return_amounts(
    net: i64,
    tax: i64,
    sold: i32,
    already: i32,
    quantity: i32,
    currency_decimals: u8,
) -> (i64, i64) {
    let scale = crate::types::quantity::QTY_SCALE;
    return_amounts_milli(
        net,
        tax,
        i64::from(sold) * scale,
        i64::from(already) * scale,
        i64::from(quantity) * scale,
        currency_decimals,
    )
}

/// Igual que `return_amounts`, con las cantidades en milésimas (líneas fraccionarias):
/// `f(k)` es el mismo acumulado exacto, así que la suma de las partes es exactamente el todo.
pub fn return_amounts_milli(
    net: i64,
    tax: i64,
    sold_milli: i64,
    already_milli: i64,
    now_milli: i64,
    currency_decimals: u8,
) -> (i64, i64) {
    let q = sold_milli;
    let before = already_milli;
    let after = before + now_milli;
    let value = cumulative_share(net, after, q, currency_decimals)
        - cumulative_share(net, before, q, currency_decimals);
    let tax_part = cumulative_share(tax, after, q, currency_decimals)
        - cumulative_share(tax, before, q, currency_decimals);
    (value, tax_part.min(value))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sin_descuento_global_el_neto_es_el_subtotal() {
        assert_eq!(
            net_per_line(500, &[(500, 2000), (0, 1000)]),
            Some(vec![2000, 1000])
        );
    }

    #[test]
    fn el_descuento_global_se_reparte_como_en_la_venta() {
        // Venta: líneas 3 x 3333 (sin descuento) y 1 x 1 (cent); descuento global 100.
        let net = net_per_line(100, &[(0, 9999), (0, 1)]).unwrap();
        assert_eq!(net.iter().sum::<i64>(), 9999 + 1 - 100);
        assert_eq!(net, vec![9899, 1]);
    }

    #[test]
    fn descuento_incoherente_se_rechaza() {
        assert_eq!(net_per_line(100, &[(500, 2000)]), None);
    }

    #[test]
    fn partes_fraccionarias_con_descuento_e_iva_suman_exactamente_el_total() {
        // Venta: 0,75 u. de $3.333 con descuento de línea y global, IVA ya repartido en la línea.
        let sold_milli = 750;
        let lines = [(5_000_i64, 245_000_i64), (0, 10_000)]; // (descuento de línea, subtotal)
        let net = net_per_line(7_000, &lines).unwrap();
        let tax = 38_900_i64;
        for decimals in 0..=2u8 {
            for first in 1..sold_milli {
                for second in 1..(sold_milli - first) {
                    let rest = sold_milli - first - second;
                    let (v1, t1) = return_amounts_milli(net[0], tax, sold_milli, 0, first, decimals);
                    let (v2, t2) = return_amounts_milli(net[0], tax, sold_milli, first, second, decimals);
                    let (v3, t3) = return_amounts_milli(net[0], tax, sold_milli, first + second, rest, decimals);
                    assert_eq!(v1 + v2 + v3, net[0], "valor: {first}+{second}+{rest} (dec {decimals})");
                    assert_eq!(t1 + t2 + t3, tax.min(net[0]), "IVA: {first}+{second}+{rest}");
                    assert!(t1 <= v1 && t2 <= v2 && t3 <= v3);
                }
            }
        }
    }

    #[test]
    fn devolver_todo_vale_exactamente_lo_cobrado() {
        for decimals in 0..=2u8 {
            assert_eq!(cumulative_share(100_000, 7, 7, decimals), 100_000);
            assert_eq!(cumulative_share(100_000, 0, 7, decimals), 0);
        }
    }

    #[test]
    fn devoluciones_parciales_suman_el_total_sin_deriva() {
        // 3 unidades por 10.000 (100,00): 1 + 1 + 1 suma exactamente 10.000.
        for decimals in 0..=2u8 {
            let (mut value, mut tax) = (0, 0);
            for already in 0..3 {
                let (v, t) = return_amounts(10_000, 1_597, 3, already, 1, decimals);
                value += v;
                tax += t;
            }
            assert_eq!(value, 10_000, "decimales {decimals}");
            assert_eq!(tax, 1_597, "decimales {decimals}");
        }
    }

    #[test]
    fn el_redondeo_respeta_el_paso_de_la_moneda() {
        // Sin decimales (paso 100): 1 de 3 sobre 10.000 → 3.333,33 → 3.300.
        assert_eq!(cumulative_share(10_000, 1, 3, 0), 3_300);
        assert_eq!(cumulative_share(10_000, 2, 3, 0), 6_700);
        // Con 2 decimales (paso 1 centésima).
        assert_eq!(cumulative_share(10_000, 1, 3, 2), 3_333);
        assert_eq!(cumulative_share(10_000, 2, 3, 2), 6_667);
    }

    #[test]
    fn el_iva_no_supera_el_valor() {
        let (value, tax) = return_amounts(100, 100, 3, 0, 1, 2);
        assert!(tax <= value);
    }

    #[test]
    fn importes_enormes_no_desbordan() {
        let big = i64::MAX / 4;
        let half = cumulative_share(big, 1_000, 2_000, 2);
        assert!((half - big / 2).abs() <= 1);
    }
}
