//! Cantidades fraccionarias (venta «Caja»): enteros en milésimas, nunca flotantes.
//!
//! - `qty_milli` = cantidad × 1000 (1 unidad = 1000). Máximo 3 decimales.
//! - El importe de una línea se calcula en `i128` y se redondea UNA vez (mitad hacia
//!   afuera de cero) al paso de la moneda. Una cantidad entera NO se redondea.
//! - Réplica exacta en el celular: `src/utils/quantity.ts`. Ambas leen
//!   `tests/data/cross/fraccion/vectores.json` (idéntico byte a byte).

use super::money::round_ratio_to_currency;

pub const QTY_SCALE: i64 = 1000;
/// 100 000 unidades por línea.
pub const QTY_MAX_MILLI: i64 = 100_000_000;
pub const QTY_MAX_DECIMALS: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QtyError {
    Vacio,
    CaracterInvalido,
    DosSeparadores,
    MasDe3Decimales,
    CantidadCero,
    FueraDeRango,
    SoloEnteros,
    ImporteCero,
    DescuentoExcede,
    SuperaLoVendido { quedan_milli: i64 },
    Desbordamiento,
}

impl QtyError {
    /// Código estable, igual en Rust y TS (lo usan los vectores).
    pub fn code(&self) -> &'static str {
        match self {
            QtyError::Vacio => "vacio",
            QtyError::CaracterInvalido => "caracter_invalido",
            QtyError::DosSeparadores => "dos_separadores",
            QtyError::MasDe3Decimales => "mas_de_3_decimales",
            QtyError::CantidadCero => "cantidad_cero",
            QtyError::FueraDeRango => "fuera_de_rango",
            QtyError::SoloEnteros => "solo_enteros",
            QtyError::ImporteCero => "importe_cero",
            QtyError::DescuentoExcede => "descuento_excede",
            QtyError::SuperaLoVendido { .. } => "supera_lo_vendido",
            QtyError::Desbordamiento => "desbordamiento",
        }
    }
}

/// Texto del vendedor → milésimas. Acepta coma o punto (un solo separador), sin
/// signo, sin espacios internos, sin notación científica. «1.000» = 1 unidad.
/// Más de 3 decimales significativos se RECHAZAN (los ceros sobrantes se aceptan).
/// Si `fractional` es false solo se aceptan valores enteros.
pub fn parse_qty(text: &str, fractional: bool) -> Result<i64, QtyError> {
    let text = text.trim();
    if text.is_empty() {
        return Err(QtyError::Vacio);
    }
    if !text
        .chars()
        .all(|c| c.is_ascii_digit() || c == ',' || c == '.')
    {
        return Err(QtyError::CaracterInvalido);
    }
    let separators = text.chars().filter(|c| *c == ',' || *c == '.').count();
    if separators > 1 {
        return Err(QtyError::DosSeparadores);
    }
    let (whole, frac) = match text.find([',', '.']) {
        Some(index) => (&text[..index], &text[index + 1..]),
        None => (text, ""),
    };
    if whole.is_empty() && frac.is_empty() {
        return Err(QtyError::CaracterInvalido);
    }
    let frac = frac.trim_end_matches('0');
    if frac.len() > QTY_MAX_DECIMALS {
        return Err(QtyError::MasDe3Decimales);
    }
    let whole = whole.trim_start_matches('0');
    if whole.len() > 9 {
        return Err(QtyError::FueraDeRango);
    }
    let whole_value: i64 = if whole.is_empty() {
        0
    } else {
        whole.parse().map_err(|_| QtyError::FueraDeRango)?
    };
    let mut frac_value: i64 = if frac.is_empty() {
        0
    } else {
        frac.parse().map_err(|_| QtyError::CaracterInvalido)?
    };
    for _ in frac.len()..QTY_MAX_DECIMALS {
        frac_value *= 10;
    }
    let milli = whole_value * QTY_SCALE + frac_value;
    if milli == 0 {
        return Err(QtyError::CantidadCero);
    }
    if milli > QTY_MAX_MILLI {
        return Err(QtyError::FueraDeRango);
    }
    if !fractional && milli % QTY_SCALE != 0 {
        return Err(QtyError::SoloEnteros);
    }
    Ok(milli)
}

