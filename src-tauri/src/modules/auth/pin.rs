//! PIN de usuario: validación y hash Argon2id (formato PHC con sal propia).

use argon2::password_hash::{
    rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString,
};
use argon2::Argon2;

pub const MIN_LEN: usize = 4;
pub const MAX_LEN: usize = 8;

pub fn validate(pin: &str) -> Result<(), String> {
    if pin.len() < MIN_LEN || pin.len() > MAX_LEN || !pin.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!(
            "El PIN debe tener entre {MIN_LEN} y {MAX_LEN} dígitos, solo números."
        ));
    }
    let digits: Vec<i16> = pin.bytes().map(|b| i16::from(b - b'0')).collect();
    let all_same = digits.windows(2).all(|pair| pair[0] == pair[1]);
    let ascending = digits.windows(2).all(|pair| pair[1] - pair[0] == 1);
    let descending = digits.windows(2).all(|pair| pair[0] - pair[1] == 1);
    if all_same || ascending || descending {
        return Err("El PIN es demasiado fácil de adivinar (por ejemplo 1111 o 1234).".to_string());
    }
    Ok(())
}

pub fn hash(pin: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pin.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|error| format!("No se pudo proteger el PIN: {error}"))
}

/// `false` también si el hash guardado está dañado: nunca deja entrar por error.
pub fn verify(pin: &str, stored_hash: &str) -> bool {
    PasswordHash::new(stored_hash)
        .map(|parsed| {
            Argon2::default()
                .verify_password(pin.as_bytes(), &parsed)
                .is_ok()
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_reasonable_pins() {
        for pin in ["2580", "13579", "90210", "48151623"] {
            assert!(validate(pin).is_ok(), "{pin}");
        }
    }

    #[test]
    fn rejects_bad_length_or_characters() {
        for pin in ["", "123", "123456789", "12a4", " 2580", "25 80"] {
            assert!(validate(pin).is_err(), "{pin:?}");
        }
    }

    #[test]
    fn rejects_trivial_pins() {
        for pin in ["0000", "1111", "1234", "4321", "56789", "9876"] {
            assert!(validate(pin).is_err(), "{pin}");
        }
    }

    #[test]
    fn hash_verifies_only_the_right_pin_and_uses_a_fresh_salt() {
        let first = hash("2580").unwrap();
        let second = hash("2580").unwrap();
        assert_ne!(first, second);
        assert!(first.starts_with("$argon2id$"));
        assert!(verify("2580", &first));
        assert!(!verify("2581", &first));
        assert!(!verify("2580", "no-es-un-hash"));
    }
}
