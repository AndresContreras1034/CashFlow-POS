//! Sobre cifrado del relé (CONTRATO §9): X25519 + HKDF-SHA256 + ChaCha20-Poly1305.
//! El PC publica su clave pública X25519 (`office-key`), descifra lo que le llega y cifra lo que
//! manda a celulares que registraron su propia clave.

use curve25519_dalek::constants::X25519_BASEPOINT;
use curve25519_dalek::montgomery::MontgomeryPoint;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use super::aead;
use super::wire::{b64, short_id, unb64, unb64_array};

pub const ALG: &str = "X25519-HKDF-SHA256-CHACHA20POLY1305";
const INFO: &[u8] = b"rele-envelope-v1";

#[derive(Debug, Serialize, Deserialize)]
pub struct Envelope {
    pub v: u8,
    pub alg: String,
    pub kid: String,
    pub epk: String,
    pub nonce: String,
    pub ct: String,
}

pub fn public_of(seed: &[u8; 32]) -> [u8; 32] {
    X25519_BASEPOINT.mul_clamped(*seed).to_bytes()
}

pub fn kid_of(public: &[u8; 32]) -> String {
    short_id(public)
}

fn shared_secret(secret: &[u8; 32], peer: &[u8; 32]) -> Option<[u8; 32]> {
    let shared = MontgomeryPoint(*peer).mul_clamped(*secret).to_bytes();
    // Un punto de orden pequeño da todo ceros: no se acepta.
    (shared != [0u8; 32]).then_some(shared)
}

fn derive(shared: &[u8; 32], epk: &[u8; 32], recipient: &[u8; 32]) -> [u8; 32] {
    let mut salt = [0u8; 64];
    salt[..32].copy_from_slice(epk);
    salt[32..].copy_from_slice(recipient);
    let mut key = [0u8; 32];
    Hkdf::<Sha256>::new(Some(&salt), shared)
        .expand(INFO, &mut key)
        .expect("32 bytes es una longitud válida para HKDF-SHA256");
    key
}

fn aad(kid: &str, kind: &str, export_id: &str) -> Vec<u8> {
    format!("RELE-ENV1|{kid}|{kind}|{export_id}").into_bytes()
}

/// Cifra con valores efímeros dados (solo para vectores); `seal` usa aleatorios.
pub fn seal_with(
    plaintext: &[u8],
    recipient: &[u8; 32],
    kind: &str,
    export_id: &str,
    ephemeral_seed: &[u8; 32],
    nonce: &[u8; 12],
) -> Option<String> {
    let kid = kid_of(recipient);
    let epk = public_of(ephemeral_seed);
    let key = derive(&shared_secret(ephemeral_seed, recipient)?, &epk, recipient);
    let ct = aead::seal(&key, nonce, &aad(&kid, kind, export_id), plaintext);
    serde_json::to_string(&Envelope {
        v: 1,
        alg: ALG.into(),
        kid,
        epk: b64(&epk),
        nonce: b64(nonce),
        ct: b64(&ct),
    })
    .ok()
}

pub fn seal(plaintext: &[u8], recipient: &[u8; 32], kind: &str, export_id: &str) -> Option<String> {
    use rand::RngCore;
    let mut seed = [0u8; 32];
    let mut nonce = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut seed);
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    seal_with(plaintext, recipient, kind, export_id, &seed, &nonce)
}

#[derive(Debug, PartialEq, Eq)]
pub enum OpenError {
    Malformed,
    UnknownKey(String),
    Authentication,
}

impl std::fmt::Display for OpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Malformed => write!(f, "sobre cifrado mal formado"),
            Self::UnknownKey(kid) => write!(f, "sobre cifrado con una clave que este PC no tiene ({kid})"),
            Self::Authentication => write!(f, "el sobre cifrado no se pudo verificar (alterado o de otro destinatario)"),
        }
    }
}

/// Descifra con la clave privada cuyo `kid` coincide (`keys`: semillas X25519 del PC, la actual y
/// las anteriores que se conservan hasta vaciar la cola).
pub fn open(envelope_json: &str, keys: &[[u8; 32]], kind: &str, export_id: &str) -> Result<Vec<u8>, OpenError> {
    let env: Envelope = serde_json::from_str(envelope_json).map_err(|_| OpenError::Malformed)?;
    if env.v != 1 || env.alg != ALG {
        return Err(OpenError::Malformed);
    }
    let epk: [u8; 32] = unb64_array(&env.epk).ok_or(OpenError::Malformed)?;
    let nonce: [u8; 12] = unb64_array(&env.nonce).ok_or(OpenError::Malformed)?;
    let ct = unb64(&env.ct).filter(|c| c.len() >= 16).ok_or(OpenError::Malformed)?;
    let seed = keys
        .iter()
        .find(|seed| kid_of(&public_of(seed)) == env.kid)
        .ok_or_else(|| OpenError::UnknownKey(env.kid.clone()))?;
    let recipient = public_of(seed);
    let shared = shared_secret(seed, &epk).ok_or(OpenError::Authentication)?;
    let key = derive(&shared, &epk, &recipient);
    aead::open(&key, &nonce, &aad(&env.kid, kind, export_id), &ct).ok_or(OpenError::Authentication)
}