/// Milésimas → texto canónico: «3», «0,125», «2,5», «-0,001» (coma, sin ceros finales).
/// Nunca glifos (CSV, ticket, JSON).
pub fn format_qty(milli: i64) -> String {
    let sign = if milli < 0 { "-" } else { "" };
    let abs = milli.unsigned_abs();
    let whole = abs / QTY_SCALE as u64;
    let frac = abs % QTY_SCALE as u64;
    if frac == 0 {
        return format!("{sign}{whole}");
    }
    let frac = format!("{frac:03}");
    format!("{sign}{whole},{}", frac.trim_end_matches('0'))
}

/// Importe bruto de una línea en centésimas. Cantidad entera: `precio × unidades`
/// exacto (sin redondeo). Fraccionaria: `precio × milli / 1000` en `i128`, redondeado
/// una vez al paso de la moneda. `None` si precio < 0, cantidad fuera de 1..=MAX o
/// desborda i64.
pub fn line_amount(unit_price: i64, qty_milli: i64, decimals: u8) -> Option<i64> {
    if unit_price < 0 || qty_milli <= 0 || qty_milli > QTY_MAX_MILLI {
        return None;
    }
    if qty_milli % QTY_SCALE == 0 {
        return unit_price.checked_mul(qty_milli / QTY_SCALE);
    }
    let product = unit_price as i128 * qty_milli as i128;
    if product / QTY_SCALE as i128 + 1 > i64::MAX as i128 {
        return None;
    }
    Some(round_ratio_to_currency(
        product,
        QTY_SCALE as i128,
        decimals,
    ))
}

/// Como `line_amount` pero rechaza lo que cuesta menos que la unidad mínima de la
/// moneda (precio > 0 e importe redondeado a 0).
pub fn line_amount_checked(unit_price: i64, qty_milli: i64, decimals: u8) -> Result<i64, QtyError> {
    let amount = line_amount(unit_price, qty_milli, decimals).ok_or(QtyError::Desbordamiento)?;
    if unit_price > 0 && amount == 0 {
        return Err(QtyError::ImporteCero);
    }
    Ok(amount)
}

/// Neto de línea: `0 <= descuento <= bruto`.
pub fn net_amount(gross: i64, discount: i64) -> Result<i64, QtyError> {
    if discount < 0 || discount > gross {
        return Err(QtyError::DescuentoExcede);
    }
    Ok(gross - discount)
}

/// `redondeo(total × parte / todo)` al paso de la moneda (valor acumulado de
/// devoluciones: cada devolución vale `f(ya+ahora) − f(ya)`).
pub fn prorate_amount(total: i64, part_milli: i64, whole_milli: i64, decimals: u8) -> Option<i64> {
    if total < 0 || part_milli < 0 || whole_milli <= 0 || part_milli > whole_milli {
        return None;
    }
    Some(round_ratio_to_currency(
        total as i128 * part_milli as i128,
        whole_milli as i128,
        decimals,
    ))
}

/// Valor de devolver `now_milli` habiendo devuelto ya `already_milli` de `sold_milli`.
pub fn return_value(
    net: i64,
    sold_milli: i64,
    already_milli: i64,
    now_milli: i64,
    decimals: u8,
) -> Result<i64, QtyError> {
    let remaining = sold_milli - already_milli;
    if now_milli <= 0 {
        return Err(QtyError::CantidadCero);
    }
    if now_milli > remaining {
        return Err(QtyError::SuperaLoVendido {
            quedan_milli: remaining.max(0),
        });
    }
    let after = prorate_amount(net, already_milli + now_milli, sold_milli, decimals)
        .ok_or(QtyError::Desbordamiento)?;
    let before =
        prorate_amount(net, already_milli, sold_milli, decimals).ok_or(QtyError::Desbordamiento)?;
    Ok(after - before)
}

/// Milésimas que consume vender `qty_milli` presentaciones de `units` unidades.
pub fn presentation_consumed_milli(qty_milli: i64, units: i64) -> Option<i64> {
    if units <= 0 {
        return None;
    }
    qty_milli.checked_mul(units)
}

