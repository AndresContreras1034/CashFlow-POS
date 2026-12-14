//! Hash de contraseñas (Argon2id, formato PHC) y reglas de usuario.
use std::sync::OnceLock;

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;

use crate::errors::app_error::AppError;

pub const MIN_PASSWORD_CHARS: usize = 8;
pub const MAX_PASSWORD_CHARS: usize = 128;

pub fn hash_password(password: &str) -> Result<String, AppError> {
    let mut salt_bytes = [0u8; 16];
    OsRng.fill_bytes(&mut salt_bytes);
    let salt = SaltString::encode_b64(&salt_bytes)
        .map_err(|error| AppError::internal(&format!("No se pudo generar la sal: {error}")))?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|error| AppError::internal(&format!("No se pudo cifrar la contraseña: {error}")))
}

/// `false` también si el hash guardado está dañado: nunca deja entrar.
pub fn verify_password(password: &str, stored_hash: &str) -> bool {
    PasswordHash::new(stored_hash)
        .map(|parsed| {
            Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok()
        })
        .unwrap_or(false)
}

/// Verifica contra un hash de relleno. Se usa cuando el usuario no existe,
/// para que la respuesta tarde lo mismo y no revele qué usuarios hay.
pub fn verify_against_dummy(password: &str) {
    static DUMMY: OnceLock<Option<String>> = OnceLock::new();
    if let Some(hash) = DUMMY.get_or_init(|| hash_password("cashflow-dummy-password").ok()) {
        let _ = verify_password(password, hash);
    }
}

pub fn validate_new_password(password: &str) -> Result<(), AppError> {
    let chars = password.chars().count();
    if chars < MIN_PASSWORD_CHARS {
        return Err(AppError::validation(&format!(
            "La contraseña debe tener al menos {MIN_PASSWORD_CHARS} caracteres"
        )));
    }
    if chars > MAX_PASSWORD_CHARS {
        return Err(AppError::validation(&format!(
            "La contraseña no puede superar {MAX_PASSWORD_CHARS} caracteres"
        )));
    }
    if password.trim().is_empty() {
        return Err(AppError::validation(
            "La contraseña no puede ser solo espacios",
        ));
    }
    Ok(())
}

/// Minúsculas y sin espacios alrededor; 3–50 de `a-z 0-9 . _ -`.
pub fn normalize_username(raw: &str) -> Result<String, AppError> {
    let username = raw.trim().to_lowercase();
    let valid_chars = username
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'));
    if !(3..=50).contains(&username.len()) || !valid_chars {
        return Err(AppError::validation(
            "El usuario debe tener entre 3 y 50 caracteres: letras sin tilde, números, punto, guion o guion bajo",
        ));
    }
    Ok(username)
}

pub fn normalize_display_name(raw: &str) -> Result<String, AppError> {
    let name = raw.trim().to_string();
    let chars = name.chars().count();
    if chars == 0 || chars > 100 {
        return Err(AppError::validation(
            "El nombre debe tener entre 1 y 100 caracteres",
        ));
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_is_argon2id_salted_and_verifies() {
        let first = hash_password("clave-segura-1").unwrap();
        let second = hash_password("clave-segura-1").unwrap();
        assert!(first.starts_with("$argon2id$"));
        assert_ne!(first, second, "cada hash lleva su propia sal");
        assert!(verify_password("clave-segura-1", &first));
        assert!(!verify_password("clave-segura-2", &first));
    }

    #[test]
    fn corrupt_hash_never_verifies() {
        assert!(!verify_password("lo-que-sea", "no-es-un-hash"));
        assert!(!verify_password("", ""));
    }

    #[test]
    fn password_rules() {
        assert!(validate_new_password("corta").is_err());
        assert!(validate_new_password("        ").is_err());
        assert!(validate_new_password("suficiente").is_ok());
        assert!(validate_new_password(&"x".repeat(129)).is_err());
    }

    #[test]
    fn username_is_normalized_and_validated() {
        assert_eq!(normalize_username("  Ana.Perez ").unwrap(), "ana.perez");
        assert!(normalize_username("ab").is_err());
        assert!(normalize_username("josé").is_err());
        assert!(normalize_username("con espacio").is_err());
        assert!(normalize_username(&"a".repeat(51)).is_err());
    }
}
