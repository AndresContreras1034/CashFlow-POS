//! Base incluida: PostgreSQL empaquetado con el instalador (src-tauri/pgsql,
//! ver docs/BASE_INCLUIDA.md) y manejado por la propia app.
//!
//! - Los datos viven en `%LOCALAPPDATA%\CashFlowPOS\base-incluida`, fuera
//!   de la carpeta de la app: la casilla "Eliminar datos de la aplicación"
//!   del desinstalador borra `%LOCALAPPDATA%\com.toonk.pos`, y con ella se
//!   irían todas las ventas.
//! - Escucha solo en 127.0.0.1 (una sola caja): nada queda expuesto a la red.
//! - Arranca al abrir la app y se apaga al cerrarla o antes de instalar una
//!   actualización (Windows no deja reemplazar un postgres.exe en uso).
//! - La contraseña del superusuario es aleatoria y vive en el Administrador
//!   de credenciales; la app trabaja con su propio usuario, como siempre.
//!
//! No es un servicio de Windows: no pide permisos de administrador.

use keyring::{Entry, Error as KeyringError};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

pub const ADMIN_USER: &str = "cashflow_admin";
pub const HOST: &str = "127.0.0.1";
const KEYRING_SERVICE: &str = "CashFlow-POS";
const KEYRING_ACCOUNT: &str = "embedded-admin-password";
/// 5432 suele estar ocupado por un PostgreSQL instalado aparte.
const PORTS: std::ops::RangeInclusive<u16> = 5433..=5450;
const START_TIMEOUT_SECONDS: &str = "90";

struct Paths {
    /// `None`: esta instalación no trae PostgreSQL.
    bin: Option<PathBuf>,
    /// `%LOCALAPPDATA%\CashFlowPOS\base-incluida`: datos y registro.
    root: PathBuf,
    /// Cuenta del Administrador de credenciales con la clave del superusuario.
    keyring_account: &'static str,
}

static PATHS: OnceLock<Paths> = OnceLock::new();
/// Esta app arrancó la base incluida y trabaja con ella.
static ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn is_active() -> bool {
    ACTIVE.load(Ordering::Relaxed)
}

/// Se llama una vez al arrancar, antes de conectar.
pub fn init(app: &AppHandle) {
    let bin = app
        .path()
        .resource_dir()
        .ok()
        .map(|dir| dir.join("pgsql").join("bin"))
        .filter(|dir| dir.join(exe("pg_ctl")).is_file())
        .or_else(development_bin_dir);
    let root = app
        .path()
        .local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("CashFlowPOS")
        .join("base-incluida");
    let _ = PATHS.set(Paths {
        bin,
        root,
        keyring_account: KEYRING_ACCOUNT,
    });
    // El actualizador y el reinicio llaman a cleanup_before_exit, que libera
    // los recursos de la app: al liberarse este, se apaga el servidor. Así
    // el instalador puede reemplazar postgres.exe.
    app.resources_table().add(StopOnCleanup);
}

struct StopOnCleanup;

impl tauri::Resource for StopOnCleanup {}

impl Drop for StopOnCleanup {
    fn drop(&mut self) {
        stop();
    }
}

/// Para pruebas: rutas y cuenta de credenciales propias, sin tocar las de
/// la app instalada. Devuelve false si ya se había inicializado.
pub fn init_for_tests(bin: PathBuf, root: PathBuf, keyring_account: &'static str) -> bool {
    PATHS
        .set(Paths {
            bin: Some(bin),
            root,
            keyring_account,
        })
        .is_ok()
}

/// La clave del superusuario se borra del Administrador de credenciales.
/// Solo para pruebas.
pub fn forget_admin_password_for_tests() {
    if let Ok(entry) = keyring_entry() {
        let _ = entry.delete_credential();
    }
}

/// En desarrollo, los binarios descargados en src-tauri/pgsql.
fn development_bin_dir() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("pgsql")
        .join("bin");
    dir.join(exe("pg_ctl")).is_file().then_some(dir)
}

fn exe(name: &str) -> String {
    format!("{name}{}", crate::modules::backup::pg_tools::EXE_SUFFIX)
}

fn paths() -> Result<&'static Paths, String> {
    PATHS
        .get()
        .ok_or_else(|| "La base incluida no se inicializó.".to_string())
}

