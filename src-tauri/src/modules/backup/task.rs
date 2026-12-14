//! Tarea programada de Windows que hace el backup aunque la app esté cerrada.
//!
//! La tarea ejecuta este mismo programa con `--scheduled-backup` cada hora.
//! Ese modo no abre ventana: decide con `scheduler::run_if_due` (la misma
//! regla que usa la app) y termina. Si no toca, sale sin hacer nada.
use serde::Serialize;

use crate::errors::app_error::AppError;

pub const TASK_NAME: &str = "CashFlow POS - Backup";
pub const SCHEDULED_BACKUP_FLAG: &str = "--scheduled-backup";

#[derive(Debug, Clone, Serialize)]
pub struct BackupTaskStatus {
    /// Solo existe en Windows.
    pub supported: bool,
    pub registered: bool,
    /// La tarea apunta a este mismo ejecutable. Si es `false` estando
    /// registrada, la app se movió o se reinstaló: hay que registrarla otra vez.
    pub points_to_this_app: bool,
    pub executable: Option<String>,
}

/// Extrae el texto de una etiqueta XML simple (`<Command>…</Command>`).
#[cfg_attr(not(windows), allow(dead_code))]
fn xml_value(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(
        xml[start..end]
            .replace("&quot;", "\"")
            .replace("&amp;", "&")
            .trim()
            .trim_matches('"')
            .to_string(),
    )
}

// Solo se usa en Windows (y en las pruebas, en cualquier sistema).
#[cfg_attr(not(windows), allow(dead_code))]
fn same_path(a: &str, b: &str) -> bool {
    a.replace('/', "\\")
        .eq_ignore_ascii_case(&b.replace('/', "\\"))
}

#[cfg(windows)]
mod platform {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Output};

    use super::*;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn schtasks(args: &[&str]) -> Result<Output, AppError> {
        Command::new("schtasks")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| AppError::internal(&format!("No se pudo ejecutar schtasks: {error}")))
    }

    fn current_exe() -> Result<String, AppError> {
        std::env::current_exe()
            .map(|path| path.display().to_string())
            .map_err(|error| {
                AppError::internal(&format!("No se pudo ubicar el ejecutable: {error}"))
            })
    }

    pub fn status() -> Result<BackupTaskStatus, AppError> {
        let output = schtasks(&["/Query", "/TN", TASK_NAME, "/XML"])?;
        if !output.status.success() {
            return Ok(BackupTaskStatus {
                supported: true,
                registered: false,
                points_to_this_app: false,
                executable: None,
            });
        }
        // schtasks /XML devuelve UTF-16 en algunas versiones; se aceptan ambas.
        let bytes = &output.stdout;
        let xml = if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
            let units: Vec<u16> = bytes[2..]
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect();
            String::from_utf16_lossy(&units)
        } else {
            String::from_utf8_lossy(bytes).into_owned()
        };
        let executable = xml_value(&xml, "Command");
        let arguments = xml_value(&xml, "Arguments").unwrap_or_default();
        let this = current_exe()?;
        let points_to_this_app = executable
            .as_deref()
            .is_some_and(|exe| same_path(exe, &this))
            && arguments.contains(SCHEDULED_BACKUP_FLAG);
        Ok(BackupTaskStatus {
            supported: true,
            registered: true,
            points_to_this_app,
            executable,
        })
    }

    pub fn register() -> Result<BackupTaskStatus, AppError> {
        let exe = current_exe()?;
        let command = format!("\"{exe}\" {SCHEDULED_BACKUP_FLAG}");
        // Cada hora, como el usuario actual y solo con su sesión iniciada:
        // así puede leer la contraseña de cifrado del Administrador de
        // credenciales de Windows, igual que la app.
        let output = schtasks(&[
            "/Create", "/F", "/TN", TASK_NAME, "/SC", "HOURLY", "/MO", "1", "/TR", &command,
        ])?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(AppError::internal(&format!(
                "Windows no aceptó la tarea programada: {detail}"
            )));
        }
        status()
    }

    pub fn remove() -> Result<BackupTaskStatus, AppError> {
        let output = schtasks(&["/Delete", "/F", "/TN", TASK_NAME])?;
        if !output.status.success() && status()?.registered {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(AppError::internal(&format!(
                "No se pudo quitar la tarea programada: {detail}"
            )));
        }
        status()
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    fn unsupported() -> BackupTaskStatus {
        BackupTaskStatus {
            supported: false,
            registered: false,
            points_to_this_app: false,
            executable: None,
        }
    }

    pub fn status() -> Result<BackupTaskStatus, AppError> {
        Ok(unsupported())
    }

    pub fn register() -> Result<BackupTaskStatus, AppError> {
        Err(AppError::validation(
            "La tarea programada solo está disponible en Windows",
        ))
    }

    pub fn remove() -> Result<BackupTaskStatus, AppError> {
        Ok(unsupported())
    }
}

pub use platform::{register, remove, status};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_command_and_arguments_from_task_xml() {
        let xml = r#"<Task><Actions><Exec>
            <Command>"C:\Program Files\CashFlow POS\pos.exe"</Command>
            <Arguments>--scheduled-backup</Arguments>
        </Exec></Actions></Task>"#;
        assert_eq!(
            xml_value(xml, "Command").as_deref(),
            Some(r"C:\Program Files\CashFlow POS\pos.exe")
        );
        assert_eq!(
            xml_value(xml, "Arguments").as_deref(),
            Some("--scheduled-backup")
        );
        assert_eq!(xml_value(xml, "Missing"), None);
    }

    #[test]
    fn paths_compare_without_case_or_slash_differences() {
        assert!(same_path(r"C:\App\pos.exe", "c:/app/POS.EXE"));
        assert!(!same_path(r"C:\App\pos.exe", r"C:\Otra\pos.exe"));
    }
}
