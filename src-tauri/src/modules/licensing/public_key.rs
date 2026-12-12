use sha2::{Digest, Sha256};

pub const LICENSE_PUBLIC_KEY: &str = include_str!("public_key.pem");

/// Huella corta de una clave pública en PEM: SHA-256 del texto sin espacios ni saltos de línea,
/// así no cambia entre Windows (CRLF) y Linux (LF). Sirve para comparar a simple vista la clave
/// del emisor de licencias con la de la aplicación.
pub fn fingerprint(pem: &str) -> String {
    let compact: String = pem.split_whitespace().collect();
    let digest = Sha256::digest(compact.as_bytes());
    digest.iter().take(4).map(|byte| format!("{byte:02x}")).collect()
}

/// Huella de la clave que lleva esta versión de la aplicación.
pub fn app_fingerprint() -> String {
    fingerprint(LICENSE_PUBLIC_KEY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprint_ignores_line_endings() {
        let lf = "-----BEGIN PUBLIC KEY-----\nAAAA\nBBBB\n-----END PUBLIC KEY-----\n";
        let crlf = lf.replace('\n', "\r\n");
        assert_eq!(fingerprint(lf), fingerprint(&crlf));
        assert_eq!(fingerprint(lf).len(), 8);
    }

    #[test]
    fn different_keys_have_different_fingerprints() {
        assert_ne!(fingerprint("clave-a"), fingerprint("clave-b"));
    }

    #[test]
    fn the_bundled_key_has_a_fingerprint() {
        assert_eq!(app_fingerprint().len(), 8);
    }
}
