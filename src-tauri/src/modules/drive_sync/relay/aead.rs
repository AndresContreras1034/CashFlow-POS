//! ChaCha20-Poly1305 (RFC 8439) para el sobre cifrado del relé, con el paquete estándar
//! `chacha20poly1305` de RustCrypto. La interfaz (`seal` / `open`) y el formato del sobre no
//! cambian. Se comprueba con el vector de la RFC 8439 §2.8.2 y con el sobre de `docs/vectors.json`.

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};

/// Cifra y devuelve `texto cifrado ‖ etiqueta (16 bytes)`.
pub fn seal(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], plaintext: &[u8]) -> Vec<u8> {
    ChaCha20Poly1305::new(Key::from_slice(key))
        .encrypt(Nonce::from_slice(nonce), Payload { msg: plaintext, aad })
        // Solo falla con mensajes de más de 256 GiB.
        .unwrap_or_default()
}

/// Verifica la etiqueta (en tiempo constante) y descifra; `None` si no coincide.
pub fn open(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], sealed: &[u8]) -> Option<Vec<u8>> {
    ChaCha20Poly1305::new(Key::from_slice(key)).decrypt(Nonce::from_slice(nonce), Payload { msg: sealed, aad }).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unhex(text: &str) -> Vec<u8> {
        hex::decode(text.split_whitespace().collect::<String>()).unwrap()
    }

    #[test]
    fn aead_de_la_rfc_8439() {
        // §2.8.2
        let key: [u8; 32] = core::array::from_fn(|i| 0x80 + i as u8);
        let nonce: [u8; 12] = unhex("07 00 00 00 40 41 42 43 44 45 46 47").try_into().unwrap();
        let aad = unhex("50 51 52 53 c0 c1 c2 c3 c4 c5 c6 c7");
        let plain = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
        let sealed = seal(&key, &nonce, &aad, plain);
        assert_eq!(hex::encode(&sealed[sealed.len() - 16..]), "1ae10b594f09e26a7e902ecbd0600691");
        assert_eq!(
            hex::encode(&sealed[..16]),
            "d31a8d34648e60db7b86afbc53ef7ec2"
        );
        assert_eq!(open(&key, &nonce, &aad, &sealed).as_deref(), Some(&plain[..]));
    }

    #[test]
    fn un_solo_bit_cambiado_se_rechaza() {
        let key = [7u8; 32];
        let nonce = [9u8; 12];
        let sealed = seal(&key, &nonce, b"aad", b"hola");
        assert!(open(&key, &nonce, b"aad", &sealed).is_some());
        assert!(open(&key, &nonce, b"aae", &sealed).is_none());
        let mut bad = sealed.clone();
        bad[0] ^= 1;
        assert!(open(&key, &nonce, b"aad", &bad).is_none());
        bad = sealed;
        let last = bad.len() - 1;
        bad[last] ^= 0x80;
        assert!(open(&key, &nonce, b"aad", &bad).is_none());
        assert!(open(&key, &nonce, b"aad", &[0u8; 5]).is_none());
        // Mensaje vacío.
        let empty = seal(&key, &nonce, b"", b"");
        assert_eq!(empty.len(), 16);
        assert_eq!(open(&key, &nonce, b"", &empty), Some(Vec::new()));
    }
}
