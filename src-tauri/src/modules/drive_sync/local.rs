//! Transporte sobre una carpeta local (la que sincroniza Drive para escritorio).

use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use super::transport::{RemoteEntry, SyncTransport};
use crate::errors::app_error::AppError;

#[derive(Clone)]
pub struct LocalFolderTransport {
    root: PathBuf,
}

/// Corre E/S de archivos en un hilo aparte: con carpetas grandes o archivos de
/// Drive «solo en línea» (que se descargan al abrirse), hacerlo en el hilo
/// async congelaría las demás tareas de la app.
pub async fn blocking<T, F>(work: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Internal(format!("Tarea de archivos interrumpida: {e}")))?
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn io_err(context: &str, e: std::io::Error) -> AppError {
    AppError::Internal(format!("{context}: {e}"))
}

#[cfg(windows)]
fn is_online_only(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x40000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x400000;
    meta.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
}
#[cfg(not(windows))]
fn is_online_only(_meta: &std::fs::Metadata) -> bool {
    false
}

/// Nombre temporal junto al destino: `<archivo>.<id>.tmp`.
fn tmp_path_for(path: &Path) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(format!(".{}.tmp", uuid::Uuid::new_v4().simple()));
    path.with_file_name(name)
}

/// Escribe y fuerza el volcado a disco antes de dar el archivo por escrito.
fn write_synced(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    use std::io::Write;
    let mut file = std::fs::File::create(path).map_err(|e| io_err("No se pudo escribir el archivo", e))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|e| io_err("No se pudo escribir el archivo", e))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let tmp = tmp_path_for(path);
    let result = write_synced(&tmp, bytes)
        .and_then(|()| std::fs::rename(&tmp, path).map_err(|e| io_err("No se pudo renombrar el archivo", e)));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

