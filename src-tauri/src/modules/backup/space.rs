//! P2: espacio libre mínimo antes de respaldar. Sin dependencias nuevas: se consulta al sistema operativo
//! (PowerShell/.NET `DriveInfo` en Windows, `df` en el resto). Si no se puede saber (ruta de red, comando
//! ausente) NO se bloquea el respaldo: se avisa en el registro y se sigue.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

/// Margen sobre el tamaño de la base: el volcado comprimido suele pesar menos, pero se prefiere pecar de prudente.
const MARGIN_NUM: u64 = 12;
const MARGIN_DEN: u64 = 10;
/// Mínimo absoluto aunque la base sea diminuta.
const MIN_FREE: u64 = 64 * 1024 * 1024;

/// Bytes que necesita un respaldo de una base de `db_bytes`.
pub fn required_bytes(db_bytes: u64) -> u64 {
    (db_bytes.saturating_mul(MARGIN_NUM) / MARGIN_DEN).max(MIN_FREE)
}

/// «1,2 GB» / «350 MB» para los mensajes.
pub fn human(bytes: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= GB { format!("{:.1} GB", b / GB) } else { format!("{:.0} MB", b / MB) }
}

/// Un volumen y lo que se va a escribir en él.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Need {
    pub volume: String,
    pub required: u64,
    pub what: &'static str,
}

/// Une las necesidades que caen en el MISMO volumen (p. ej. temporal y destino en C:) para sumarlas.
pub fn merge(needs: Vec<Need>) -> Vec<Need> {
    let mut merged: Vec<Need> = Vec::new();
    for need in needs {
        match merged.iter_mut().find(|m| m.volume == need.volume) {
            Some(existing) => {
                existing.required += need.required;
                existing.what = "los archivos temporales y el backup";
            }
            None => merged.push(need),
        }
    }
    merged
}

/// Compara lo que hace falta con lo que hay libre. `free` = `None` → no se pudo medir: pasa.
pub fn verdict(need: &Need, free: Option<u64>) -> Result<(), String> {
    match free {
        Some(free) if free < need.required => Err(format!(
            "No hay espacio suficiente en {} para {}: hacen falta unos {} y hay {} libres. Libera espacio o cambia la carpeta de backups en Ajustes → Backup.",
            need.volume,
            need.what,
            human(need.required),
            human(free)
        )),
        _ => Ok(()),
    }
}

/// «C:» de `C:\Carpeta\x`; `None` para rutas de red (`\\servidor\...`) o relativas.
pub fn volume_of(path: &Path) -> Option<String> {
    let text = path.to_string_lossy();
    let bytes = text.as_bytes();
    (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':').then(|| format!("{}:", (bytes[0] as char).to_ascii_uppercase()))
}

/// Primer ancestro que existe (la carpeta de destino puede no estar creada todavía).
fn existing_ancestor(path: &Path) -> PathBuf {
    path.ancestors().find(|p| p.exists()).map(Path::to_path_buf).unwrap_or_else(|| path.to_path_buf())
}

/// Espacio libre del volumen que contiene `path`, en bytes.
pub async fn free_bytes(path: &Path) -> Option<u64> {
    let anchor = existing_ancestor(path);
    #[cfg(windows)]
    {
        let volume = volume_of(&anchor)?;
        let script = format!("[Console]::Out.Write((New-Object System.IO.DriveInfo '{}').AvailableFreeSpace)", volume.trim_end_matches(':'));
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
        cmd.creation_flags_hidden();
        run_number(cmd).await
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("df");
        cmd.args(["-Pk"]).arg(&anchor);
        let text = run_text(cmd).await?;
        parse_df_available(&text)
    }
}

#[cfg(windows)]
trait HiddenWindow {
    fn creation_flags_hidden(&mut self) -> &mut Self;
}
#[cfg(windows)]
impl HiddenWindow for Command {
    fn creation_flags_hidden(&mut self) -> &mut Self {
        // CREATE_NO_WINDOW
        self.creation_flags(0x0800_0000)
    }
}

async fn run_text(mut cmd: Command) -> Option<String> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let child = cmd.spawn().ok()?;
    let output = tokio::time::timeout(Duration::from_secs(20), child.wait_with_output()).await.ok()?.ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(windows)]
async fn run_number(cmd: Command) -> Option<u64> {
    run_text(cmd).await?.trim().parse().ok()
}

