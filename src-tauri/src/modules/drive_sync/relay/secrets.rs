//! Claves del PC para el relé: Ed25519 (firma de peticiones) y X25519 (sobres). Viven SOLO en el
//! Administrador de credenciales de Windows, igual que la clave de Drive: nunca en la base, ni
//! en archivos, ni en registros, ni en el frontend. Las X25519 anteriores se conservan para
//! descifrar la cola que quedó cifrada con ellas.

use std::sync::Mutex;

use keyring::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use super::wire::{b64, unb64_array};
use crate::errors::app_error::AppError;

const SERVICE: &str = "CashFlow-POS";
const ACCOUNT: &str = "relay_keys";
/// Cuántas claves X25519 anteriores se guardan (cabe de sobra en el límite de Windows).
const MAX_OLD_X: usize = 4;

pub trait SecretStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, AppError>;
    fn set(&self, value: &str) -> Result<(), AppError>;
    fn delete(&self) -> Result<(), AppError>;
}

/// Administrador de credenciales de Windows. Los errores son mensajes fijos: el texto del
/// almacén jamás se muestra.
pub struct KeyringStore;

fn entry() -> Result<Entry, AppError> {
    Entry::new(SERVICE, ACCOUNT).map_err(|_| AppError::internal("No se pudo acceder al almacén de credenciales de Windows"))
}

impl SecretStore for KeyringStore {
    fn get(&self) -> Result<Option<String>, AppError> {
        match entry()?.get_password() {
            Ok(value) => Ok(Some(value).filter(|v| !v.trim().is_empty())),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(_) => Err(AppError::internal("No se pudo leer la clave guardada del relé")),
        }
    }
    fn set(&self, value: &str) -> Result<(), AppError> {
        entry()?.set_password(value).map_err(|_| AppError::internal("No se pudo guardar la clave del relé en Windows"))
    }
    fn delete(&self) -> Result<(), AppError> {
        match entry()?.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(_) => Err(AppError::internal("No se pudo borrar la clave guardada del relé")),
        }
    }
}

/// En memoria, para pruebas (las pruebas nunca tocan el Administrador de credenciales real).
#[derive(Default)]
pub struct MemStore(Mutex<Option<String>>);

impl SecretStore for MemStore {
    fn get(&self) -> Result<Option<String>, AppError> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn set(&self, value: &str) -> Result<(), AppError> {
        *self.0.lock().unwrap() = Some(value.to_string());
        Ok(())
    }
    fn delete(&self) -> Result<(), AppError> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
struct Blob {
    ed: String,
    /// La X25519 vigente primero, luego las anteriores.
    x: Vec<String>,
    /// Rotación en curso (se guarda ANTES de pedirla al relé para no perder la clave nueva).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_ed: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_x: Option<String>,
}

pub struct Keys {
    pub ed: [u8; 32],
    pub x: Vec<[u8; 32]>,
    pub pending: Option<([u8; 32], [u8; 32])>,
}

impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Keys").field("ed", &"***").field("x", &format_args!("{} clave(s)", self.x.len())).finish()
    }
}

impl Drop for Keys {
    fn drop(&mut self) {
        self.ed.zeroize();
        for key in &mut self.x {
            key.zeroize();
        }
        if let Some((ed, x)) = &mut self.pending {
            ed.zeroize();
            x.zeroize();
        }
    }
}

fn random32() -> [u8; 32] {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes
}

impl Keys {
    pub fn generate() -> Self {
        Self { ed: random32(), x: vec![random32()], pending: None }
    }

    pub fn current_x(&self) -> [u8; 32] {
        self.x[0]
    }

    fn to_json(&self) -> String {
        let blob = Blob {
            ed: b64(&self.ed),
            x: self.x.iter().map(|k| b64(k)).collect(),
            pending_ed: self.pending.as_ref().map(|(ed, _)| b64(ed)),
            pending_x: self.pending.as_ref().map(|(_, x)| b64(x)),
        };
        serde_json::to_string(&blob).unwrap_or_default()
    }

