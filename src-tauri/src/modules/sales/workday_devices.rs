//! Celulares vinculados y política de firma de jornadas.
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool};

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;

use super::workday_signature::{self, fingerprint, OpenedWorkday};

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct WorkdayDevice {
    pub device_id: String,
    pub public_key: String,
    pub fingerprint: String,
    pub label: Option<String>,
    pub paired_by: String,
    pub paired_at: DateTime<Utc>,
    pub revoked_by: Option<String>,
    pub revoked_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct WorkdaySyncPolicy {
    pub require_signature: bool,
    pub updated_by: Option<String>,
    pub updated_at: DateTime<Utc>,
}

/// Situación del celular que firmó un archivo, frente a lo vinculado.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceStatus {
    /// Vinculado con esta misma clave: se acepta.
    Paired,
    /// Nunca se vinculó: hay que confirmarlo antes de importar.
    Unpaired,
    /// Vinculado con OTRA clave: posible archivo falsificado o celular
    /// reinstalado. No se acepta hasta revocar y volver a vincular.
    KeyMismatch,
    /// Se revocó: no se acepta hasta volver a vincular.
    Revoked,
}

/// Lo que ve el frontend antes de importar.
#[derive(Debug, Clone, Serialize)]
pub struct SignatureInspection {
    pub signed: bool,
    pub device_id: Option<String>,
    pub fingerprint: Option<String>,
    pub public_key: Option<String>,
    pub device_status: Option<DeviceStatus>,
    pub require_signature: bool,
    /// `true` si la importación sería aceptada por la política de firma.
    pub accepted: bool,
    pub message: String,
}

#[derive(Debug, Deserialize)]
pub struct PairDeviceDto {
    pub device_id: String,
    pub public_key: String,
    pub label: Option<String>,
}

const COLUMNS: &str = "device_id, public_key, fingerprint, label, paired_by, paired_at, \
                       revoked_by, revoked_at";

fn actor() -> String {
    session::current_actor().unwrap_or_else(|| "system".to_string())
}

fn device_event(action: &str, device_id: &str, summary: String, metadata: Value) -> NewAuditEvent {
    NewAuditEvent {
        correlation_id: None,
        category: AuditCategory::Business,
        module: AuditModule::Sales,
        action: action.to_string(),
        outcome: AuditOutcome::Success,
        actor: session::current_actor(),
        entity_type: Some("workday_device".to_string()),
        entity_id: Some(device_id.to_string()),
        summary,
        changes: None,
        metadata: Some(metadata),
        error_message: None,
    }
}

pub async fn find_device(
    conn: &mut PgConnection,
    device_id: &str,
) -> Result<Option<WorkdayDevice>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM workday_devices WHERE device_id = $1"
    ))
    .bind(device_id)
    .fetch_optional(conn)
    .await
}

pub fn device_status(device: Option<&WorkdayDevice>, public_key_hex: &str) -> DeviceStatus {
    match device {
        None => DeviceStatus::Unpaired,
        Some(device) if device.revoked_at.is_some() => DeviceStatus::Revoked,
        Some(device) if device.public_key == public_key_hex => DeviceStatus::Paired,
        Some(_) => DeviceStatus::KeyMismatch,
    }
}

pub async fn get_policy(conn: &mut PgConnection) -> Result<WorkdaySyncPolicy, sqlx::Error> {
    sqlx::query_as(
        "SELECT require_signature, updated_by, updated_at FROM workday_sync_policy WHERE id = 1",
    )
    .fetch_one(conn)
    .await
}