/// Presentaciones enteras que caben en el stock (nunca negativo).
pub fn boxes_available(stock_milli: i64, units: i64) -> i64 {
    if units <= 0 || stock_milli <= 0 {
        return 0;
    }
    stock_milli / (units * QTY_SCALE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::sales::repository::allocate_proportionally;
    use crate::types::money::tax_included_in;
    use serde_json::Value;

    fn vectors() -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/data/cross/fraccion/vectores.json");
        serde_json::from_str(&std::fs::read_to_string(path).expect("vectores.json"))
            .expect("json válido")
    }

    fn s<'a>(v: &'a Value, k: &str) -> &'a str {
        v[k].as_str().unwrap_or_else(|| panic!("falta {k} en {v}"))
    }
    fn n(v: &Value, k: &str) -> i64 {
        v[k].as_i64().unwrap_or_else(|| panic!("falta {k} en {v}"))
    }
    fn dec(v: &Value) -> u8 {
        n(v, "decimals") as u8
    }
    fn err_of<T: std::fmt::Debug>(r: Result<T, QtyError>) -> String {
        r.expect_err("debía fallar").code().to_string()
    }

    fn run_sub(id: &str, sub: &Value) {
        let ctx = format!("caso {id}: {sub}");
        match s(sub, "tipo") {
            "parse" => {
                let caja = sub["caja"].as_bool().unwrap();
                let r = parse_qty(s(sub, "texto"), caja);
                match sub.get("error") {
                    Some(e) => assert_eq!(err_of(r), e.as_str().unwrap(), "{ctx}"),
                    None => {
                        let m = r.unwrap_or_else(|e| panic!("{ctx}: {e:?}"));
                        assert_eq!(m, n(sub, "qty_milli"), "{ctx}");
                        if let Some(f) = sub.get("formato") {
                            assert_eq!(format_qty(m), f.as_str().unwrap(), "{ctx}");
                        }
                    }
                }
            }
            "linea" => {
                let caja = sub["caja"].as_bool().unwrap();
                let milli = parse_qty(s(sub, "texto_cantidad"), caja).expect(&ctx);
                assert_eq!(milli, n(sub, "qty_milli"), "{ctx}");
                let r = line_amount_checked(n(sub, "precio_centimas"), milli, dec(sub));
                match sub.get("error") {
                    Some(e) => assert_eq!(err_of(r), e.as_str().unwrap(), "{ctx}"),
                    None => assert_eq!(r.expect(&ctx), n(sub, "importe_centimas"), "{ctx}"),
                }
            }
            "suma_lineas" => {
                let mut total = 0;
                let mut amounts = vec![];
                for l in sub["lineas"].as_array().unwrap() {
                    let m = parse_qty(s(l, "texto_cantidad"), true).expect(&ctx);
                    let a = line_amount_checked(n(l, "precio_centimas"), m, dec(sub)).expect(&ctx);
                    amounts.push(a);
                    total += a;
                }
                let expected: Vec<i64> = sub["importes_centimas"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_i64().unwrap())
                    .collect();
                assert_eq!(amounts, expected, "{ctx}");
                assert_eq!(total, n(sub, "total_centimas"), "{ctx}");
                if let Some(eq) = sub.get("equivalente_entero_centimas") {
                    assert_eq!(total, eq.as_i64().unwrap(), "{ctx}");
                }
                if let Some(pc) = sub.get("solo_pc") {
                    if let Some(bps) = pc.get("iva_bps") {
                        let iva = tax_included_in(total, bps.as_i64().unwrap() as i32, dec(sub));
                        assert_eq!(iva, n(pc, "iva_centimas"), "{ctx}");
                        let step = 100;
                        let split: Vec<i64> = allocate_proportionally(iva / step, &amounts)
                            .iter()
                            .map(|x| x * step)
                            .collect();
                        let want: Vec<i64> = pc["reparto_iva_centimas"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|x| x.as_i64().unwrap())
                            .collect();
                        assert_eq!(split, want, "{ctx}");
                    }
                    if let Some(d) = pc.get("descuento_global_centimas") {
                        let d = d.as_i64().unwrap();
                        let split = allocate_proportionally(d, &amounts);
                        let want: Vec<i64> = pc["reparto_descuento_centimas"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|x| x.as_i64().unwrap())
                            .collect();
                        assert_eq!(split, want, "{ctx}");
                        assert_eq!(split.iter().sum::<i64>(), d, "{ctx}");
                        assert_eq!(total - d, n(pc, "total_neto_centimas"), "{ctx}");
                    }
                }
            }
            "pagos" => {
                let sum: i64 = sub["pagos_centimas"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_i64().unwrap())
                    .sum();
                assert_eq!(
                    sum == n(sub, "total_centimas"),
                    sub["cuadra"].as_bool().unwrap(),
                    "{ctx}"
                );
            }
            "descuento" => {
                let m = parse_qty(s(sub, "texto_cantidad"), true).expect(&ctx);
                let gross =
                    line_amount_checked(n(sub, "precio_centimas"), m, dec(sub)).expect(&ctx);
                let r = net_amount(gross, n(sub, "descuento_centimas"));
                match sub.get("error") {
                    Some(e) => assert_eq!(err_of(r), e.as_str().unwrap(), "{ctx}"),
                    None => assert_eq!(r.expect(&ctx), n(sub, "neto_centimas"), "{ctx}"),
                }
            }
            "edicion" => {
                let p = n(sub, "precio_centimas");
                let a = parse_qty(s(sub, "antes"), true).expect(&ctx);
                let d = parse_qty(s(sub, "despues"), true).expect(&ctx);
                let ia = line_amount_checked(p, a, dec(sub)).expect(&ctx);
                let id_ = line_amount_checked(p, d, dec(sub)).expect(&ctx);
                assert_eq!(ia, n(sub, "importe_antes_centimas"), "{ctx}");
                assert_eq!(id_, n(sub, "importe_despues_centimas"), "{ctx}");
                assert_eq!(id_ - ia, n(sub, "delta_importe_centimas"), "{ctx}");
                assert_eq!(-(d - a), n(sub, "delta_stock_milli"), "{ctx}");
            }
            "devolucion" => {
                let net = n(sub, "neto_centimas");
                let sold = n(sub, "vendido_milli");
                let mut already = 0;
                let mut values = vec![];
                let rets: Vec<i64> = sub["devoluciones_milli"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_i64().unwrap())
                    .collect();
                let want: Vec<i64> = sub["valores_centimas"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_i64().unwrap())
                    .collect();
                for (i, now) in rets.iter().enumerate() {
                    let r = return_value(net, sold, already, *now, dec(sub));
                    if i < want.len() {
                        values.push(r.expect(&ctx));
                        already += now;
                    } else {
                        let e = r.expect_err(&ctx);
                        assert_eq!(e.code(), s(sub, "error"), "{ctx}");
                        assert_eq!(
                            e,
                            QtyError::SuperaLoVendido {
                                quedan_milli: n(sub, "quedan_milli")
                            },
                            "{ctx}"
                        );
                    }
                }
                assert_eq!(values, want, "{ctx}");
                if let Some(sum) = sub.get("suma_centimas") {
                    assert_eq!(values.iter().sum::<i64>(), sum.as_i64().unwrap(), "{ctx}");
                }
            }
            "prorrata" => {
                let r = prorate_amount(
                    n(sub, "total_centimas"),
                    n(sub, "parte_milli"),
                    n(sub, "todo_milli"),
                    dec(sub),
                );
                assert_eq!(r, Some(n(sub, "esperado_centimas")), "{ctx}");
            }
            "stock" => {
                let mut stock = parse_qty(s(sub, "inicial"), true).expect(&ctx);
                let mut saldos = vec![];
                for op in sub["ops"].as_array().unwrap() {
                    let m = parse_qty(s(op, "texto"), true).expect(&ctx);
                    match s(op, "op") {
                        "venta" => stock -= m,
                        "entrada" => stock += m,
                        o => panic!("op desconocida {o}"),
                    }
                    saldos.push(stock);
                }
                let want: Vec<i64> = sub["saldos_milli"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_i64().unwrap())
                    .collect();
                assert_eq!(saldos, want, "{ctx}");
                let fmt: Vec<String> = saldos.iter().map(|m| format_qty(*m)).collect();
                let want_fmt: Vec<&str> = sub["saldos_formato"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|x| x.as_str().unwrap())
                    .collect();
                assert_eq!(fmt, want_fmt, "{ctx}");
            }
            "fusion" => {
                let p = n(sub, "precio_centimas");
                let ms: Vec<i64> = sub["textos"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| parse_qty(t.as_str().unwrap(), true).expect(&ctx))
                    .collect();
                let merged: i64 = ms.iter().sum();
                assert_eq!(merged, n(sub, "fusionado_milli"), "{ctx}");
                assert_eq!(
                    line_amount(p, merged, dec(sub)),
                    Some(n(sub, "fusionado_importe_centimas")),
                    "{ctx}"
                );
                let separate: i64 = ms
                    .iter()
                    .map(|m| line_amount(p, *m, dec(sub)).unwrap())
                    .sum();
                assert_eq!(separate, n(sub, "sin_fusionar_total_centimas"), "{ctx}");
            }
            "presentacion" => {
                let stock = parse_qty(s(sub, "stock_inicial"), true).expect(&ctx);
                let qty = parse_qty(s(sub, "cantidad"), true).expect(&ctx);
                let units = n(sub, "unidades");
                let consumed = presentation_consumed_milli(qty, units).unwrap();
                assert_eq!(consumed, n(sub, "consumido_milli"), "{ctx}");
                assert_eq!(stock - consumed, n(sub, "stock_final_milli"), "{ctx}");
                assert_eq!(
                    boxes_available(stock - consumed, units),
                    n(sub, "cajas_visibles"),
                    "{ctx}"
                );
            }
            "margen" => {
                let m = parse_qty(s(sub, "texto_cantidad"), true).expect(&ctx);
                let venta =
                    line_amount_checked(n(sub, "precio_centimas"), m, dec(sub)).expect(&ctx);
                let costo = line_amount_checked(n(sub, "costo_centimas"), m, dec(sub)).expect(&ctx);
                assert_eq!(venta, n(sub, "venta_centimas"), "{ctx}");
                assert_eq!(costo, n(sub, "costo_total_centimas"), "{ctx}");
                assert_eq!(venta - costo, n(sub, "margen_centimas"), "{ctx}");
            }
            "contrato" => {
                assert!(
                    !s(sub, "paso").is_empty() && !s(sub, "nota").is_empty(),
                    "{ctx}"
                );
            }
            t => panic!("tipo de subcaso desconocido: {t}"),
        }
    }

    #[test]
    fn vectores_compartidos_34_casos() {
        let doc = vectors();
        assert_eq!(n(&doc, "escala"), QTY_SCALE);
        assert_eq!(n(&doc, "max_milli"), QTY_MAX_MILLI);
        let casos = doc["casos"].as_array().unwrap();
        let ids: Vec<&str> = casos.iter().map(|c| c["id"].as_str().unwrap()).collect();
        let expected: Vec<String> = ('A'..='Z')
            .map(|c| c.to_string())
            .chain(('A'..='H').map(|c| format!("A{c}")))
            .collect();
        assert_eq!(ids, expected.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(casos.len(), 34);
        let mut subs = 0;
        for caso in casos {
            let id = caso["id"].as_str().unwrap();
            let list = caso["subcasos"].as_array().unwrap();
            assert!(!list.is_empty(), "caso {id} sin subcasos");
            for sub in list {
                run_sub(id, sub);
                subs += 1;
            }
        }
        assert!(subs >= 80, "subcasos ejecutados: {subs}");
    }

    #[test]
    fn parse_basico() {
        assert_eq!(parse_qty("0,5", true), Ok(500));
        assert_eq!(parse_qty("12", false), Ok(12_000));
        assert_eq!(parse_qty("0,5", false), Err(QtyError::SoloEnteros));
        assert_eq!(parse_qty("100000,001", true), Err(QtyError::FueraDeRango));
        assert_eq!(parse_qty("0,0001", true), Err(QtyError::MasDe3Decimales));
    }

    #[test]
    fn propiedad_parse_format_roundtrip() {
        // Todas las milésimas de 1 a 20 000 y una malla hasta el máximo.
        let mut values: Vec<i64> = (1..=20_000).collect();
        values.extend((0..=1000).map(|i| QTY_MAX_MILLI - i));
        values.extend([1_000, 99_999_999, 100_000_000, 12_345_678]);
        for m in values {
            assert_eq!(parse_qty(&format_qty(m), true), Ok(m), "milli {m}");
            // también con punto como separador
            assert_eq!(
                parse_qty(&format_qty(m).replace(',', "."), true),
                Ok(m),
                "milli {m}"
            );
        }
        assert_eq!(format_qty(0), "0");
        assert_eq!(format_qty(-1), "-0,001");
        assert_eq!(format_qty(-1500), "-1,5");
        assert_eq!(format_qty(1000), "1");
    }

    #[test]
    fn linea_entera_no_se_redondea_y_fraccion_es_half_away() {
        // entero: exacto aunque el precio no sea múltiplo del paso
        assert_eq!(line_amount(333, 2000, 0), Some(666));
        assert_eq!(line_amount(0, 500, 0), Some(0));
        assert_eq!(line_amount_checked(0, 1, 0), Ok(0)); // cortesía permitida
                                                         // fracción: mitad hacia afuera
        assert_eq!(line_amount(1000, 50, 0), Some(100));
        assert_eq!(line_amount(1000, 49, 0), Some(0));
        assert_eq!(line_amount(150, 500, 2), Some(75));
        assert_eq!(line_amount(151, 500, 2), Some(76)); // 75,5 -> 76
                                                        // entradas inválidas
        assert_eq!(line_amount(-1, 500, 0), None);
        assert_eq!(line_amount(100, 0, 0), None);
        assert_eq!(line_amount(100, QTY_MAX_MILLI + 1, 0), None);
        assert_eq!(line_amount(i64::MAX, 2000, 0), None);
        assert_eq!(line_amount(i64::MAX, 1500, 0), None);
    }

    #[test]
    fn linea_grande_usa_i128() {
        // precio × milli ≈ 10^17 (excede 2^53) y no desborda i64
        let price = 999_999_999_i64;
        let milli = 99_999_999_i64;
        let exact = price as i128 * milli as i128;
        let expected = ((exact + 50_000) / 100_000) * 100; // /1000 y al paso de 100, mitad arriba
        assert_eq!(line_amount(price, milli, 0), Some(expected as i64));
    }

    #[test]
    fn suma_de_milesimas_es_exacta() {
        // 0,1 + 0,2 == 0,3 y mil sumas de 0,001 == 1
        assert_eq!(
            parse_qty("0,1", true).unwrap() + parse_qty("0,2", true).unwrap(),
            parse_qty("0,3", true).unwrap()
        );
        assert_eq!((0..1000).map(|_| 1).sum::<i64>(), QTY_SCALE);
    }

    #[test]
    fn devolucion_acumulada_suma_el_neto() {
        // cualquier partición de la cantidad devuelve exactamente el neto
        let net = 166_700;
        let sold = 3_000;
        let mut already = 0;
        let mut sum = 0;
        for now in [1, 7, 333, 999, 1, 1659] {
            sum += return_value(net, sold, already, now, 0).unwrap();
            already += now;
        }
        assert_eq!(already, sold);
        assert_eq!(sum, net);
        assert_eq!(
            return_value(net, sold, already, 1, 0),
            Err(QtyError::SuperaLoVendido { quedan_milli: 0 })
        );
        assert_eq!(
            return_value(net, sold, 0, 0, 0),
            Err(QtyError::CantidadCero)
        );
    }

    #[test]
    fn presentaciones() {
        assert_eq!(presentation_consumed_milli(2000, 6), Some(12_000));
        assert_eq!(presentation_consumed_milli(1, 0), None);
        assert_eq!(boxes_available(6000, 6), 1);
        assert_eq!(boxes_available(5999, 6), 0);
        assert_eq!(boxes_available(-5, 6), 0);
    }
}