    fn from_json(text: &str) -> Option<Self> {
        let blob: Blob = serde_json::from_str(text).ok()?;
        let x: Vec<[u8; 32]> = blob.x.iter().map(|k| unb64_array(k)).collect::<Option<_>>()?;
        if x.is_empty() {
            return None;
        }
        let pending = match (blob.pending_ed, blob.pending_x) {
            (Some(ed), Some(px)) => Some((unb64_array(&ed)?, unb64_array(&px)?)),
            _ => None,
        };
        Some(Self { ed: unb64_array(&blob.ed)?, x, pending })
    }

    pub fn load(store: &dyn SecretStore) -> Result<Option<Self>, AppError> {
        match store.get()? {
            None => Ok(None),
            Some(text) => Self::from_json(&text)
                .map(Some)
                .ok_or_else(|| AppError::internal("La clave guardada del relé está dañada. Quita la conexión y regístrala de nuevo.")),
        }
    }

    pub fn save(&self, store: &dyn SecretStore) -> Result<(), AppError> {
        store.set(&self.to_json())
    }

    /// Prepara una rotación: guarda las claves nuevas como pendientes y las devuelve.
    pub fn begin_rotation(&mut self, store: &dyn SecretStore) -> Result<([u8; 32], [u8; 32]), AppError> {
        let pending = (random32(), random32());
        self.pending = Some(pending);
        self.save(store)?;
        Ok(pending)
    }

    /// El relé aceptó la rotación: las pendientes pasan a vigentes y la X25519 anterior se conserva.
    pub fn commit_rotation(&mut self, store: &dyn SecretStore) -> Result<(), AppError> {
        if let Some((ed, x)) = self.pending.take() {
            self.ed = ed;
            self.x.insert(0, x);
            self.x.truncate(1 + MAX_OLD_X);
        }
        self.save(store)
    }

    /// El relé no aceptó la rotación: se descartan las pendientes.
    pub fn abort_rotation(&mut self, store: &dyn SecretStore) -> Result<(), AppError> {
        self.pending = None;
        self.save(store)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn las_claves_se_guardan_y_se_leen_sin_mostrarse() {
        let store = MemStore::default();
        assert!(Keys::load(&store).unwrap().is_none());
        let keys = Keys::generate();
        keys.save(&store).unwrap();
        let back = Keys::load(&store).unwrap().unwrap();
        assert_eq!(back.ed, keys.ed);
        assert_eq!(back.x, keys.x);
        let shown = format!("{back:?}");
        assert!(!shown.contains(&b64(&back.ed)), "{shown}");
        assert!(shown.contains("***"));
    }

    #[test]
    fn la_rotacion_conserva_la_x25519_anterior_y_se_puede_abortar() {
        let store = MemStore::default();
        let mut keys = Keys::generate();
        keys.save(&store).unwrap();
        let (old_ed, old_x) = (keys.ed, keys.current_x());
        let (new_ed, new_x) = keys.begin_rotation(&store).unwrap();
        // Con la rotación a medias, las claves nuevas ya están a salvo en el almacén.
        let mid = Keys::load(&store).unwrap().unwrap();
        assert_eq!(mid.pending, Some((new_ed, new_x)));
        assert_eq!(mid.ed, old_ed);
        keys.abort_rotation(&store).unwrap();
        assert_eq!(Keys::load(&store).unwrap().unwrap().pending, None);
        let (new_ed, new_x) = keys.begin_rotation(&store).unwrap();
        keys.commit_rotation(&store).unwrap();
        let done = Keys::load(&store).unwrap().unwrap();
        assert_eq!((done.ed, done.x.clone()), (new_ed, vec![new_x, old_x]));
        assert_ne!(done.ed, old_ed);
    }

    #[test]
    fn un_almacen_danado_da_un_error_claro_sin_el_contenido() {
        let store = MemStore::default();
        store.set("{ esto no son claves").unwrap();
        let error = Keys::load(&store).unwrap_err().to_string();
        assert!(error.contains("dañada") && !error.contains("esto no son"), "{error}");
    }

    #[test]
    fn las_claves_anteriores_tienen_tope() {
        let store = MemStore::default();
        let mut keys = Keys::generate();
        for _ in 0..10 {
            keys.begin_rotation(&store).unwrap();
            keys.commit_rotation(&store).unwrap();
        }
        assert_eq!(keys.x.len(), 1 + MAX_OLD_X);
        assert!(store.get().unwrap().unwrap().len() < 1000, "debe caber en el límite de Windows");
    }
}
