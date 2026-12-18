//! Transporte sobre una carpeta local (la que sincroniza Drive para escritorio).

use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use super::transport::{RemoteEntry, SyncTransport};
use crate::errors::app_error::AppError;

pub struct LocalFolderTransport {
    root: PathBuf,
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
        Ok(self.root.join(rel))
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
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, bytes).map_err(|e| io_err("No se pudo escribir el archivo", e))?;
        std::fs::rename(&tmp, &path).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            io_err("No se pudo renombrar el archivo", e)
        })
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
        std::fs::write(&dst, &bytes).map_err(|e| io_err("No se pudo copiar el archivo", e))?;
        let copied = std::fs::read(&dst).map_err(|e| io_err("No se pudo verificar la copia", e))?;
        if sha256_hex(&copied) != expected {
            let _ = std::fs::remove_file(&dst);
            return Err(AppError::Internal(
                "La copia no coincide con el original; el archivo no se movió".into(),
            ));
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
}
