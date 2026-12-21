//! Reglas puras del escáner: qué archivos son candidatos y cuándo están quietos.

use std::collections::HashMap;

use super::transport::RemoteEntry;
use super::{DIR_JORNADAS, MAX_FILE_BYTES};

/// Nombre de carpeta/archivo de un vendedor, igual que `safeId` en el celular:
/// cada carácter fuera de `A-Za-z0-9._-` pasa a `_`, y también cada grupo de
/// dos o más puntos y un punto inicial. Se usa al publicar por vendedor.
pub fn vendor_folder(worker_id: &str) -> String {
    let chars: Vec<char> = worker_id
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
        .collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let dots = chars[i..].iter().take_while(|c| **c == '.').count();
        if dots >= 2 || (dots == 1 && i == 0) {
            out.push('_');
        } else {
            out.push(chars[i]);
        }
        i += dots.max(1);
    }
    out
}

/// Valida el `vendedor_id` de una carpeta recibida: solo `A-Za-z0-9._-`, sin
/// `..` ni nombres que empiecen por punto (el celular ya sustituyó el resto).
pub fn sanitize_vendor_id(id: &str) -> Option<String> {
    let ok = !id.is_empty()
        // El PC admite IDs de hasta 100 caracteres.
        && id.len() <= 100
        && !id.starts_with('.')
        && !id.contains("..")
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    ok.then(|| id.to_string())
}

/// `jornadas/<vendedor>/<archivo>.json` → (vendedor, archivo).
pub fn parse_candidate(relative_path: &str) -> Option<(String, String)> {
    let mut parts = relative_path.split('/');
    if parts.next()? != DIR_JORNADAS {
        return None;
    }
    let vendor = sanitize_vendor_id(parts.next()?)?;
    let file = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let lower = file.to_lowercase();
    // Solo `.json` exacto: ignora .tmp, .json.crdownload, .json (1).tmp, etc.
    if !lower.ends_with(".json") || file.starts_with('.') || file.starts_with('~') {
        return None;
    }
    // `Perfil_<ID>.json` lo crea el celular al registrarse (nombre + ID): no es una jornada.
    if file.starts_with("Perfil_")
        || file.starts_with("Ubicacion_")
        || file.starts_with("EnVivo_")
    {
        return None;
    }
    Some((vendor, file.to_string()))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    Candidate,
    Ignore,
    TooLarge,
    OnlineOnly,
}

pub fn classify(entry: &RemoteEntry) -> Verdict {
    if parse_candidate(&entry.relative_path).is_none() {
        return Verdict::Ignore;
    }
    if entry.online_only {
        return Verdict::OnlineOnly;
    }
    if entry.size > MAX_FILE_BYTES {
        return Verdict::TooLarge;
    }
    Verdict::Candidate
}

/// Recuerda (tamaño, mtime) del ciclo anterior: un archivo está quieto si no
/// cambió en un ciclo completo.
#[derive(Default)]
pub struct QuietTracker {
    seen: HashMap<String, (u64, i64)>,
}

impl QuietTracker {
    /// Devuelve las entradas estables y actualiza la memoria con las actuales.
    pub fn settle<'a>(&mut self, entries: &'a [RemoteEntry]) -> Vec<&'a RemoteEntry> {
        let stable = entries
            .iter()
            .filter(|e| self.seen.get(&e.relative_path) == Some(&(e.size, e.modified_ms)))
            .collect();
        self.seen = entries
            .iter()
            .map(|e| (e.relative_path.clone(), (e.size, e.modified_ms)))
            .collect();
        stable
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, size: u64, ms: i64) -> RemoteEntry {
        RemoteEntry { relative_path: path.into(), size, modified_ms: ms, online_only: false }
    }

    #[test]
    fn solo_acepta_json_dentro_de_la_carpeta_del_vendedor() {
        assert!(parse_candidate("jornadas/v1/Jornada_v1_2026-12-14_ab12cd34.json").is_some());
        for bad in [
            "jornadas/v1/a.json.tmp", "jornadas/v1/a.json (1).tmp", "jornadas/v1/a.json.crdownload",
            "jornadas/a.json", "jornadas/v1/x/a.json", "inventario/v1/a.json",
            "jornadas/../a.json", "jornadas/v1/.a.json", "jornadas/v1/~a.json",
            "jornadas/V003/Perfil_V003.json",
            "jornadas/V003/Ubicacion_V003.json",
            "jornadas/V003/EnVivo_V003.json",
        ] {
            assert!(parse_candidate(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn sanea_vendedor() {
        assert_eq!(sanitize_vendor_id("juan-01").as_deref(), Some("juan-01"));
        for bad in ["", "..", "a/b", "a\\b", "x..y", ".", "a b", ".oculto"] {
            assert!(sanitize_vendor_id(bad).is_none(), "{bad:?}");
        }
        assert_eq!(vendor_folder("Juan Pérez/1"), "Juan_P_rez_1");
        assert_eq!(vendor_folder("w-1.a_b"), "w-1.a_b");
        // Mismos resultados que las pruebas de `safeId` en el celular.
        assert_eq!(vendor_folder("Iv\u{e1}n \u{d1}"), "Iv_n__");
        assert_eq!(vendor_folder("../x/y"), "__x_y");
        assert_eq!(vendor_folder(".a..b"), "_a_b");
        assert!(sanitize_vendor_id(&"a".repeat(100)).is_some());
        assert!(sanitize_vendor_id(&"a".repeat(101)).is_none());
    }

    #[test]
    fn tope_y_placeholders() {
        assert_eq!(classify(&entry("jornadas/v/a.json", 10, 1)), Verdict::Candidate);
        assert_eq!(classify(&entry("jornadas/v/a.json", MAX_FILE_BYTES + 1, 1)), Verdict::TooLarge);
        let mut e = entry("jornadas/v/a.json", 10, 1);
        e.online_only = true;
        assert_eq!(classify(&e), Verdict::OnlineOnly);
        assert_eq!(classify(&entry("jornadas/v/a.txt", 10, 1)), Verdict::Ignore);
    }

    #[test]
    fn espera_quietud_un_ciclo() {
        let mut t = QuietTracker::default();
        let a = vec![entry("jornadas/v/a.json", 10, 1)];
        assert!(t.settle(&a).is_empty());
        assert_eq!(t.settle(&a).len(), 1);
        let grown = vec![entry("jornadas/v/a.json", 20, 2)];
        assert!(t.settle(&grown).is_empty());
    }
}
