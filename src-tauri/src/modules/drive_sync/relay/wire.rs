//! Firma de peticiones del relé (CONTRATO §2): cadena canónica EXACTA, Ed25519 puro,
//! base64url sin relleno e id de dispositivo. Todo puro (sin red) y verificado con
//! `rele-render/docs/vectors.json`.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::{Signer, SigningKey};
use percent_encoding::{percent_decode_str, percent_encode, AsciiSet, NON_ALPHANUMERIC};
use sha2::{Digest, Sha256};

/// RFC 3986: solo `A-Z a-z 0-9 - . _ ~` van sin codificar.
const UNRESERVED: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');

pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn unb64(text: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text.trim()).ok()
}

pub fn unb64_array<const N: usize>(text: &str) -> Option<[u8; N]> {
    unb64(text)?.try_into().ok()
}

/// Hex minúscula de los primeros 16 bytes de SHA-256 (id de dispositivo y `kid`).
pub fn short_id(raw_public_key: &[u8]) -> String {
    hex::encode(&Sha256::digest(raw_public_key)[..16])
}

pub fn body_sha256(body: &[u8]) -> String {
    hex::encode(Sha256::digest(body))
}

/// Ruta + query canónica: pares decodificados y vueltos a codificar, ordenados por clave y valor.
pub fn canonical_target(target: &str) -> String {
    let Some((path, query)) = target.split_once('?') else {
        return target.to_string();
    };
    let mut pairs: Vec<(String, String)> = query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            let enc = |text: &str| percent_encode(&percent_decode_str(text).collect::<Vec<u8>>(), UNRESERVED).to_string();
            (enc(key), enc(value))
        })
        .collect();
    pairs.sort();
    if pairs.is_empty() {
        return path.to_string();
    }
    let joined: Vec<String> = pairs.into_iter().map(|(k, v)| format!("{k}={v}")).collect();
    format!("{path}?{}", joined.join("&"))
}

/// Las siete líneas del contrato, unidas por LF y sin LF final.
pub fn canonical_string(method: &str, target: &str, body: &[u8], ts: &str, nonce: &str, device: &str) -> String {
    format!(
        "RELE1\n{}\n{}\n{}\n{ts}\n{nonce}\n{device}",
        method.to_ascii_uppercase(),
        canonical_target(target),
        body_sha256(body),
    )
}

/// Firma de la petición (base64url, 86 caracteres).
pub fn sign_request(key: &SigningKey, method: &str, target: &str, body: &[u8], ts: &str, nonce: &str, device: &str) -> String {
    b64(&key.sign(canonical_string(method, target, body, ts, nonce, device).as_bytes()).to_bytes())
}

/// Prueba de posesión de la clave nueva en una rotación (CONTRATO §7.16).
pub fn rotation_proof(new_key: &SigningKey, old_id: &str, new_id: &str) -> String {
    b64(&new_key.sign(format!("RELE1-ROTATE\n{old_id}\n{new_id}").as_bytes()).to_bytes())
}

pub fn signing_key(seed: &[u8; 32]) -> SigningKey {
    SigningKey::from_bytes(seed)
}

pub fn device_id_of(key: &SigningKey) -> String {
    short_id(key.verifying_key().as_bytes())
}

pub fn random_nonce() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    b64(&bytes)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::Value;

    /// Los vectores del servidor: la fuente de verdad del contrato.
    pub fn vectors() -> Value {
        serde_json::from_str(include_str!("vectors.json")).unwrap()
    }

    #[test]
    fn reproduce_los_vectores_del_contrato() {
        let v = vectors();
        let seed_of = |name: &str| unb64_array::<32>(v["keys"][name]["ed25519_seed_b64url"].as_str().unwrap()).unwrap();
        for request in v["requests"].as_array().unwrap() {
            let device = request["device"].as_str().unwrap();
            let seed = if device == v["keys"]["phone"]["device_id"] { seed_of("phone") } else { seed_of("office") };
            let key = signing_key(&seed);
            assert_eq!(device_id_of(&key), device);
            let body = request["body"].as_str().unwrap().as_bytes();
            let url = request["url"].as_str().unwrap();
            assert_eq!(canonical_target(url), request["canonical_target"].as_str().unwrap(), "{}", request["name"]);
            assert_eq!(body_sha256(body), request["body_sha256"].as_str().unwrap());
            let (ts, nonce) = (request["ts"].as_str().unwrap(), request["nonce"].as_str().unwrap());
            let method = request["method"].as_str().unwrap();
            assert_eq!(
                canonical_string(method, url, body, ts, nonce, device),
                request["canonical_string"].as_str().unwrap(),
                "{}",
                request["name"]
            );
            assert_eq!(
                sign_request(&key, method, url, body, ts, nonce, device),
                request["signature"].as_str().unwrap(),
                "{}",
                request["name"]
            );
        }
    }

    #[test]
    fn la_clave_publica_y_el_id_coinciden_con_los_vectores() {
        let v = vectors();
        let key = signing_key(&unb64_array::<32>(v["keys"]["office"]["ed25519_seed_b64url"].as_str().unwrap()).unwrap());
        assert_eq!(b64(key.verifying_key().as_bytes()), v["keys"]["office"]["public_key_b64url"].as_str().unwrap());
    }

    #[test]
    fn la_query_canonica_ordena_y_recodifica() {
        assert_eq!(canonical_target("/v1/pending"), "/v1/pending");
        assert_eq!(canonical_target("/v1/pending?"), "/v1/pending");
        // `+` es literal (se codifica como %2B), el espacio va como %20, el sin valor queda `clave=`.
        assert_eq!(canonical_target("/x?b=a+b&a=%c3%b1&flag"), "/x?a=%C3%B1&b=a%2Bb&flag=");
        // Ordena por clave y luego por valor.
        assert_eq!(canonical_target("/x?k=2&k=1&a=z"), "/x?a=z&k=1&k=2");
        assert_eq!(canonical_target("/x?t=a~b-c.d_e"), "/x?t=a~b-c.d_e");
    }

    #[test]
    fn base64url_sin_relleno() {
        assert_eq!(b64(&[0xfb, 0xff]), "-_8");
        assert_eq!(unb64("-_8").unwrap(), vec![0xfb, 0xff]);
        assert!(unb64("-_8=").is_none());
        assert!(unb64_array::<32>("AAAA").is_none());
    }
}
