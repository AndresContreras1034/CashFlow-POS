//! Celulares que se ven en la carpeta: cada uno deja `jornadas/<ID>/Perfil_<ID>.json`
//! al registrarse y `avances/Avance_<ID>.json` mientras vende.

use serde::{Deserialize, Serialize};

use crate::errors::app_error::AppError;
use crate::modules::drive_sync::{
    scanner::vendor_folder, transport::SyncTransport, DIR_INVENTARIO, DIR_JORNADAS,
};

const DIR_AVANCES: &str = "avances";
const DIR_CONFIGURACION: &str = "configuracion";
const MAX_PROFILE_BYTES: u64 = 4 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PhoneLink {
    pub worker_id: String,
    pub name: String,
    /// Último archivo que el celular escribió (ms desde 1970).
    pub last_seen_ms: i64,
}

#[derive(Deserialize)]
struct Profile {
    format: String,
    id: String,
    name: String,
}

/// Un perfil dañado o que no corresponde a su carpeta se ignora.
pub fn read_phones(transport: &dyn SyncTransport) -> Result<Vec<PhoneLink>, AppError> {
    let jornadas = transport.list(DIR_JORNADAS)?;
    let avances = transport.list(DIR_AVANCES)?;
    let mut phones = Vec::new();
    for entry in &jornadas {
        let parts: Vec<&str> = entry.relative_path.split('/').collect();
        let [_, folder, file] = parts[..] else { continue };
        if file != format!("Perfil_{folder}.json") || entry.online_only || entry.size > MAX_PROFILE_BYTES {
            continue;
        }
        let Ok(bytes) = transport.read(&entry.relative_path) else { continue };
        let Ok(profile) = serde_json::from_slice::<Profile>(&bytes) else { continue };
        let name = profile.name.trim();
        if profile.format != "cashflow-worker-profile"
            || vendor_folder(&profile.id) != folder
            || name.is_empty()
            || name.chars().count() > 100
        {
            continue;
        }
        let own = format!("{DIR_JORNADAS}/{folder}/");
        let advance = format!("{DIR_AVANCES}/Avance_{folder}.json");
        let last_seen_ms = jornadas
            .iter()
            .filter(|e| e.relative_path.starts_with(&own))
            .chain(avances.iter().filter(|e| e.relative_path == advance))
            .map(|e| e.modified_ms)
            .max()
            .unwrap_or(entry.modified_ms);
        phones.push(PhoneLink { worker_id: profile.id, name: name.to_string(), last_seen_ms });
    }
    Ok(phones)
}

/// Quita lo que hace que un celular (o el PC) siga viendo a este vendedor. Las
/// jornadas ya recibidas no se tocan. Devuelve cuántos archivos no se pudieron borrar.
pub fn remove_worker_files(transport: &dyn SyncTransport, worker_id: &str) -> usize {
    let folder = vendor_folder(worker_id);
    let mut failed = 0;
    let mut files = vec![
        format!("{DIR_JORNADAS}/{folder}/Perfil_{folder}.json"),
        format!("{DIR_AVANCES}/Avance_{folder}.json"),
    ];
    for dir in [
        format!("{DIR_CONFIGURACION}/{folder}"),
        format!("{DIR_INVENTARIO}/por_vendedor/{folder}"),
    ] {
        match transport.list(&dir) {
            Ok(entries) => files.extend(entries.into_iter().map(|e| e.relative_path)),
            Err(_) => failed += 1,
        }
    }
    for file in files {
        // Lo que no existe no es un fallo.
        if transport.read(&file).is_ok() && transport.remove(&file).is_err() {
            failed += 1;
        }
    }
    failed
}