/// Columna «Available» (1 KiB) de la última línea de `df -Pk`.
pub fn parse_df_available(text: &str) -> Option<u64> {
    let line = text.lines().rfind(|l| !l.trim().is_empty())?;
    let kib: u64 = line.split_whitespace().nth(3)?.parse().ok()?;
    kib.checked_mul(1024)
}

/// Comprueba el destino y, si se cifra, el temporal (el volcado en claro vive allí).
/// `Err` solo cuando SE SABE que falta espacio.
pub async fn ensure(dest_dir: &Path, temp_dir: &Path, db_bytes: u64, encrypted: bool) -> Result<(), String> {
    let need = required_bytes(db_bytes);
    let mut needs = vec![Need {
        volume: volume_of(dest_dir).unwrap_or_else(|| dest_dir.display().to_string()),
        required: need,
        what: "el backup",
    }];
    let mut probes = vec![dest_dir.to_path_buf()];
    if encrypted {
        needs.push(Need {
            volume: volume_of(temp_dir).unwrap_or_else(|| temp_dir.display().to_string()),
            required: need,
            what: "el backup sin cifrar (temporal)",
        });
        probes.push(temp_dir.to_path_buf());
    }
    for need in merge(needs) {
        let probe = probes
            .iter()
            .find(|p| volume_of(p).unwrap_or_else(|| p.display().to_string()) == need.volume)
            .cloned()
            .unwrap_or_else(|| dest_dir.to_path_buf());
        let free = free_bytes(&probe).await;
        if free.is_none() {
            tracing::warn!(volumen = %need.volume, "No se pudo medir el espacio libre; se sigue sin comprobarlo");
        }
        verdict(&need, free)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1024 * 1024 * 1024;

    #[test]
    fn necesita_un_veinte_por_ciento_mas_que_la_base_y_nunca_menos_del_minimo() {
        assert_eq!(required_bytes(10 * GB), 12 * GB);
        assert_eq!(required_bytes(1024), MIN_FREE);
    }

    #[test]
    fn el_mensaje_dice_donde_falta_cuanto_hace_falta_y_cuanto_hay() {
        let need = Need { volume: "C:".into(), required: 3 * GB, what: "el backup" };
        let message = verdict(&need, Some(GB)).unwrap_err();
        assert!(message.contains("C:") && message.contains("3.0 GB") && message.contains("1.0 GB"), "{message}");
        assert!(verdict(&need, Some(3 * GB)).is_ok());
        assert!(verdict(&need, None).is_ok(), "si no se puede medir, no se bloquea el respaldo");
    }

    #[test]
    fn temporal_y_destino_en_el_mismo_disco_se_suman() {
        let merged = merge(vec![
            Need { volume: "C:".into(), required: 2 * GB, what: "el backup" },
            Need { volume: "C:".into(), required: 2 * GB, what: "temporal" },
            Need { volume: "D:".into(), required: GB, what: "el backup" },
        ]);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].required, 4 * GB);
    }

    #[test]
    fn el_volumen_sale_de_la_letra_y_las_rutas_de_red_no_tienen() {
        assert_eq!(volume_of(Path::new(r"c:\Users\x\Backups")).as_deref(), Some("C:"));
        assert_eq!(volume_of(Path::new(r"\\servidor\carpeta")), None);
    }

    #[test]
    fn lee_la_columna_disponible_de_df() {
        let out = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 100000 40000 60000 40% /\n";
        assert_eq!(parse_df_available(out), Some(60_000 * 1024));
        assert_eq!(parse_df_available(""), None);
    }

    #[tokio::test]
    async fn mide_el_espacio_real_de_la_carpeta_temporal() {
        let free = free_bytes(&std::env::temp_dir()).await;
        assert!(free.is_some_and(|bytes| bytes > 0), "el sistema debe informar el espacio libre: {free:?}");
    }

    #[tokio::test]
    async fn una_carpeta_que_aun_no_existe_se_mide_por_su_ancestro() {
        let dir = std::env::temp_dir().join("cashflow-no-existe-todavia").join("a").join("b");
        assert!(free_bytes(&dir).await.is_some());
        // Con un destino de sobra, el chequeo completo pasa; pidiendo una base absurda, falla con el mensaje.
        assert!(ensure(&dir, &std::env::temp_dir(), 1024, false).await.is_ok());
        let huge = ensure(&dir, &std::env::temp_dir(), u64::MAX / 4, false).await.unwrap_err();
        assert!(huge.contains("No hay espacio suficiente"), "{huge}");
    }
}