fn device_id_of(payload: &Value) -> Option<String> {
    payload
        .get("source")
        .and_then(|source| source.get("device_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

/// Mensaje para el usuario según la situación de la firma.
fn verdict(
    signed: bool,
    status: Option<DeviceStatus>,
    require_signature: bool,
    device_id: &str,
    fingerprint: &str,
) -> (bool, String) {
    match (signed, status) {
        (false, _) if require_signature => (
            false,
            "Este equipo exige jornadas firmadas y el archivo no trae firma. Actualiza la app del celular.".to_string(),
        ),
        (false, _) => (
            true,
            "Jornada sin firma: se acepta, pero no se puede comprobar que no fue modificada.".to_string(),
        ),
        (true, Some(DeviceStatus::Paired)) => (
            true,
            format!("Firmada por el celular vinculado {device_id} (huella {fingerprint})."),
        ),
        (true, Some(DeviceStatus::Unpaired)) => (
            false,
            format!(
                "El celular {device_id} no está vinculado. Comprueba que la huella {fingerprint} \
                 coincide con la que muestra el celular y vincúlalo."
            ),
        ),
        (true, Some(DeviceStatus::KeyMismatch)) => (
            false,
            format!(
                "La firma no corresponde a la clave vinculada para {device_id}. Si el celular se \
                 reinstaló, revoca el vínculo anterior y vuelve a vincularlo; si no, el archivo \
                 puede ser falso."
            ),
        ),
        (true, Some(DeviceStatus::Revoked)) => (
            false,
            format!("El celular {device_id} fue revocado. Vuelve a vincularlo para recibir sus jornadas."),
        ),
        (true, None) => (false, "No se pudo comprobar el celular".to_string()),
    }
}

/// Resultado de aplicar la política al archivo abierto. Lo usan tanto la
/// vista previa como la importación, para que nunca discrepen.
pub struct PolicyDecision {
    pub inspection: SignatureInspection,
    pub payload: Value,
}

pub async fn evaluate(
    conn: &mut PgConnection,
    opened: OpenedWorkday,
) -> Result<PolicyDecision, AppError> {
    let policy = get_policy(&mut *conn).await?;
    let device_id = device_id_of(opened.payload());
    let (signed, fingerprint, public_key, status) = match &opened {
        OpenedWorkday::Unsigned(_) => (false, None, None, None),
        OpenedWorkday::Signed(signed) => {
            let id = device_id
                .as_deref()
                .ok_or_else(|| AppError::validation("source.device_id falta o no es válido"))?;
            let device = find_device(&mut *conn, id).await?;
            let status = device_status(device.as_ref(), &signed.public_key_hex);
            (
                true,
                Some(signed.fingerprint.clone()),
                Some(signed.public_key_hex.clone()),
                Some(status),
            )
        }
    };
    let (accepted, message) = verdict(
        signed,
        status,
        policy.require_signature,
        device_id.as_deref().unwrap_or("[sin id]"),
        fingerprint.as_deref().unwrap_or(""),
    );
    let payload = match opened {
        OpenedWorkday::Unsigned(payload) => payload,
        OpenedWorkday::Signed(signed) => signed.payload,
    };
    Ok(PolicyDecision {
        inspection: SignatureInspection {
            signed,
            device_id,
            fingerprint,
            public_key,
            device_status: status,
            require_signature: policy.require_signature,
            accepted,
            message,
        },
        payload,
    })
}

pub async fn inspect(pool: &PgPool, file: Value) -> Result<SignatureInspection, AppError> {
    let opened = workday_signature::open(file).map_err(|message| AppError::validation(&message))?;
    let mut conn = pool.acquire().await?;
    Ok(evaluate(&mut conn, opened).await?.inspection)
}

pub async fn list_devices(pool: &PgPool) -> Result<Vec<WorkdayDevice>, AppError> {
    Ok(sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM workday_devices ORDER BY revoked_at IS NOT NULL, paired_at DESC"
    ))
    .fetch_all(pool)
    .await?)
}

pub async fn pair_device(pool: &PgPool, dto: PairDeviceDto) -> Result<WorkdayDevice, AppError> {
    let device_id = dto.device_id.trim().to_string();
    if device_id.is_empty() || device_id.chars().count() > 200 {
        return Err(AppError::validation("Identificador de celular no válido"));
    }
    let public_key = dto.public_key.trim().to_lowercase();
    let key_bytes: [u8; 32] = hex::decode(&public_key)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| AppError::validation("La clave pública debe tener 32 bytes en hex"))?;
    ed25519_dalek::VerifyingKey::from_bytes(&key_bytes)
        .map_err(|_| AppError::validation("La clave pública no es válida"))?;
    let label = dto
        .label
        .map(|label| label.trim().to_string())
        .filter(|label| !label.is_empty());
    if label
        .as_ref()
        .is_some_and(|label| label.chars().count() > 100)
    {
        return Err(AppError::validation(
            "El nombre del celular no puede superar 100 caracteres",
        ));
    }
    let print = fingerprint(&key_bytes);

    let mut tx = pool.begin().await?;
    let existing = sqlx::query_as::<_, WorkdayDevice>(&format!(
        "SELECT {COLUMNS} FROM workday_devices WHERE device_id = $1 FOR UPDATE"
    ))
    .bind(&device_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(device) = &existing {
        match device_status(Some(device), &public_key) {
            DeviceStatus::Paired => return Ok(device.clone()),
            DeviceStatus::KeyMismatch => {
                return Err(AppError::conflict(
                    "Ese celular ya está vinculado con otra clave. Revoca el vínculo anterior antes de vincular la nueva.",
                ))
            }
            DeviceStatus::Revoked | DeviceStatus::Unpaired => {}
        }
    }
    let device: WorkdayDevice = sqlx::query_as(&format!(
        "INSERT INTO workday_devices (device_id, public_key, fingerprint, label, paired_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (device_id) DO UPDATE SET
             public_key = EXCLUDED.public_key, fingerprint = EXCLUDED.fingerprint,
             label = EXCLUDED.label, paired_by = EXCLUDED.paired_by, paired_at = NOW(),
             revoked_by = NULL, revoked_at = NULL
         RETURNING {COLUMNS}"
    ))
    .bind(&device_id)
    .bind(&public_key)
    .bind(&print)
    .bind(&label)
    .bind(actor())
    .fetch_one(&mut *tx)
    .await?;
    audit_repository::insert_event(
        &mut tx,
        device_event(
            "device_pair",
            &device_id,
            format!("Celular {device_id} vinculado (huella {print})"),
            json!({ "fingerprint": print, "label": label, "repaired": existing.is_some() }),
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(device)
}

pub async fn revoke_device(pool: &PgPool, device_id: &str) -> Result<WorkdayDevice, AppError> {
    let mut tx = pool.begin().await?;
    let device: WorkdayDevice = sqlx::query_as(&format!(
        "UPDATE workday_devices SET revoked_by = $2, revoked_at = NOW()
         WHERE device_id = $1 AND revoked_at IS NULL
         RETURNING {COLUMNS}"
    ))
    .bind(device_id)
    .bind(actor())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("Ese celular no está vinculado"))?;
    audit_repository::insert_event(
        &mut tx,
        device_event(
            "device_revoke",
            device_id,
            format!("Celular {device_id} revocado"),
            json!({ "fingerprint": device.fingerprint }),
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(device)
}

pub async fn set_require_signature(
    pool: &PgPool,
    require_signature: bool,
) -> Result<WorkdaySyncPolicy, AppError> {
    let mut tx = pool.begin().await?;
    let before = get_policy(&mut tx).await?;
    let policy: WorkdaySyncPolicy = sqlx::query_as(
        "UPDATE workday_sync_policy
         SET require_signature = $1, updated_by = $2, updated_at = NOW()
         WHERE id = 1
         RETURNING require_signature, updated_by, updated_at",
    )
    .bind(require_signature)
    .bind(actor())
    .fetch_one(&mut *tx)
    .await?;
    if before.require_signature != require_signature {
        audit_repository::insert_event(
            &mut tx,
            NewAuditEvent {
                entity_type: Some("workday_sync_policy".to_string()),
                entity_id: Some("1".to_string()),
                ..device_event(
                    "sync_policy",
                    "1",
                    if require_signature {
                        "Se exige firma en las jornadas del celular".to_string()
                    } else {
                        "Se aceptan jornadas sin firma".to_string()
                    },
                    json!({ "require_signature": require_signature }),
                )
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(policy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(key: &str, revoked: bool) -> WorkdayDevice {
        WorkdayDevice {
            device_id: "cel-1".into(),
            public_key: key.into(),
            fingerprint: "AAAA-BBBB-CCCC-DDDD".into(),
            label: None,
            paired_by: "admin".into(),
            paired_at: Utc::now(),
            revoked_by: revoked.then(|| "admin".into()),
            revoked_at: revoked.then(Utc::now),
        }
    }

    #[test]
    fn device_status_covers_every_case() {
        assert_eq!(device_status(None, "aa"), DeviceStatus::Unpaired);
        assert_eq!(
            device_status(Some(&device("aa", false)), "aa"),
            DeviceStatus::Paired
        );
        assert_eq!(
            device_status(Some(&device("aa", false)), "bb"),
            DeviceStatus::KeyMismatch
        );
        assert_eq!(
            device_status(Some(&device("aa", true)), "aa"),
            DeviceStatus::Revoked
        );
    }

    #[test]
    fn only_paired_signatures_or_tolerated_unsigned_files_are_accepted() {
        let accepted = |signed, status, require| verdict(signed, status, require, "cel-1", "X").0;
        assert!(accepted(false, None, false));
        assert!(!accepted(false, None, true));
        assert!(accepted(true, Some(DeviceStatus::Paired), true));
        assert!(accepted(true, Some(DeviceStatus::Paired), false));
        for status in [
            DeviceStatus::Unpaired,
            DeviceStatus::KeyMismatch,
            DeviceStatus::Revoked,
        ] {
            assert!(!accepted(true, Some(status), false));
            assert!(!accepted(true, Some(status), true));
        }
    }
}