#[cfg(test)]
mod tests {
    use super::super::wire::tests::vectors;
    use super::*;

    fn office_seed() -> [u8; 32] {
        unb64_array(vectors()["keys"]["office"]["x25519_seed_b64url"].as_str().unwrap()).unwrap()
    }

    #[test]
    fn descifra_el_sobre_de_los_vectores() {
        let v = vectors();
        let e = &v["envelope"];
        let plain = open(
            e["envelope_json"].as_str().unwrap(),
            &[office_seed()],
            e["kind"].as_str().unwrap(),
            e["export_id"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(String::from_utf8(plain).unwrap(), e["plaintext_utf8"].as_str().unwrap());
        assert_eq!(b64(&public_of(&office_seed())), v["keys"]["office"]["enc_public_key_b64url"].as_str().unwrap());
        assert_eq!(kid_of(&public_of(&office_seed())), v["keys"]["office"]["kid"].as_str().unwrap());
    }

    #[test]
    fn cifrar_con_semilla_fija_da_el_mismo_sobre_del_contrato() {
        let v = vectors();
        let e = &v["envelope"];
        let ephemeral: [u8; 32] = unb64_array(e["ephemeral_seed_b64url"].as_str().unwrap()).unwrap();
        let nonce: [u8; 12] = unb64_array(e["nonce_b64url"].as_str().unwrap()).unwrap();
        let sealed = seal_with(
            e["plaintext_utf8"].as_str().unwrap().as_bytes(),
            &public_of(&office_seed()),
            e["kind"].as_str().unwrap(),
            e["export_id"].as_str().unwrap(),
            &ephemeral,
            &nonce,
        )
        .unwrap();
        // Mismo contenido (el orden de los campos del JSON es el del contrato).
        let ours: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        let theirs: serde_json::Value = serde_json::from_str(e["envelope_json"].as_str().unwrap()).unwrap();
        assert_eq!(ours, theirs);
    }

    #[test]
    fn rechaza_si_cambia_kid_kind_o_export_id() {
        let v = vectors();
        let e = &v["envelope"];
        let json = e["envelope_json"].as_str().unwrap();
        let keys = [office_seed()];
        let (kind, export_id) = (e["kind"].as_str().unwrap(), e["export_id"].as_str().unwrap());
        assert_eq!(open(json, &keys, "config", export_id), Err(OpenError::Authentication));
        assert_eq!(open(json, &keys, kind, "otro-id"), Err(OpenError::Authentication));
        let kid = e["kid"].as_str().unwrap();
        let altered = json.replace(kid, &format!("{}0", &kid[..31]));
        assert!(matches!(open(&altered, &keys, kind, export_id), Err(OpenError::UnknownKey(_))));
        assert!(matches!(open(json, &[[1u8; 32]], kind, export_id), Err(OpenError::UnknownKey(_))));
        assert_eq!(open("no es json", &keys, kind, export_id), Err(OpenError::Malformed));
        assert_eq!(open("{}", &keys, kind, export_id), Err(OpenError::Malformed));
    }

    #[test]
    fn ida_y_vuelta_con_claves_nuevas_y_clave_anterior_vigente() {
        use rand::RngCore;
        let (mut old, mut new) = ([0u8; 32], [0u8; 32]);
        rand::rngs::OsRng.fill_bytes(&mut old);
        rand::rngs::OsRng.fill_bytes(&mut new);
        let sealed = seal(b"{\"a\":1}", &public_of(&old), "config", "cfg-1").unwrap();
        // Tras rotar, la clave anterior se conserva para vaciar la cola.
        assert_eq!(open(&sealed, &[new, old], "config", "cfg-1").unwrap(), b"{\"a\":1}");
        assert!(open(&sealed, &[new], "config", "cfg-1").is_err());
        // Dos sobres del mismo texto no son iguales (efímera y nonce aleatorios).
        assert_ne!(sealed, seal(b"{\"a\":1}", &public_of(&old), "config", "cfg-1").unwrap());
    }

    #[test]
    fn un_punto_de_orden_pequeno_no_se_acepta() {
        assert!(shared_secret(&[5u8; 32], &[0u8; 32]).is_none());
    }
}
