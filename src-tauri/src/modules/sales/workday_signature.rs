//! Jornadas firmadas por el celular.
//!
//! Formato del archivo firmado (contrato con la app del celular, ver
//! `docs/FIRMA-JORNADAS.md`):
//!
//! ```json
//! {
//!   "format": "cashflow-signed-workday",
//!   "format_version": 1,
//!   "algorithm": "ed25519",
//!   "public_key": "<32 bytes en hex>",
//!   "signature": "<64 bytes en hex>",
//!   "payload": "<WorkdayExport v1 como texto JSON>"
//! }
//! ```
//!
//! La firma cubre los bytes UTF-8 exactos de `payload`. Se firma el texto y
//! no el objeto para no depender de cómo cada lado ordene o espacie el JSON.
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const SIGNED_FORMAT: &str = "cashflow-signed-workday";

#[derive(Debug, Clone)]
pub struct SignedWorkday {
    pub public_key_hex: String,
    pub fingerprint: String,
    pub payload: Value,
}

#[derive(Debug, Clone)]
pub enum OpenedWorkday {
    Unsigned(Value),
    Signed(SignedWorkday),
}

impl OpenedWorkday {
    pub fn payload(&self) -> &Value {
        match self {
            Self::Unsigned(payload) => payload,
            Self::Signed(signed) => &signed.payload,
        }
    }
}

pub fn is_signed_envelope(value: &Value) -> bool {
    value.get("format").and_then(Value::as_str) == Some(SIGNED_FORMAT)
}

/// Huella corta y legible de una clave: 16 hex del SHA-256 en grupos de 4.
pub fn fingerprint(public_key: &[u8; 32]) -> String {
    let digest = hex::encode_upper(Sha256::digest(public_key));
    digest.as_bytes()[..16]
        .chunks(4)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("-")
}

fn field<'a>(value: &'a Value, name: &str) -> Result<&'a str, String> {
    value
        .get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("El archivo firmado no tiene «{name}»"))
}

fn decode_fixed<const N: usize>(text: &str, what: &str) -> Result<[u8; N], String> {
    let bytes = hex::decode(text.trim()).map_err(|_| format!("{what} no es hexadecimal válido"))?;
    bytes
        .try_into()
        .map_err(|_| format!("{what} debe tener {N} bytes"))
}

/// Abre el archivo: si viene firmado, verifica la firma criptográfica y
/// devuelve el contenido. No decide si el celular está vinculado: eso
/// depende de la base de datos y lo hace quien llama.
pub fn open(value: Value) -> Result<OpenedWorkday, String> {
    if !is_signed_envelope(&value) {
        return Ok(OpenedWorkday::Unsigned(value));
    }
    let version = value.get("format_version").and_then(Value::as_i64);
    if version != Some(1) {
        return Err(format!(
            "Versión de archivo firmado no soportada: {}",
            version.map_or("sin versión".to_string(), |v| v.to_string())
        ));
    }
    if field(&value, "algorithm")? != "ed25519" {
        return Err("Algoritmo de firma no soportado; se espera ed25519".to_string());
    }
    let key_bytes: [u8; 32] = decode_fixed(field(&value, "public_key")?, "La clave pública")?;
    let signature_bytes: [u8; 64] = decode_fixed(field(&value, "signature")?, "La firma")?;
    let payload_text = field(&value, "payload")?;

    let key = VerifyingKey::from_bytes(&key_bytes)
        .map_err(|_| "La clave pública del archivo no es válida".to_string())?;
    key.verify(
        payload_text.as_bytes(),
        &Signature::from_bytes(&signature_bytes),
    )
    .map_err(|_| {
        "La firma no coincide: el archivo fue modificado después de salir del celular".to_string()
    })?;

    let payload: Value = serde_json::from_str(payload_text)
        .map_err(|error| format!("El contenido firmado no es JSON válido: {error}"))?;
    if is_signed_envelope(&payload) {
        return Err("Archivo firmado dentro de otro archivo firmado".to_string());
    }
    Ok(OpenedWorkday::Signed(SignedWorkday {
        public_key_hex: hex::encode(key_bytes),
        fingerprint: fingerprint(&key_bytes),
        payload,
    }))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;

    pub(crate) fn sign(seed: u8, payload_text: &str) -> Value {
        let key = SigningKey::from_bytes(&[seed; 32]);
        json!({
            "format": SIGNED_FORMAT,
            "format_version": 1,
            "algorithm": "ed25519",
            "public_key": hex::encode(key.verifying_key().to_bytes()),
            "signature": hex::encode(key.sign(payload_text.as_bytes()).to_bytes()),
            "payload": payload_text,
        })
    }

    const PAYLOAD: &str =
        r#"{"schema_version":1,"export_id":"exp-1","source":{"device_id":"cel-1"}}"#;

    #[test]
    fn unsigned_files_pass_through() {
        let value = json!({ "schema_version": 1 });
        assert!(matches!(open(value.clone()), Ok(OpenedWorkday::Unsigned(v)) if v == value));
    }

    #[test]
    fn valid_signature_opens_the_payload() {
        let OpenedWorkday::Signed(signed) = open(sign(7, PAYLOAD)).unwrap() else {
            panic!("debía venir firmado");
        };
        assert_eq!(signed.payload["export_id"], "exp-1");
        assert_eq!(signed.public_key_hex.len(), 64);
        assert_eq!(signed.fingerprint.len(), 19);
    }

    #[test]
    fn tampered_payload_is_rejected() {
        let mut envelope = sign(7, PAYLOAD);
        envelope["payload"] = json!(PAYLOAD.replace("exp-1", "exp-2"));
        assert!(open(envelope).unwrap_err().contains("modificado"));
    }

    #[test]
    fn signature_from_another_key_is_rejected() {
        let mut envelope = sign(7, PAYLOAD);
        envelope["public_key"] = sign(8, PAYLOAD)["public_key"].clone();
        assert!(open(envelope).is_err());
    }

    #[test]
    fn malformed_envelopes_are_rejected() {
        let mut bad_version = sign(7, PAYLOAD);
        bad_version["format_version"] = json!(2);
        assert!(open(bad_version).is_err());

        let mut bad_algorithm = sign(7, PAYLOAD);
        bad_algorithm["algorithm"] = json!("rsa");
        assert!(open(bad_algorithm).is_err());

        let mut short_key = sign(7, PAYLOAD);
        short_key["public_key"] = json!("abcd");
        assert!(open(short_key).is_err());

        let nested = sign(7, &sign(7, PAYLOAD).to_string());
        assert!(open(nested).is_err());
    }

    #[test]
    fn fingerprint_is_stable_and_grouped() {
        let key = SigningKey::from_bytes(&[7; 32]).verifying_key().to_bytes();
        let first = fingerprint(&key);
        assert_eq!(first, fingerprint(&key));
        assert_eq!(first.split('-').count(), 4);
    }
}
