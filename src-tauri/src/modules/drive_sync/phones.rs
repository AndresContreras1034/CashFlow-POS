//! Celulares que se ven en la carpeta: cada uno deja `jornadas/<ID>/Perfil_<ID>.json`
//! al registrarse y `avances/Avance_<ID>.json` mientras vende.

use serde::{Deserialize, Serialize};

use crate::errors::app_error::AppError;
use crate::modules::drive_sync::{
    scanner::vendor_folder,
    transport::{RemoteEntry, SyncTransport}, DIR_INVENTARIO, DIR_JORNADAS,
};

const DIR_AVANCES: &str = "avances";
const DIR_CONFIGURACION: &str = "configuracion";
const MAX_PROFILE_BYTES: u64 = 4 * 1024;
/// Un día largo de ruta (cientos de ventas y visitas) cabe de sobra.
const MAX_LIVE_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PhoneLink {
    pub worker_id: String,
    /// Solo lo trae el celular que se registró solo (con perfil).
    pub name: Option<String>,
    /// Último archivo que el celular escribió (ms desde 1970).
    pub last_seen_ms: i64,
    pub location: Option<PhoneLocation>,
    /// Lo que lleva hoy, antes de cerrar la jornada.
    pub live: Option<LiveDay>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveDay {
    pub day: String,
    pub sales: Vec<LiveSale>,
    pub visits: Vec<LiveVisit>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveSale {
    pub at: String,
    pub store: String,
    pub total: i64,
    pub items: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveVisit {
    pub at: String,
    pub store: String,
    pub outcome: String,
}

#[derive(Deserialize)]
struct LiveFile {
    format: String,
    worker_id: String,
    #[serde(flatten)]
    day: LiveDay,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PhoneLocation {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy_m: f64,
    pub captured_at_ms: i64,
}

#[derive(Deserialize)]
struct Profile {
    format: String,
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct LocationFile {
    format: String,
    worker_id: String,
    latitude: f64,
    longitude: f64,
    accuracy_m: f64,
    captured_at: chrono::DateTime<chrono::Utc>,
}

/// Un JSON pequeño de la carpeta; dañado o demasiado grande, se ignora.
fn small<T: serde::de::DeserializeOwned>(
    fetched: &std::collections::HashMap<String, Vec<u8>>,
    entry: Option<&RemoteEntry>,
    max: u64,
) -> Option<T> {
    let entry = entry.filter(|e| e.size <= max)?;
    serde_json::from_slice(fetched.get(&entry.relative_path)?).ok()
}

/// Cada carpeta de `jornadas/` o avance es un celular que ha escrito alguna vez.
pub fn read_phones(transport: &dyn SyncTransport) -> Result<Vec<PhoneLink>, AppError> {
    // Las dos carpetas se piden juntas (una sola llamada).
    let mut listed = transport.list_many(&[DIR_JORNADAS.to_string(), DIR_AVANCES.to_string()]).into_iter();
    let jornadas = listed.next().ok_or_else(|| AppError::internal("Sin lista de jornadas"))??;
    let avances = listed.next().ok_or_else(|| AppError::internal("Sin lista de avances"))??;
    let mut folders = std::collections::BTreeSet::new();
    for entry in &jornadas {
        if let [_, folder, _] = entry.relative_path.split('/').collect::<Vec<_>>()[..] {
            folders.insert(folder.to_string());
        }
    }
    for entry in &avances {
        if let Some(folder) = entry
            .relative_path
            .strip_prefix("avances/Avance_")
            .and_then(|rest| rest.strip_suffix(".json"))
        {
            folders.insert(folder.to_string());
        }
    }
    // Perfil, ubicación y «en vivo» de todos los celulares se piden juntos (una sola llamada).
    let sizes: std::collections::HashMap<&str, u64> =
        jornadas.iter().map(|e| (e.relative_path.as_str(), e.size)).collect();
    let mut wanted: Vec<String> = Vec::new();
    for folder in &folders {
        for (file, max) in [
            (format!("Perfil_{folder}.json"), MAX_PROFILE_BYTES),
            (format!("Ubicacion_{folder}.json"), MAX_PROFILE_BYTES),
            (format!("EnVivo_{folder}.json"), MAX_LIVE_BYTES),
        ] {
            let path = format!("{DIR_JORNADAS}/{folder}/{file}");
            if sizes.get(path.as_str()).is_some_and(|size| *size <= max) {
                wanted.push(path);
            }
        }
    }
    let fetched: std::collections::HashMap<String, Vec<u8>> = wanted
        .iter()
        .cloned()
        .zip(transport.read_many(&wanted))
        .filter_map(|(path, bytes)| bytes.ok().map(|b| (path, b)))
        .collect();
    let mut phones = Vec::new();
    for folder in folders {
        let own = format!("{DIR_JORNADAS}/{folder}/");
        let advance = format!("{DIR_AVANCES}/Avance_{folder}.json");
        let files: Vec<&RemoteEntry> = jornadas
            .iter()
            .filter(|e| e.relative_path.starts_with(&own))
            .chain(avances.iter().filter(|e| e.relative_path == advance))
            .collect();
        let Some(last_seen_ms) = files.iter().map(|e| e.modified_ms).max() else { continue };
        let find = |file: String| files.iter().copied().find(|e| e.relative_path == format!("{own}{file}"));
        let profile: Option<Profile> = small(&fetched, find(format!("Perfil_{folder}.json")), MAX_PROFILE_BYTES).filter(|p: &Profile| {
            p.format == "cashflow-worker-profile"
                && vendor_folder(&p.id) == folder
                && !p.name.trim().is_empty()
                && p.name.trim().chars().count() <= 100
        });
        let location: Option<LocationFile> =
            small(&fetched, find(format!("Ubicacion_{folder}.json")), MAX_PROFILE_BYTES).filter(|l: &LocationFile| {
                l.format == "cashflow-location"
                    && vendor_folder(&l.worker_id) == folder
                    && (-90.0..=90.0).contains(&l.latitude)
                    && (-180.0..=180.0).contains(&l.longitude)
                    && l.accuracy_m >= 0.0
            });
        let live = small::<LiveFile>(&fetched, find(format!("EnVivo_{folder}.json")), MAX_LIVE_BYTES)
            .filter(|l| l.format == "cashflow-live" && vendor_folder(&l.worker_id) == folder)
            .map(|l| l.day);
        phones.push(PhoneLink {
            worker_id: profile
                .as_ref()
                .map(|p| p.id.clone())
                .or_else(|| location.as_ref().map(|l| l.worker_id.clone()))
                .unwrap_or_else(|| folder.clone()),
            name: profile.map(|p| p.name.trim().to_string()),
            last_seen_ms,
            live,
            location: location.map(|l| PhoneLocation {
                latitude: l.latitude,
                longitude: l.longitude,
                accuracy_m: l.accuracy_m,
                captured_at_ms: l.captured_at.timestamp_millis(),
            }),
        });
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
        format!("{DIR_JORNADAS}/{folder}/Ubicacion_{folder}.json"),
        format!("{DIR_JORNADAS}/{folder}/EnVivo_{folder}.json"),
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
