//! Base incluida: el PostgreSQL que trae el instalador (`src-tauri/pgsql`, ver
//! `scripts/fetch-postgres.mjs`), creado y manejado por la propia app.
//!
//! En un PC sin configuración se crea solo, sin preguntar nada. Un PC que ya
//! tiene `DATABASE_URL` sigue como estaba.
//!
//! - Los datos viven en `%LOCALAPPDATA%\CashFlowPOS\base-incluida`, fuera de la
//!   carpeta que borra el desinstalador.
//! - Escucha solo en 127.0.0.1, con una contraseña aleatoria.
//! - Arranca con la app y se apaga al cerrarla o antes de actualizarla.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

use sqlx::{Connection, PgConnection};

use super::setup;

const USER: &str = "cashflow_pos";
const DATABASE: &str = "pos_db";
const HOST: &str = "127.0.0.1";
/// 5432 suele estar ocupado por un PostgreSQL instalado aparte.
const PORTS: std::ops::RangeInclusive<u16> = 5433..=5450;

struct Paths {
    bin: PathBuf,
    root: PathBuf,
}

static PATHS: OnceLock<Paths> = OnceLock::new();
/// La marca que mantiene abierta la app con ventana mientras usa la base.
static IN_USE: Mutex<Option<std::fs::File>> = Mutex::new(None);

/// Abre un archivo de marca. `exclusive` falla si otro proceso lo tiene abierto, y
/// Windows lo suelta solo si el proceso muere.
fn open_mark(path: &Path, exclusive: bool) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(if exclusive { 0 } else { 3 });
    }
    #[cfg(not(windows))]
    let _ = exclusive;
    options.open(path)
}

/// La app con ventana avisa que usa la base: una tarea programada no la apaga.
pub fn mark_in_use() {
    let Some(paths) = PATHS.get() else { return };
    let _ = std::fs::create_dir_all(&paths.root);
    if let Ok(mut mark) = IN_USE.lock() {
        *mark = open_mark(&paths.root.join("en-uso.lock"), false).ok();
    }
}

/// Suelta la marca propia y mira si queda otra ventana usando la base.
fn used_by_another(root: &Path) -> bool {
    if let Ok(mut mark) = IN_USE.lock() {
        mark.take();
    }
    let path = root.join("en-uso.lock");
    path.is_file() && open_mark(&path, true).is_err()
}

fn exe(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// Busca el PostgreSQL incluido: junto a los recursos de la app o, sin ellos
/// (tarea programada, recuperación), junto al ejecutable.
pub fn init(resource_dir: Option<PathBuf>) {
    let beside_exe = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    let bin = [resource_dir, beside_exe]
        .into_iter()
        .flatten()
        .map(|dir| dir.join("pgsql").join("bin"))
        .find(|dir| dir.join(exe("pg_ctl")).is_file());
    if let (Some(bin), Some(local)) = (bin, dirs::data_local_dir()) {
        init_at(bin, local.join("CashFlowPOS").join("base-incluida"));
    }
}

/// Rutas explícitas (las pruebas usan una carpeta temporal).
pub fn init_at(bin: PathBuf, root: PathBuf) {
    let _ = PATHS.set(Paths { bin, root });
}

/// Carpeta `bin` incluida; los respaldos usan su `pg_dump`.
pub fn bin_dir() -> Option<&'static Path> {
    PATHS.get().map(|paths| paths.bin.as_path())
}

