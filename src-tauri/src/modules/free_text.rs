//! Texto libre que llega del celular (notas, observaciones, nombres de tienda).
//!
//! Regla (D-01): un texto libre NUNCA rechaza una venta, un fiado, una edición ni un informe. Se SANEA:
//! `<` → `‹`, `>` → `›`, se quitan los caracteres de control (salvo salto de línea y tabulador), se recortan los
//! espacios y, si excede el tope, se corta. Los identificadores y las fechas no son texto libre: siguen validándose.

/// Sustituye `<`/`>` y quita los caracteres de control (menos `\n` y `\t`). No recorta ni corta.
pub fn sanitize(value: &str) -> String {
    value
        .chars()
        .filter_map(|c| match c {
            '<' => Some('‹'),
            '>' => Some('›'),
            '\n' | '\t' => Some(c),
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

/// Saneado + recortado + cortado a `max` caracteres. `None` si queda vacío.
pub fn clean(value: &str, max: usize) -> Option<String> {
    let text = sanitize(value);
    let text = text.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.chars().take(max).collect::<String>().trim_end().to_string())
    }
}

/// Quita U+0000 de todos los textos (y nombres de campo) de un JSON: PostgreSQL no puede guardarlo en JSONB.
pub fn strip_nul(value: &mut serde_json::Value) {
    use serde_json::Value;
    match value {
        Value::String(text) if text.contains('\u{0}') => *text = text.replace('\u{0}', ""),
        Value::Array(items) => items.iter_mut().for_each(strip_nul),
        Value::Object(map) => {
            if map.keys().any(|key| key.contains('\u{0}')) {
                let old = std::mem::take(map);
                for (key, mut item) in old {
                    strip_nul(&mut item);
                    map.insert(key.replace('\u{0}', ""), item);
                }
            } else {
                map.values_mut().for_each(strip_nul);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_angle_brackets_and_drops_control_characters() {
        assert_eq!(sanitize("a <b> c\u{0}\u{7}d\ne\tf"), "a ‹b› cd\ne\tf");
    }

    #[test]
    fn strip_nul_cleans_nested_texts_and_keys() {
        let mut value = serde_json::json!({ "a\u{0}b": ["x\u{0}y", { "n": "ok" }], "k": 3 });
        strip_nul(&mut value);
        assert_eq!(value, serde_json::json!({ "ab": ["xy", { "n": "ok" }], "k": 3 }));
    }

    #[test]
    fn clean_trims_truncates_and_returns_none_when_empty() {
        assert_eq!(clean("  <x>  ", 10).as_deref(), Some("‹x›"));
        assert_eq!(clean("abcdef", 3).as_deref(), Some("abc"));
        assert_eq!(clean(" \u{1} ", 3), None);
    }
}
