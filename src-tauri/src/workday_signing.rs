//! Firma de jornadas del celular (Ed25519).
//!
//! El formato lo fija `docs/FIRMA-JORNADAS.md` (rama del PC): el celular firma
//! el `WorkdayExport` **como texto** y lo envuelve; el PC solo acepta el archivo
//! si sale tal cual de un celular que alguien vinculó.
//!
//! Solo se usa en Android. También se compila en las pruebas para que la CI,
//! que corre en escritorio, revise este código.

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Mutex;

use ed25519_dalek::{Signer, SigningKey};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::Manager;

/// Android no copia `no_backup` en sus respaldos automáticos: la clave privada
/// no sale del celular.
const KEY_DIR: &str = "no_backup";
const KEY_FILE: &str = "workday-signing.key";

/// Dos órdenes a la vez no deben crear dos claves distintas.
static KEY_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize)]
pub struct SignedWorkday {
    pub format: &'static str,
    pub format_version: u8,
    pub algorithm: &'static str,
    pub public_key: String,
    pub signature: String,
    pub payload: String,
}

/// Lee la clave del celular o la crea la primera vez.
///
/// Si el archivo existe pero está dañado, falla: crear otra en silencio haría
/// que el PC rechazara las jornadas sin que nadie supiera por qué.
fn load_or_create_key(data_dir: &Path) -> Result<SigningKey, String> {
    let _guard = KEY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = data_dir.join(KEY_DIR);
    let path = dir.join(KEY_FILE);
    match fs::read(&path) {
        Ok(bytes) => {
            let seed: [u8; 32] = bytes
                .try_into()
                .map_err(|_| "La clave de firma de este celular está dañada".to_string())?;
            Ok(SigningKey::from_bytes(&seed))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let mut seed = [0u8; 32];
            getrandom::fill(&mut seed)
                .map_err(|error| format!("No se pudo crear la clave de firma: {error}"))?;
            store_key(&dir, &seed)
                .map_err(|error| format!("No se pudo guardar la clave de firma: {error}"))?;
            Ok(SigningKey::from_bytes(&seed))
        }
        Err(error) => Err(format!("No se pudo leer la clave de firma: {error}")),
    }
}

/// Guarda la clave de forma que un apagón no la deje vacía ni a medias: se
/// escribe aparte, se asegura en disco y solo entonces toma su nombre.
fn store_key(dir: &Path, seed: &[u8; 32]) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let temporary = dir.join(format!("{KEY_FILE}.tmp"));
    let mut file = fs::File::create(&temporary)?;
    file.write_all(seed)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, dir.join(KEY_FILE))?;
    // El nombre nuevo vive en la carpeta: en Android hay que asegurarla también.
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}

/// Huella que se compara al vincular: 16 hex del SHA-256 en grupos de 4.
fn fingerprint(key: &SigningKey) -> String {
    let digest = hex::encode_upper(Sha256::digest(key.verifying_key().to_bytes()));
    digest.as_bytes()[..16]
        .chunks(4)
        .map(String::from_utf8_lossy)
        .collect::<Vec<_>>()
        .join("-")
}

fn sign(key: &SigningKey, workday_json: String) -> SignedWorkday {
    SignedWorkday {
        format: "cashflow-signed-workday",
        format_version: 1,
        algorithm: "ed25519",
        public_key: hex::encode(key.verifying_key().to_bytes()),
        signature: hex::encode(key.sign(workday_json.as_bytes()).to_bytes()),
        payload: workday_json,
    }
}

/// Firma de una petición al relé (`rele-render/docs/CONTRATO.md` §2): la misma clave que firma las
/// jornadas identifica al celular ante el relé.
#[derive(Debug, Serialize)]
pub struct RelaySignature {
    pub public_key: String,
    pub signature: String,
}

/// Prefijo de la cadena canónica del relé. Solo se firma texto que empiece así: una jornada es JSON
/// (empieza por `{`), de modo que esta orden no puede usarse para fabricar una jornada firmada.
const RELAY_PREFIX: &str = "RELE1\n";

fn relay_sign_message(key: &SigningKey, message: &str) -> Result<RelaySignature, String> {
    if !message.starts_with(RELAY_PREFIX) {
        return Err("Solo se firman peticiones del relé".to_string());
    }
    Ok(RelaySignature {
        public_key: hex::encode(key.verifying_key().to_bytes()),
        signature: hex::encode(key.sign(message.as_bytes()).to_bytes()),
    })
}

