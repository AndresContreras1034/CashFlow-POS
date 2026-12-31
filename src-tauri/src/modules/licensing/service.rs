use chrono::{DateTime, Duration, Utc};
use rsa::{
    pkcs1v15::{Signature, VerifyingKey},
    pkcs8::DecodePublicKey,
    signature::Verifier,
    RsaPublicKey,
};
use serde_json::json;
use sha2::Sha256;
use sqlx::PgPool;

use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};
use crate::{errors::app_error::AppError, modules::licensing::models::*};

use super::{public_key, repository};

const CLOCK_SKEW: Duration = Duration::minutes(5);
/// Una licencia emitida hace menos de esto sirve para corregir el reloj guardado.
const CLOCK_RESET_WINDOW: Duration = Duration::hours(48);
const MAX_LICENSE_FILE_BYTES: usize = 16 * 1024;

fn decode_hex(hex: &str) -> Result<Vec<u8>, AppError> {
    if hex.is_empty() || !hex.len().is_multiple_of(2) {
        return Err(AppError::validation("La firma de la licencia no es válida"));
    }
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            let high = (pair[0] as char)
                .to_digit(16)
                .ok_or_else(|| AppError::validation("La firma de la licencia no es válida"))?;
            let low = (pair[1] as char)
                .to_digit(16)
                .ok_or_else(|| AppError::validation("La firma de la licencia no es válida"))?;
            Ok(((high << 4) | low) as u8)
        })
        .collect()
}

fn verify_signed_license(file: &str) -> Result<(SignedLicense, LicensePayload), AppError> {
    // El Bloc de notas y algunos correos agregan una marca invisible al inicio.
    let signed: SignedLicense = serde_json::from_str(file.trim_start_matches('\u{feff}').trim())
        .map_err(|_| AppError::validation("El archivo de licencia tiene un formato inválido"))?;
    let signature_bytes = decode_hex(&signed.signature)?;
    let signature = Signature::try_from(signature_bytes.as_slice())
        .map_err(|_| AppError::validation("La firma de la licencia no es válida"))?;
    let public_key = RsaPublicKey::from_public_key_pem(public_key::LICENSE_PUBLIC_KEY)
        .map_err(|_| AppError::internal("La clave pública de licencias no está configurada"))?;
    VerifyingKey::<Sha256>::new(public_key)
        .verify(signed.payload.as_bytes(), &signature)
        .map_err(|_| AppError::validation("La firma de la licencia no coincide"))?;

    let payload: LicensePayload = serde_json::from_str(&signed.payload)
        .map_err(|_| AppError::validation("Los datos de la licencia no son válidos"))?;
    Ok((signed, payload))
}

fn status_for(
    payload: &LicensePayload,
    installation_id: &str,
    last_seen_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> LicenseStatusDto {
    let invalid = |message: &str| LicenseStatusDto {
        installation_id: installation_id.to_string(),
        status: LicenseStatusKind::Invalid,
        license_id: Some(payload.license_id.clone()),
        licensee: Some(payload.licensee.clone()),
        kind: Some(payload.kind),
        expires_at: payload.expires_at.clone(),
        source_code_access: payload.source_code_access,
        message: message.to_string(),
    };

    if payload.schema_version != 1
        || payload.license_id.trim().is_empty()
        || payload.licensee.trim().is_empty()
        || !payload.source_code_access
    {
        return invalid("Los datos de la licencia no cumplen los requisitos.");
    }
    if payload.installation_id != installation_id {
        return invalid("Esta licencia pertenece a otra instalación.");
    }

    let issued_at = match DateTime::parse_from_rfc3339(&payload.issued_at) {
        Ok(value) => value.with_timezone(&Utc),
        Err(_) => return invalid("La fecha de emisión de la licencia no es válida."),
    };
    if issued_at > now + CLOCK_SKEW {
        return invalid("La fecha de emisión está en el futuro. Corrige la fecha y hora de Windows.");
    }

    let expires_at = match (&payload.kind, &payload.expires_at) {
        (LicenseKind::Purchase, None) => None,
        (LicenseKind::Rental, Some(value)) => match DateTime::parse_from_rfc3339(value) {
            Ok(value) => Some(value.with_timezone(&Utc)),
            Err(_) => return invalid("La fecha de vencimiento no es válida."),
        },
        _ => return invalid("La modalidad y el vencimiento de la licencia no coinciden."),
    };

    // Solo el alquiler vence: en una compra, una fecha mal puesta no puede dejar la tienda sin app.
    if let Some(last_seen_at) = last_seen_at.filter(|_| payload.expires_at.is_some()) {
        if now + CLOCK_SKEW < last_seen_at {
            return invalid(
                "Se detectó que el reloj del equipo retrocedió. Corrige la fecha y hora. \
                 Si ya está correcta, pide una licencia nueva e impórtala.",
            );
        }
    }

    if let Some(expires_at) = expires_at {
        if expires_at <= now {
            return LicenseStatusDto {
                installation_id: installation_id.to_string(),
                status: LicenseStatusKind::Expired,
                license_id: Some(payload.license_id.clone()),
                licensee: Some(payload.licensee.clone()),
                kind: Some(payload.kind),
                expires_at: payload.expires_at.clone(),
                source_code_access: payload.source_code_access,
                message: "La licencia de alquiler venció. Importa una licencia renovada."
                    .to_string(),
            };
        }
    }

    LicenseStatusDto {
        installation_id: installation_id.to_string(),
        status: LicenseStatusKind::Active,
        license_id: Some(payload.license_id.clone()),
        licensee: Some(payload.licensee.clone()),
        kind: Some(payload.kind),
        expires_at: payload.expires_at.clone(),
        source_code_access: payload.source_code_access,
        message: "Licencia activa.".to_string(),
    }
}

fn parse_instant(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|value| value.with_timezone(&Utc))
}