/// Carpeta `bin` empaquetada; también la usan los backups (pg_dump).
pub fn bin_dir() -> Option<&'static Path> {
    PATHS.get().and_then(|paths| paths.bin.as_deref())
}

pub fn is_available() -> bool {
    bin_dir().is_some()
}

pub fn data_dir() -> Result<PathBuf, String> {
    Ok(paths()?.root.join("pgdata"))
}

fn log_file() -> Result<PathBuf, String> {
    Ok(paths()?.root.join("postgresql.log"))
}

fn is_initialized(data: &Path) -> bool {
    data.join("PG_VERSION").is_file()
}

fn command(bin: &Path, program: &str) -> Command {
    let mut command = Command::new(bin.join(exe(program)));
    // Sin heredar la salida: pg_ctl deja corriendo el servidor, y si este
    // heredara una tubería, quien la lee esperaría para siempre.
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

/// Últimas líneas del registro del servidor, para explicar un fallo.
fn log_tail() -> String {
    let Ok(path) = log_file() else {
        return String::new();
    };
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().rev().take(6).collect();
    lines.into_iter().rev().collect::<Vec<_>>().join("\n")
}

fn is_running(bin: &Path, data: &Path) -> bool {
    command(bin, "pg_ctl")
        .arg("status")
        .arg("-D")
        .arg(data)
        .status()
        .is_ok_and(|status| status.success())
}

/// Último `port = N` sin comentar de postgresql.conf.
pub fn configured_port(data: &Path) -> Option<u16> {
    let conf = std::fs::read_to_string(data.join("postgresql.conf")).ok()?;
    parse_port(&conf)
}

fn parse_port(conf: &str) -> Option<u16> {
    conf.lines().rev().find_map(|line| {
        let line = line.split('#').next()?.trim();
        let (key, value) = line.split_once('=')?;
        (key.trim() == "port").then(|| value.trim().trim_matches('\'').parse().ok())?
    })
}

fn free_port() -> Result<u16, String> {
    PORTS
        .clone()
        .find(|port| std::net::TcpListener::bind((HOST, *port)).is_ok())
        .ok_or_else(|| {
            format!(
                "No hay un puerto libre entre {} y {} para la base incluida.",
                PORTS.start(),
                PORTS.end()
            )
        })
}

fn keyring_entry() -> Result<Entry, String> {
    let account = PATHS
        .get()
        .map_or(KEYRING_ACCOUNT, |paths| paths.keyring_account);
    Entry::new(KEYRING_SERVICE, account)
        .map_err(|e| format!("No se pudo acceder al almacén de credenciales: {e}"))
}

fn admin_password() -> Result<Option<String>, String> {
    match keyring_entry()?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("No se pudo leer la clave de la base incluida: {e}")),
    }
}

/// Arranca el servidor si no está corriendo. Bloquea: úsese desde
/// `spawn_blocking` o en el arranque.
pub fn start_blocking() -> Result<(), String> {
    let bin = bin_dir().ok_or("Esta instalación no trae la base incluida.")?;
    let data = data_dir()?;
    if !is_initialized(&data) {
        return Err(format!(
            "No se encuentra la base incluida en {}. Si se borró, restaura un backup en una \
             base nueva (ver docs/CONTINGENCIA.md).",
            data.display()
        ));
    }
    if is_running(bin, &data) {
        ACTIVE.store(true, Ordering::Relaxed);
        return Ok(());
    }
    let status = command(bin, "pg_ctl")
        .arg("start")
        .arg("-D")
        .arg(&data)
        .arg("-l")
        .arg(log_file()?)
        .args(["-w", "-t", START_TIMEOUT_SECONDS])
        .status()
        .map_err(|e| format!("No se pudo arrancar la base incluida: {e}"))?;
    if !status.success() {
        return Err(format!(
            "La base incluida no arrancó. Registro del servidor:\n{}",
            log_tail()
        ));
    }
    ACTIVE.store(true, Ordering::Relaxed);
    tracing::info!(datos = %data.display(), "Base incluida en marcha");
    Ok(())
}

pub async fn start() -> Result<(), String> {
    tokio::task::spawn_blocking(start_blocking)
        .await
        .map_err(|e| e.to_string())?
}