fn device_key(app: &tauri::AppHandle) -> Result<SigningKey, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    load_or_create_key(&data_dir)
}

#[tauri::command]
pub fn sign_workday(app: tauri::AppHandle, workday_json: String) -> Result<SignedWorkday, String> {
    Ok(sign(&device_key(&app)?, workday_json))
}

#[tauri::command]
pub fn relay_sign(app: tauri::AppHandle, message: String) -> Result<RelaySignature, String> {
    relay_sign_message(&device_key(&app)?, &message)
}

#[tauri::command]
pub fn workday_key_fingerprint(app: tauri::AppHandle) -> Result<String, String> {
    Ok(fingerprint(&device_key(&app)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Carpeta temporal propia de cada prueba.
    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("cashflow-sign-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    /// Valores calculados con `node:crypto`, otra implementación de Ed25519.
    #[test]
    fn matches_an_independent_implementation() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let payload = r#"{"schema_version":1,"export_id":"exp-1","worker":"Ñandú"}"#;
        let signed = sign(&key, payload.to_string());

        assert_eq!(
            signed.public_key,
            "ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c"
        );
        assert_eq!(
            signed.signature,
            "39c7bdd996ce478b1650802e74db919a466790f2d7e4721107cec971f60da341\
             cc335fa216e954240a4ca5a45b6a74f79bd207b717cb4bfcdc1b3ce2e8f6160b"
        );
        assert_eq!(signed.payload, payload);
        assert_eq!(fingerprint(&key), "FE81-2C12-F3AB-4CE6");
    }

    #[test]
    fn relay_requests_are_signed_but_workdays_are_refused() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let message = "RELE1\nGET\n/v1/status\nabc\n1\nn\nd";
        let signed = relay_sign_message(&key, message).expect("firmar");
        assert_eq!(signed.public_key, hex::encode(key.verifying_key().to_bytes()));
        assert_eq!(signed.signature, hex::encode(key.sign(message.as_bytes()).to_bytes()));
        assert!(relay_sign_message(&key, r#"{"schema_version":1}"#).is_err());
        assert!(relay_sign_message(&key, "xRELE1\n").is_err());
    }

    #[test]
    fn the_key_is_created_once_and_reused() {
        let dir = scratch("reuse");
        let first = load_or_create_key(&dir).expect("crear");
        let second = load_or_create_key(&dir).expect("releer");

        assert_eq!(first.to_bytes(), second.to_bytes());
        assert!(dir.join(KEY_DIR).join(KEY_FILE).is_file());
        fs::remove_dir_all(&dir).expect("limpiar");
    }

    /// Un apagón antes de renombrar deja el temporal; no debe estorbar.
    #[test]
    fn an_interrupted_write_is_recovered() {
        let dir = scratch("interrupted");
        let temporary = dir.join(KEY_DIR).join(format!("{KEY_FILE}.tmp"));
        fs::create_dir_all(dir.join(KEY_DIR)).expect("carpeta");
        fs::write(&temporary, b"media").expect("escribir");

        let key = load_or_create_key(&dir).expect("crear");

        assert_eq!(
            fs::read(dir.join(KEY_DIR).join(KEY_FILE)).expect("leer"),
            key.to_bytes()
        );
        assert!(!temporary.exists());
        fs::remove_dir_all(&dir).expect("limpiar");
    }

    #[test]
    fn a_damaged_key_is_not_replaced() {
        let dir = scratch("damaged");
        fs::create_dir_all(dir.join(KEY_DIR)).expect("carpeta");
        fs::write(dir.join(KEY_DIR).join(KEY_FILE), b"corta").expect("escribir");

        assert!(load_or_create_key(&dir).is_err());
        assert_eq!(
            fs::read(dir.join(KEY_DIR).join(KEY_FILE)).expect("leer"),
            b"corta"
        );
        fs::remove_dir_all(&dir).expect("limpiar");
    }

    /// El registro de órdenes solo se compila en Android; aquí se comprueba que
    /// los tipos encajan (no se ejecuta).
    #[allow(dead_code)]
    fn commands_can_be_registered() {
        let _ = tauri::Builder::default().invoke_handler(tauri::generate_handler![
            sign_workday,
            relay_sign,
            workday_key_fingerprint
        ]);
    }
}