/// Si el equipo tuvo la fecha adelantada, la hora guardada queda en el futuro y
/// bloquearía la app aun con el reloj ya corregido. Una licencia recién emitida
/// y más nueva que la actual prueba cuál es la hora real. Reimportar una
/// licencia vieja con el reloj atrasado no cumple la segunda condición.
fn can_reset_clock(
    new: &LicensePayload,
    current: Option<&LicensePayload>,
    now: DateTime<Utc>,
) -> bool {
    let Some(issued) = parse_instant(&new.issued_at) else {
        return false;
    };
    if issued > now + CLOCK_SKEW || now - issued > CLOCK_RESET_WINDOW {
        return false;
    }
    current
        .and_then(|current| parse_instant(&current.issued_at))
        .is_none_or(|current| issued > current)
}

/// La hora vista nunca retrocede por una comprobación normal.
fn latest_seen(previous: Option<DateTime<Utc>>, now: DateTime<Utc>) -> DateTime<Utc> {
    previous.map_or(now, |previous| previous.max(now))
}

pub async fn get_status(pool: &PgPool) -> Result<LicenseStatusDto, AppError> {
    let state = repository::get_state(pool).await.map_err(AppError::from)?;
    let now = Utc::now();

    let Some(file) = state.license_file else {
        repository::update_last_seen(pool, latest_seen(state.last_seen_at, now))
            .await
            .map_err(AppError::from)?;
        return Ok(LicenseStatusDto {
            installation_id: state.installation_id,
            status: LicenseStatusKind::Unlicensed,
            license_id: None,
            licensee: None,
            kind: None,
            expires_at: None,
            source_code_access: false,
            message: "Esta instalación aún no tiene una licencia.".to_string(),
        });
    };

    let status = match verify_signed_license(&file) {
        Ok((_, payload)) => status_for(&payload, &state.installation_id, state.last_seen_at, now),
        Err(_) => LicenseStatusDto {
            installation_id: state.installation_id.clone(),
            status: LicenseStatusKind::Invalid,
            license_id: None,
            licensee: None,
            kind: None,
            expires_at: None,
            source_code_access: false,
            message: "La licencia guardada no es válida. Importa una licencia válida.".to_string(),
        },
    };

    if !matches!(&status.status, LicenseStatusKind::Invalid) {
        repository::update_last_seen(pool, latest_seen(state.last_seen_at, now))
            .await
            .map_err(AppError::from)?;
    }
    Ok(status)
}