/// Apaga el servidor si esta app lo maneja. No falla: se llama al salir.
pub fn stop() {
    let (Some(bin), Ok(data)) = (bin_dir(), data_dir()) else {
        return;
    };
    if !is_initialized(&data) || !is_running(bin, &data) {
        return;
    }
    let stopped = command(bin, "pg_ctl")
        .arg("stop")
        .arg("-D")
        .arg(&data)
        .args(["-m", "fast", "-w", "-t", "30"])
        .status()
        .is_ok_and(|status| status.success());
    if stopped {
        tracing::info!("Base incluida detenida");
    } else {
        tracing::warn!("No se pudo detener la base incluida");
    }
}

/// Crea (o reutiliza) el servidor y lo deja en marcha. Devuelve el puerto y
/// la contraseña del superusuario, para crear la base de la app con el
/// aprovisionamiento normal.
pub async fn prepare() -> Result<(u16, String), String> {
    tokio::task::spawn_blocking(prepare_blocking)
        .await
        .map_err(|e| e.to_string())?
}

fn prepare_blocking() -> Result<(u16, String), String> {
    let bin = bin_dir().ok_or("Esta instalación no trae la base incluida.")?;
    let data = data_dir()?;

    // Ya existe (p. ej. se borró connection.json): se reutiliza tal cual.
    if is_initialized(&data) {
        let password = admin_password()?.ok_or_else(|| {
            format!(
                "Ya hay una base incluida en {}, pero falta su clave en el Administrador de \
                 credenciales. Para empezar de cero, cierra la app y mueve esa carpeta a otro lugar.",
                data.display()
            )
        })?;
        let port =
            configured_port(&data).ok_or("No se pudo leer el puerto de la base incluida.")?;
        start_blocking()?;
        return Ok((port, password));
    }

    let port = free_port()?;
    let password = super::service::generate_password();
    let root = &paths()?.root;
    std::fs::create_dir_all(root)
        .map_err(|e| format!("No se pudo crear {}: {e}", root.display()))?;
    // initdb lee la clave de un archivo; se borra enseguida.
    let password_file = root.join(format!("initdb-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&password_file, &password)
        .map_err(|e| format!("No se pudo preparar la base incluida: {e}"))?;
    let initdb = command(bin, "initdb")
        .arg("-D")
        .arg(&data)
        .args(["-U", ADMIN_USER, "-A", "scram-sha-256", "-E", "UTF8"])
        // Orden alfabético del español (ñ, tildes) sin depender del idioma de Windows.
        .args(["--locale-provider=icu", "--icu-locale=es-CO", "--locale=C"])
        .arg(format!("--pwfile={}", password_file.display()))
        .status();
    let _ = std::fs::remove_file(&password_file);
    match initdb {
        Ok(status) if status.success() => {}
        result => {
            let _ = std::fs::remove_dir_all(&data);
            return Err(match result {
                Ok(status) => format!("No se pudo crear la base incluida (initdb: {status})."),
                Err(e) => format!("No se pudo ejecutar initdb: {e}"),
            });
        }
    }

    let settings = format!(
        "\n# CashFlow POS: base incluida, solo para este equipo.\n\
         listen_addresses = '{HOST}'\nport = {port}\n"
    );
    let append = std::fs::OpenOptions::new()
        .append(true)
        .open(data.join("postgresql.conf"))
        .and_then(|mut file| std::io::Write::write_all(&mut file, settings.as_bytes()));
    if let Err(e) = append {
        let _ = std::fs::remove_dir_all(&data);
        return Err(format!("No se pudo configurar la base incluida: {e}"));
    }
    keyring_entry()?
        .set_password(&password)
        .map_err(|e| format!("No se pudo guardar la clave de la base incluida: {e}"))?;

    start_blocking()?;
    tracing::info!(puerto = port, datos = %data.display(), "Base incluida creada");
    Ok((port, password))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_last_uncommented_port() {
        let conf = "#port = 5432\nport = 5432\nshared_buffers = 128MB\n\
                    # CashFlow\nlisten_addresses = '127.0.0.1'\nport = 5434   # caja\n";
        assert_eq!(parse_port(conf), Some(5434));
        assert_eq!(parse_port("#port = 5432\n"), None);
    }
}