impl LocalFolderTransport {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Resuelve una ruta relativa rechazando `..`, rutas absolutas y `\`.
    fn resolve(&self, relative: &str) -> Result<PathBuf, AppError> {
        if relative.contains('\\') || relative.contains(':') {
            return Err(AppError::validation("Ruta de sincronización no válida"));
        }
        let rel = Path::new(relative);
        if rel
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err(AppError::validation("Ruta de sincronización no válida"));
        }
        let path = self.root.join(rel);
        self.ensure_no_links(rel)?;
        Ok(path)
    }

    /// Rechaza enlaces simbólicos y junctions dentro de la raíz: sin esto, una
    /// carpeta enlazada hacia afuera haría que leer, mover o BORRAR salga de la
    /// carpeta de sincronización. Solo se miran los componentes bajo la raíz
    /// (la raíz misma la eligió el usuario). `symlink_metadata` no confunde con
    /// enlaces los archivos «solo en línea» de Drive, que no son symlinks.
    fn ensure_no_links(&self, relative: &Path) -> Result<(), AppError> {
        let mut current = self.root.clone();
        for component in relative.components() {
            current.push(component);
            match std::fs::symlink_metadata(&current) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(AppError::validation(
                        "La carpeta de sincronización contiene un acceso directo o enlace, que no se admite",
                    ));
                }
                Ok(_) => {}
                // Lo que no existe aún (se va a crear) no puede ser un enlace.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(io_err("No se pudo comprobar la ruta", e)),
            }
        }
        Ok(())
    }

    fn walk(&self, dir: &Path, out: &mut Vec<RemoteEntry>) -> Result<(), AppError> {
        let read = match std::fs::read_dir(dir) {
            Ok(r) => r,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(io_err("No se pudo leer la carpeta", e)),
        };
        for entry in read.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                self.walk(&path, out)?;
            } else if meta.is_file() {
                let Ok(rel) = path.strip_prefix(&self.root) else { continue };
                let relative_path = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/");
                let modified_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                out.push(RemoteEntry {
                    relative_path,
                    size: meta.len(),
                    modified_ms,
                    online_only: is_online_only(&meta),
                });
            }
        }
        Ok(())
    }
}

impl SyncTransport for LocalFolderTransport {
    fn list(&self, prefix: &str) -> Result<Vec<RemoteEntry>, AppError> {
        let dir = self.resolve(prefix)?;
        let mut out = Vec::new();
        self.walk(&dir, &mut out)?;
        out.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
        Ok(out)
    }

    fn read(&self, relative_path: &str) -> Result<Vec<u8>, AppError> {
        std::fs::read(self.resolve(relative_path)?).map_err(|e| io_err("No se pudo leer el archivo", e))
    }

    fn write(&self, relative_path: &str, bytes: &[u8]) -> Result<(), AppError> {
        let path = self.resolve(relative_path)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| io_err("No se pudo crear la carpeta", e))?;
        }
        // Escritura atómica: .tmp (que el escáner ignora) y renombrar.
        write_atomic(&path, bytes)
    }

    fn remove(&self, relative_path: &str) -> Result<(), AppError> {
        std::fs::remove_file(self.resolve(relative_path)?).map_err(|e| io_err("No se pudo borrar el archivo", e))
    }

    fn move_verified(&self, from: &str, to: &str) -> Result<(), AppError> {
        let src = self.resolve(from)?;
        let dst = self.resolve(to)?;
        let bytes = std::fs::read(&src).map_err(|e| io_err("No se pudo leer el origen", e))?;
        let expected = sha256_hex(&bytes);
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent).map_err(|e| io_err("No se pudo crear la carpeta", e))?;
        }
        // Atómico: se copia a un .tmp (que el escáner y Drive no toman por un
        // archivo real), se verifica y SOLO ENTONCES aparece con su nombre final.
        // Así un corte a mitad nunca deja un destino a medias. Si el corte llega
        // entre el renombrado y el borrado, quedan dos copias idénticas: el
        // origen se vuelve a mover en el siguiente ciclo (mismo hash).
        let tmp = tmp_path_for(&dst);
        let result = (|| {
            write_synced(&tmp, &bytes)?;
            let copied = std::fs::read(&tmp).map_err(|e| io_err("No se pudo verificar la copia", e))?;
            if sha256_hex(&copied) != expected {
                return Err(AppError::Internal(
                    "La copia no coincide con el original; el archivo no se movió".into(),
                ));
            }
            std::fs::rename(&tmp, &dst).map_err(|e| io_err("No se pudo finalizar la copia", e))
        })();
        if let Err(e) = result {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        std::fs::remove_file(&src).map_err(|e| io_err("No se pudo borrar el origen", e))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cashflow-drive-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rechaza_rutas_peligrosas() {
        let t = LocalFolderTransport::new(temp_root());
        for bad in ["../x.json", "a/../../x.json", "/abs.json", "a\\b.json", "C:/x.json"] {
            assert!(t.read(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn escribe_lista_y_mueve_verificando() {
        let root = temp_root();
        let t = LocalFolderTransport::new(&root);
        t.write("jornadas/v1/a.json", b"{}").unwrap();
        let listed = t.list("jornadas").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].relative_path, "jornadas/v1/a.json");
        t.move_verified("jornadas/v1/a.json", "procesadas/v1/2026-12/a.json").unwrap();
        assert!(t.list("jornadas").unwrap().is_empty());
        assert_eq!(t.read("procesadas/v1/2026-12/a.json").unwrap(), b"{}");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn si_falla_la_copia_no_se_borra_el_origen() {
        let root = temp_root();
        let t = LocalFolderTransport::new(&root);
        t.write("jornadas/v1/a.json", b"{}").unwrap();
        // El destino es una carpeta existente: la copia falla.
        std::fs::create_dir_all(root.join("procesadas/x.json")).unwrap();
        assert!(t.move_verified("jornadas/v1/a.json", "procesadas/x.json").is_err());
        assert_eq!(t.read("jornadas/v1/a.json").unwrap(), b"{}");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn mover_no_deja_temporales_ni_destino_a_medias() {
        let root = temp_root();
        let t = LocalFolderTransport::new(&root);
        t.write("jornadas/a.json", b"{\"x\":1}").unwrap();
        t.move_verified("jornadas/a.json", "procesadas/a.json").unwrap();
        let names: Vec<String> = t
            .list("procesadas")
            .unwrap()
            .into_iter()
            .map(|e| e.relative_path)
            .collect();
        assert_eq!(names, vec!["procesadas/a.json".to_string()]);
        assert!(t.list("jornadas").unwrap().is_empty());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn fallo_al_mover_no_deja_temporal() {
        let root = temp_root();
        let t = LocalFolderTransport::new(&root);
        t.write("jornadas/a.json", b"{}").unwrap();
        std::fs::create_dir_all(root.join("procesadas/a.json")).unwrap();
        assert!(t.move_verified("jornadas/a.json", "procesadas/a.json").is_err());
        let leftovers: Vec<_> = std::fs::read_dir(root.join("procesadas"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        assert_eq!(t.read("jornadas/a.json").unwrap(), b"{}");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn rechaza_enlaces_dentro_de_la_raiz() {
        let root = temp_root();
        let outside = temp_root();
        std::fs::write(outside.join("secreto.json"), b"{}").unwrap();
        std::fs::create_dir_all(root.join("jornadas")).unwrap();
        let link = root.join("jornadas/enlace");
        #[cfg(unix)]
        let created = std::os::unix::fs::symlink(&outside, &link).is_ok();
        #[cfg(windows)]
        let created = std::os::windows::fs::symlink_dir(&outside, &link).is_ok();
        if !created {
            // Sin permiso para crear enlaces (Windows sin modo desarrollador).
            return;
        }
        let t = LocalFolderTransport::new(&root);
        assert!(t.read("jornadas/enlace/secreto.json").is_err());
        assert!(t.remove("jornadas/enlace/secreto.json").is_err());
        assert!(outside.join("secreto.json").exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }
}