fn command(bin: &Path, program: &str) -> Command {
    let mut command = Command::new(bin.join(exe(program)));
    // Sin tuberías: el servidor queda corriendo y heredaría la salida.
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

fn configured_port(data: &Path) -> Option<u16> {
    parse_port(&std::fs::read_to_string(data.join("postgresql.conf")).ok()?)
}

fn parse_port(conf: &str) -> Option<u16> {
    conf.lines().rev().find_map(|line| {
        let (key, value) = line.split('#').next()?.trim().split_once('=')?;
        (key.trim() == "port").then(|| value.trim().parse().ok())?
    })
}

/// La `DATABASE_URL` apunta a la base incluida de este equipo.
fn is_ours(url: &str, data: &Path) -> bool {
    let Ok(url) = url::Url::parse(url.trim()) else {
        return false;
    };
    url.host_str() == Some(HOST) && url.username() == USER && url.port() == configured_port(data)
}

fn is_running(bin: &Path, data: &Path) -> bool {
    command(bin, "pg_ctl")
        .arg("status")
        .arg("-D")
        .arg(data)
        .status()
        .is_ok_and(|status| status.success())
}

/// `true` si la arrancó esta llamada (ya no estaba en marcha).
fn start(paths: &Paths) -> Result<bool, String> {
    let data = paths.root.join("pgdata");
    if is_running(&paths.bin, &data) {
        return Ok(false);
    }
    let log = paths.root.join("postgresql.log");
    // El registro no crece sin fin: al pasar de 20 MB se guarda el anterior y se empieza otro.
    if std::fs::metadata(&log).is_ok_and(|m| m.len() > 20 * 1024 * 1024) {
        let _ = std::fs::rename(&log, log.with_extension("log.anterior"));
    }
    let status = command(&paths.bin, "pg_ctl")
        .arg("start")
        .arg("-D")
        .arg(&data)
        .arg("-l")
        .arg(&log)
        .args(["-w", "-t", "90"])
        .status()
        .map_err(|error| format!("No se pudo arrancar la base incluida: {error}"))?;
    if !status.success() {
        return Err(format!(
            "La base incluida no arrancó. Revisa {}",
            log.display()
        ));
    }
    Ok(true)
}

fn free_port() -> Option<u16> {
    PORTS
        .clone()
        .find(|port| std::net::TcpListener::bind((HOST, *port)).is_ok())
}

/// Si otro programa ocupó el puerto de la base incluida, la muda a uno libre y actualiza la
/// conexión. Reconoce la base por su contraseña, así que un cambio cortado a medias se termina
/// en el siguiente arranque. Se llama antes de `start_if_configured`.
pub fn keep_port_usable(config_file: &Path) -> Result<(), String> {
    let (Some(paths), Ok(current)) = (PATHS.get(), std::env::var("DATABASE_URL")) else {
        return Ok(());
    };
    let data = paths.root.join("pgdata");
    let saved = paths.root.join("conexion.url");
    let (Ok(mut url), Ok(stored)) = (
        url::Url::parse(current.trim()),
        std::fs::read_to_string(&saved),
    ) else {
        return Ok(());
    };
    let ours = url::Url::parse(stored.trim()).is_ok_and(|stored| {
        url.host_str() == Some(HOST)
            && url.username() == USER
            && url.password() == stored.password()
    });
    let Some(configured) = configured_port(&data).filter(|_| ours) else {
        return Ok(());
    };
    let usable =
        is_running(&paths.bin, &data) || std::net::TcpListener::bind((HOST, configured)).is_ok();
    let port = if usable {
        configured
    } else {
        free_port().ok_or("No hay un puerto libre para la base incluida.")?
    };
    if port == configured && url.port() == Some(port) {
        return Ok(());
    }
    let failure = |error: std::io::Error| format!("No se pudo cambiar el puerto de la base: {error}");
    if port != configured {
        std::fs::OpenOptions::new()
            .append(true)
            .open(data.join("postgresql.conf"))
            .and_then(|mut file| {
                std::io::Write::write_all(&mut file, format!("\nport = {port}\n").as_bytes())
            })
            .map_err(failure)?;
    }
    url.set_port(Some(port))
        .map_err(|()| "No se pudo cambiar el puerto de la base.".to_string())?;
    let url = url.to_string();
    std::fs::write(&saved, &url).map_err(failure)?;
    setup::write_env_file(config_file, &url)?;
    std::env::set_var("DATABASE_URL", &url);
    tracing::warn!(antes = configured, ahora = port, "La base incluida cambió de puerto");
    Ok(())
}

/// Arranca la base incluida si la configuración de este equipo apunta a ella.
pub fn start_if_configured() -> Result<bool, String> {
    let (Some(paths), Ok(url)) = (PATHS.get(), std::env::var("DATABASE_URL")) else {
        return Ok(false);
    };
    if is_ours(&url, &paths.root.join("pgdata")) {
        return start(paths);
    }
    Ok(false)
}

/// Para las tareas sin ventana: la arranca si hace falta y, al soltarse, la apaga solo si la arrancó.
pub fn headless() -> Headless {
    init(None);
    Headless(start_if_configured().unwrap_or_else(|error| {
        tracing::error!("{error}");
        false
    }))
}

pub struct Headless(bool);

impl Drop for Headless {
    fn drop(&mut self) {
        if self.0 {
            stop();
        }
    }
}

/// Apaga la base incluida si es la de este equipo. No falla: se llama al salir.
pub fn stop() {
    let (Some(paths), Ok(url)) = (PATHS.get(), std::env::var("DATABASE_URL")) else {
        return;
    };
    let data = paths.root.join("pgdata");
    if used_by_another(&paths.root) || !is_ours(&url, &data) || !is_running(&paths.bin, &data) {
        return;
    }
    let stopped = command(&paths.bin, "pg_ctl")
        .arg("stop")
        .arg("-D")
        .arg(&data)
        .args(["-m", "fast", "-w", "-t", "30"])
        .status()
        .is_ok_and(|status| status.success());
    if !stopped {
        tracing::warn!("No se pudo detener la base incluida");
    }
}

/// PC sin configuración: crea (o recupera) la base incluida, guarda el `.env`
/// y deja `DATABASE_URL` lista. `false` si esta instalación no trae PostgreSQL.
pub async fn provision(config_file: PathBuf) -> Result<bool, String> {
    let Some(paths) = PATHS.get() else {
        return Ok(false);
    };
    let data = paths.root.join("pgdata");
    // Copia de la conexión junto a los datos: si se borra el `.env`, se recupera.
    let saved = paths.root.join("conexion.url");
    let url = if data.join("PG_VERSION").is_file() {
        let url = std::fs::read_to_string(&saved).map_err(|_| {
            format!(
                "Ya hay una base en {}, pero falta su conexión (conexion.url). No se toca.",
                data.display()
            )
        })?;
        start(paths)?;
        url.trim().to_string()
    } else {
        create(paths, &data, &saved)?
    };
    ensure_database(&url).await?;
    setup::write_env_file(&config_file, &url)?;
    std::env::set_var("DATABASE_URL", &url);
    Ok(true)
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// `initdb` falla si sus archivos de arranque están en una ruta con ñ o tildes (usuario de Windows «José»,
/// «Muñoz»): se copian a una carpeta sin ellas y se le indica con `-L`. Solo hace falta al crear la base.
fn ascii_share(bin: &Path) -> Result<Option<PathBuf>, String> {
    let Some(share) = bin.parent().map(|root| root.join("share")) else {
        return Ok(None);
    };
    if share.to_string_lossy().is_ascii() {
        return Ok(None);
    }
    let base = ["ProgramData", "PUBLIC"]
        .iter()
        .filter_map(|name| std::env::var(name).ok())
        .find(|path| path.is_ascii())
        .unwrap_or_else(|| "C:\\ProgramData".to_string());
    let copy = PathBuf::from(base).join(format!("CashFlowPOS-initdb-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&copy);
    copy_dir(&share, &copy)
        .map_err(|error| format!("No se pudo preparar la base incluida: {error}"))?;
    Ok(Some(copy))
}

fn create(paths: &Paths, data: &Path, saved: &Path) -> Result<String, String> {
    let port = free_port().ok_or("No hay un puerto libre para la base incluida.")?;
    let password = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    std::fs::create_dir_all(&paths.root)
        .map_err(|error| format!("No se pudo crear {}: {error}", paths.root.display()))?;
    // initdb lee la clave de un archivo; se borra enseguida.
    let _creating = open_mark(&paths.root.join("creando.lock"), true).map_err(|_| {
        "La base se está creando en otra ventana. Espera un minuto y abre de nuevo.".to_string()
    })?;
    // Se arma aparte y se renombra al final: si se interrumpe, se empieza de cero.
    let draft = paths.root.join("pgdata.nueva");
    if draft.exists() {
        std::fs::remove_dir_all(&draft)
            .map_err(|error| format!("No se pudo limpiar {}: {error}", draft.display()))?;
    }
    let password_file = paths.root.join("initdb.tmp");
    std::fs::write(&password_file, &password)
        .map_err(|error| format!("No se pudo preparar la base incluida: {error}"))?;
    let share = ascii_share(&paths.bin)?;
    let mut initdb = command(&paths.bin, "initdb");
    if let Some(share) = &share {
        initdb.arg("-L").arg(share);
    }
    let initdb = initdb
        .arg("-D")
        .arg(&draft)
        .args(["-U", USER, "-A", "scram-sha-256", "-E", "UTF8"])
        // Orden alfabético del español sin depender del idioma de Windows.
        .args(["--locale-provider=icu", "--icu-locale=es-CO", "--locale=C"])
        .arg(format!("--pwfile={}", password_file.display()))
        .status();
    let _ = std::fs::remove_file(&password_file);
    if let Some(share) = &share {
        let _ = std::fs::remove_dir_all(share);
    }
    if !initdb.is_ok_and(|status| status.success()) {
        let _ = std::fs::remove_dir_all(&draft);
        return Err("No se pudo crear la base incluida (initdb).".to_string());
    }
    let settings = format!("\nlisten_addresses = '{HOST}'\nport = {port}\n");
    std::fs::OpenOptions::new()
        .append(true)
        .open(draft.join("postgresql.conf"))
        .and_then(|mut file| std::io::Write::write_all(&mut file, settings.as_bytes()))
        .map_err(|error| format!("No se pudo configurar la base incluida: {error}"))?;
    let url = format!("postgres://{USER}:{password}@{HOST}:{port}/{DATABASE}");
    std::fs::write(saved, &url)
        .map_err(|error| format!("No se pudo guardar la conexión: {error}"))?;
    std::fs::rename(&draft, data)
        .map_err(|error| format!("No se pudo terminar la base incluida: {error}"))?;
    start(paths)?;
    tracing::info!(puerto = port, "Base incluida creada");
    Ok(url)
}

async fn ensure_database(url: &str) -> Result<(), String> {
    let error = |error: sqlx::Error| format!("No se pudo preparar la base incluida: {error}");
    let maintenance = url.replace(&format!("/{DATABASE}"), "/postgres");
    let mut connection = PgConnection::connect(&maintenance).await.map_err(error)?;
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1)")
            .bind(DATABASE)
            .fetch_one(&mut connection)
            .await
            .map_err(error)?;
    if !exists {
        sqlx::query("CREATE DATABASE \"pos_db\"")
            .execute(&mut connection)
            .await
            .map_err(error)?;
    }
    let _ = connection.close().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_mark_held_by_the_app_blocks_the_exclusive_open() {
        let path = std::env::temp_dir().join(format!("cf-marca-{}.lock", std::process::id()));
        let app = open_mark(&path, false).unwrap();
        assert!(open_mark(&path, false).is_ok(), "dos ventanas pueden marcar");
        assert!(open_mark(&path, true).is_err(), "con la app abierta no se apaga");
        drop(app);
        assert!(open_mark(&path, true).is_ok());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn reads_the_last_uncommented_port() {
        let conf =
            "#port = 5432\nport = 5432\nlisten_addresses = '127.0.0.1'\nport = 5434  # caja\n";
        assert_eq!(parse_port(conf), Some(5434));
        assert_eq!(parse_port("#port = 5432\n"), None);
    }

    /// De punta a punta con los binarios descargados (`fetch-postgres.mjs`):
    /// `cargo test --lib embedded -- --ignored`.
    #[tokio::test]
    #[ignore = "necesita src-tauri/pgsql"]
    async fn a_new_pc_gets_its_own_database_without_asking_anything() {
        let bin = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("pgsql")
            .join("bin");
        let folder = std::env::temp_dir().join(format!("cf-incluida-{}", std::process::id()));
        std::env::remove_var("DATABASE_URL");
        init_at(bin, folder.join("base"));
        let env_file = folder.join(".env");

        assert!(provision(env_file.clone()).await.expect("se crea"));
        let url = std::env::var("DATABASE_URL").unwrap();
        let pool = sqlx::PgPool::connect(&url).await.expect("conecta");
        sqlx::migrate!("./migrations")
            .run(&pool)
            .await
            .expect("migra");
        pool.close().await;
        stop();

        // Siguiente arranque: se levanta sola.
        start_if_configured().expect("arranca");
        let pool = sqlx::PgPool::connect(&url).await.expect("conecta de nuevo");
        pool.close().await;

        // Se borró el `.env`: se recupera la misma base.
        std::fs::remove_file(&env_file).unwrap();
        assert!(provision(env_file.clone()).await.expect("se recupera"));
        assert_eq!(std::env::var("DATABASE_URL").unwrap(), url);
        stop();

        // Otro programa ocupa su puerto: se muda a otro con los mismos datos.
        let port = url::Url::parse(&url).unwrap().port().unwrap();
        let intruder = std::net::TcpListener::bind((HOST, port)).expect("ocupa el puerto");
        keep_port_usable(&env_file).expect("cambia de puerto");
        let moved = std::env::var("DATABASE_URL").unwrap();
        assert_ne!(moved, url);
        assert!(std::fs::read_to_string(&env_file).unwrap().contains(&moved));
        start_if_configured().expect("arranca en el puerto nuevo");
        let pool = sqlx::PgPool::connect(&moved).await.expect("conecta");
        pool.close().await;
        stop();
        // Quedó la dirección vieja (corte a medias): se corrige sola.
        std::env::set_var("DATABASE_URL", &url);
        keep_port_usable(&env_file).expect("repara");
        assert_eq!(std::env::var("DATABASE_URL").unwrap(), moved);
        drop(intruder);
        let _ = std::fs::remove_dir_all(folder);
    }

    /// Instalación bajo un usuario de Windows con ñ o tildes.
    #[test]
    #[ignore = "necesita src-tauri/pgsql"]
    fn the_database_is_created_from_a_folder_with_accents() {
        let folder = std::env::temp_dir().join(format!("cf-Muñoz José-{}", std::process::id()));
        copy_dir(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("pgsql"),
            &folder.join("pgsql"),
        )
        .unwrap();
        let paths = Paths {
            bin: folder.join("pgsql").join("bin"),
            root: folder.join("base"),
        };
        create(&paths, &paths.root.join("pgdata"), &folder.join("conexion")).expect("se crea");
        let _ = command(&paths.bin, "pg_ctl")
            .args(["stop", "-m", "fast", "-D"])
            .arg(paths.root.join("pgdata"))
            .status();
        let _ = std::fs::remove_dir_all(folder);
    }
}