pub async fn activate(pool: &PgPool, path: &str) -> Result<(), AppError> {
    let metadata = tokio::fs::metadata(path)
        .await
        .map_err(|error| AppError::validation(&format!("No se pudo leer el archivo: {error}")))?;
    if metadata.len() > MAX_LICENSE_FILE_BYTES as u64 {
        return Err(AppError::validation(
            "El archivo de licencia es demasiado grande",
        ));
    }
    let file = tokio::fs::read_to_string(path)
        .await
        .map_err(|error| AppError::validation(&format!("No se pudo leer el archivo: {error}")))?;
    let (signed, payload) = verify_signed_license(&file)?;
    let state = repository::get_state(pool).await.map_err(AppError::from)?;
    let now = Utc::now();
    let current = state
        .license_file
        .as_deref()
        .and_then(|old| verify_signed_license(old).ok())
        .map(|(_, old_payload)| old_payload);
    let last_seen = if can_reset_clock(&payload, current.as_ref(), now) {
        None
    } else {
        state.last_seen_at
    };
    let status = status_for(&payload, &state.installation_id, last_seen, now);
    if status.status != LicenseStatusKind::Active {
        return Err(AppError::validation(&status.message));
    }

    let stored = serde_json::to_string(&signed)
        .map_err(|error| AppError::internal(&format!("No se pudo guardar la licencia: {error}")))?;

    let replaced_license_id = current.map(|current| current.license_id);

    let mut tx = pool.begin().await.map_err(AppError::from)?;

    repository::save_license(&mut tx, &stored)
        .await
        .map_err(AppError::from)?;

    audit_repo::insert_event(
        &mut tx,
        NewAuditEvent {
            correlation_id: Some(uuid::Uuid::new_v4()),
            category: AuditCategory::Business,
            module: AuditModule::Licensing,
            action: "activate".to_string(),
            outcome: AuditOutcome::Success,
            actor: None,
            entity_type: Some("license".to_string()),
            entity_id: Some(payload.license_id.clone()),
            summary: format!(
                "Licencia {} activada para {}",
                payload.license_id, payload.licensee
            ),
            changes: None,
            metadata: Some(json!({
                "license_id": payload.license_id,
                "licensee": payload.licensee,
                "kind": payload.kind,
                "issued_at": payload.issued_at,
                "expires_at": payload.expires_at,
                "replaced_license_id": replaced_license_id,
            })),
            error_message: None,
        },
    )
    .await
    .map_err(AppError::from)?;

    tx.commit().await.map_err(AppError::from)?;

    repository::update_last_seen(pool, latest_seen(last_seen, now))
        .await
        .map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(kind: LicenseKind, expires_at: Option<String>) -> LicensePayload {
        LicensePayload {
            schema_version: 1,
            license_id: "license-test".into(),
            installation_id: "installation-test".into(),
            licensee: "AFCM".into(),
            kind,
            issued_at: "2026-01-01T00:00:00Z".into(),
            expires_at,
            source_code_access: true,
        }
    }

    #[test]
    fn perpetual_purchase_is_active() {
        let now = DateTime::parse_from_rfc3339("2026-10-06T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let result = status_for(
            &payload(LicenseKind::Purchase, None),
            "installation-test",
            None,
            now,
        );
        assert_eq!(result.status, LicenseStatusKind::Active);
    }

    #[test]
    fn expired_rental_is_blocked() {
        let now = DateTime::parse_from_rfc3339("2026-10-06T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let result = status_for(
            &payload(LicenseKind::Rental, Some("2026-10-05T23:59:59Z".into())),
            "installation-test",
            None,
            now,
        );
        assert_eq!(result.status, LicenseStatusKind::Expired);
    }

    #[test]
    fn license_is_bound_to_its_installation() {
        let now = Utc::now();
        let result = status_for(
            &payload(LicenseKind::Purchase, None),
            "another-installation",
            None,
            now,
        );
        assert_eq!(result.status, LicenseStatusKind::Invalid);
    }

    fn at(value: &str) -> DateTime<Utc> {
        parse_instant(value).unwrap()
    }

    fn issued(date: &str) -> LicensePayload {
        let mut license = payload(LicenseKind::Purchase, None);
        license.issued_at = date.into();
        license
    }

    #[test]
    fn a_fresh_newer_license_unlocks_a_clock_that_was_ahead() {
        let now = at("2026-10-06T12:00:00Z");
        let new = issued("2026-10-06T08:00:00Z");
        let old = issued("2026-01-01T00:00:00Z");
        assert!(can_reset_clock(&new, Some(&old), now));
        assert!(can_reset_clock(&new, None, now));
    }

    #[test]
    fn old_or_repeated_licenses_cannot_reset_the_clock() {
        let current = issued("2026-10-01T00:00:00Z");
        // La misma licencia otra vez, con el reloj atrasado a su fecha.
        assert!(!can_reset_clock(
            &current,
            Some(&current),
            at("2026-10-01T01:00:00Z")
        ));
        // Una anterior a la que está instalada.
        let older = issued("2026-09-01T00:00:00Z");
        assert!(!can_reset_clock(
            &older,
            Some(&current),
            at("2026-09-01T01:00:00Z")
        ));
        // Una emitida hace demasiado tiempo.
        assert!(!can_reset_clock(
            &issued("2026-10-02T00:00:00Z"),
            Some(&current),
            at("2026-10-09T00:00:00Z")
        ));
    }

    #[test]
    fn last_seen_never_goes_backwards() {
        let earlier = at("2026-10-06T00:00:00Z");
        let later = at("2026-10-06T00:03:00Z");
        assert_eq!(latest_seen(Some(later), earlier), later);
        assert_eq!(latest_seen(Some(earlier), later), later);
        assert_eq!(latest_seen(None, earlier), earlier);
    }

    #[test]
    fn unsigned_or_forged_files_are_rejected() {
        assert!(verify_signed_license("no es json").is_err());
        assert!(verify_signed_license(r#"{"payload":"{}","signature":"zz"}"#).is_err());
        let forged = format!(r#"{{"payload":"{{}}","signature":"{}"}}"#, "ab".repeat(256));
        assert!(verify_signed_license(&forged).is_err());
    }

    #[test]
    fn clock_rollback_invalidates_license_until_clock_is_corrected() {
        let now = DateTime::parse_from_rfc3339("2026-10-05T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let last_seen = DateTime::parse_from_rfc3339("2026-10-06T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let result = status_for(
            &payload(LicenseKind::Rental, Some("2027-10-06T00:00:00Z".into())),
            "installation-test",
            Some(last_seen),
            now,
        );
        assert_eq!(result.status, LicenseStatusKind::Invalid);
        // La licencia de compra no vence: una fecha adelantada por error no la bloquea.
        let bought = status_for(&payload(LicenseKind::Purchase, None), "installation-test", Some(last_seen), now);
        assert_eq!(bought.status, LicenseStatusKind::Active);
    }
}
