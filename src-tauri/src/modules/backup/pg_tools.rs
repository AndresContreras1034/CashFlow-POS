//! Localiza y ejecuta pg_dump / pg_restore.
//! Los errores son `String` ya legibles para el usuario.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

#[cfg(windows)]
pub const EXE_SUFFIX: &str = ".exe";
#[cfg(not(windows))]
pub const EXE_SUFFIX: &str = "";

#[derive(Debug, Clone)]
pub struct PgTools {
    pub pg_dump: PathBuf,
    pub pg_restore: PathBuf,
    pub major: u32,
    pub version_text: String,
}

#[derive(Debug, Clone)]
pub struct ConnParams {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: Option<String>,
    pub database: String,
    pub ssl_mode: Option<String>,
}

impl ConnParams {
    pub fn from_env() -> Result<Self, String> {
        let raw = std::env::var("DATABASE_URL")
            .map_err(|_| "DATABASE_URL no está definida".to_string())?;
        Self::from_database_url(&raw)
    }

    pub fn from_database_url(raw: &str) -> Result<Self, String> {
        let url = url::Url::parse(raw.trim())
            .map_err(|e| format!("DATABASE_URL no es una URL válida: {e}"))?;
        let decode = |s: &str| {
            percent_encoding::percent_decode_str(s)
                .decode_utf8_lossy()
                .into_owned()
        };

        let host = url
            .host_str()
            .filter(|h| !h.is_empty())
            .unwrap_or("localhost")
            .trim_matches(|c| c == '[' || c == ']')
            .to_string();
        let port = url.port().unwrap_or(5432);
        let user = match decode(url.username()) {
            u if u.is_empty() => "postgres".to_string(),
            u => u,
        };
        let password = url.password().map(decode);
        let database = decode(url.path().trim_start_matches('/'));
        if database.is_empty() {
            return Err("DATABASE_URL no indica el nombre de la base de datos".to_string());
        }
        let ssl_mode = url
            .query_pairs()
            .find(|(k, _)| k == "sslmode")
            .map(|(_, v)| v.into_owned());

        Ok(Self {
            host,
            port,
            user,
            password,
            database,
            ssl_mode,
        })
    }
}

fn command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
        cmd.creation_flags(0x0800_0000 | 0x0000_4000);
    }
    cmd
}

fn apply_env(cmd: &mut Command, conn: &ConnParams) {
    cmd.env("PGCONNECT_TIMEOUT", "15");
    if let Some(password) = &conn.password {
        cmd.env("PGPASSWORD", password);
    }
    if let Some(mode) = &conn.ssl_mode {
        cmd.env("PGSSLMODE", mode);
    }
}

fn tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim();
    let count = text.chars().count();
    if count > 1500 {
        text.chars().skip(count - 1500).collect()
    } else {
        text.to_string()
    }
}

/// "pg_dump (PostgreSQL) 18.4" -> 18
pub fn parse_major(text: &str) -> Option<u32> {
    text.split_whitespace()
        .find(|token| token.chars().next().is_some_and(|c| c.is_ascii_digit()))
        .and_then(|token| {
            let digits: String = token.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse().ok()
        })
}

async fn run_version(exe: &Path) -> Result<(u32, String), String> {
    let mut cmd = command(exe);
    cmd.arg("--version");
    let output = tokio::time::timeout(Duration::from_secs(15), cmd.output())
        .await
        .map_err(|_| "tardó demasiado en responder".to_string())?
        .map_err(|e| format!("no se pudo ejecutar: {e}"))?;
    if !output.status.success() {
        return Err(format!("falló: {}", tail(&output.stderr)));
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let major = parse_major(&text).ok_or_else(|| format!("versión ilegible: {text}"))?;
    Ok((major, text))
}

async fn probe(
    pg_dump: PathBuf,
    pg_restore: PathBuf,
    server_major: u32,
) -> Result<PgTools, String> {
    let (major, version_text) = run_version(&pg_dump).await?;
    if major < server_major {
        return Err(format!(
            "pg_dump {major} es más antiguo que el servidor PostgreSQL {server_major}"
        ));
    }
    Ok(PgTools {
        pg_dump,
        pg_restore,
        major,
        version_text,
    })
}

async fn probe_dir(dir: &Path, server_major: u32) -> Result<PgTools, String> {
    let pg_dump = dir.join(format!("pg_dump{EXE_SUFFIX}"));
    let pg_restore = dir.join(format!("pg_restore{EXE_SUFFIX}"));
    if !pg_dump.is_file() {
        return Err("no contiene pg_dump".to_string());
    }
    if !pg_restore.is_file() {
        return Err("no contiene pg_restore".to_string());
    }
    probe(pg_dump, pg_restore, server_major).await
}

/// Carpetas `bin` de instalaciones típicas, de la versión más nueva a la más vieja.
fn installed_dirs() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(var) {
            roots.push(PathBuf::from(base).join("PostgreSQL"));
        }
    }
    let mut found: Vec<(u32, PathBuf)> = Vec::new();
    for root in roots {
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                if let Some(version) = entry
                    .file_name()
                    .to_str()
                    .and_then(|name| name.parse::<u32>().ok())
                {
                    found.push((version, entry.path().join("bin")));
                }
            }
        }
    }
    found.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    found.into_iter().map(|(_, path)| path).collect()
}

/// Orden: carpeta de Ajustes -> variable PG_BIN_DIR -> instalaciones en
/// Program Files -> PATH. Si el usuario fijó una carpeta y no sirve, falla
/// con ese motivo en vez de buscar en otro sitio sin avisar.
pub async fn locate(custom_dir: Option<&str>, server_major: u32) -> Result<PgTools, String> {
    if let Some(dir) = custom_dir.map(str::trim).filter(|d| !d.is_empty()) {
        return probe_dir(Path::new(dir), server_major).await.map_err(|e| {
            format!("La carpeta de PostgreSQL configurada en Ajustes no sirve ({dir}): {e}")
        });
    }

    let mut dirs: Vec<PathBuf> = Vec::new();
    // El PostgreSQL que trae el instalador.
    if let Some(dir) = crate::db::embedded::bin_dir() {
        dirs.push(dir.to_path_buf());
    }
    if let Some(dir) = std::env::var_os("PG_BIN_DIR") {
        dirs.push(PathBuf::from(dir));
    }
    dirs.extend(installed_dirs());

    let mut last_error: Option<String> = None;
    for dir in &dirs {
        match probe_dir(dir, server_major).await {
            Ok(tools) => return Ok(tools),
            Err(e) => last_error = Some(format!("{}: {e}", dir.display())),
        }
    }

    match probe(
        PathBuf::from(format!("pg_dump{EXE_SUFFIX}")),
        PathBuf::from(format!("pg_restore{EXE_SUFFIX}")),
        server_major,
    )
    .await
    {
        Ok(tools) => Ok(tools),
        Err(e) => Err(format!(
            "No se encontró un pg_dump compatible con PostgreSQL {server_major}. \
             Indica la carpeta bin de PostgreSQL en Ajustes. Último intento: {}",
            last_error.unwrap_or(e)
        )),
    }
}

/// Si el archivo del volcado no crece en este tiempo, se da por colgado (disco, bloqueo o antivirus).
pub const DUMP_STALL: Duration = Duration::from_secs(5 * 60);
const WATCH_TICK: Duration = Duration::from_secs(5);

/// Bytes escritos por el volcado en curso (0 si no hay ninguno): lo lee quien quiera mostrar avance.
pub static DUMP_PROGRESS_BYTES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Tope proporcional al tamaño: `base` + bytes / (`mib_per_sec` MiB/s), sin pasar de `cap`.
pub fn scaled_timeout(base: Duration, bytes: u64, mib_per_sec: u64, cap: Duration) -> Duration {
    let extra = bytes / (mib_per_sec.max(1) * 1024 * 1024);
    (base + Duration::from_secs(extra)).min(cap)
}

fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

#[derive(Debug, PartialEq, Eq)]
enum Stop {
    TimedOut,
    Stalled,
}

/// ¿Hay que cortar? Pasar del tope total, o no crecer el archivo durante `stall`.
fn verdict(elapsed: Duration, since_growth: Duration, timeout: Duration, stall: Duration) -> Option<Stop> {
    if elapsed > timeout {
        Some(Stop::TimedOut)
    } else if since_growth > stall {
        Some(Stop::Stalled)
    } else {
        None
    }
}

/// Espera al proceso vigilándolo: lo mata si pasa del tope total o si `watch` (el archivo que escribe)
/// deja de crecer. Mientras crezca sigue vivo hasta el tope, que es proporcional al tamaño de la base.
async fn supervise(
    child: tokio::process::Child,
    watch: Option<&Path>,
    timeout: Duration,
    stall: Duration,
    tick: Duration,
    what: &str,
) -> Result<std::process::Output, String> {
    // Si salimos antes de que termine, `wait` se descarta y kill_on_drop mata el proceso.
    let wait = child.wait_with_output();
    tokio::pin!(wait);
    let started = std::time::Instant::now();
    let mut last_size = 0u64;
    let mut last_growth = std::time::Instant::now();
    let mut ticker = tokio::time::interval(tick);
    let result = loop {
        tokio::select! {
            output = &mut wait => break output.map_err(|e| format!("{what} falló al ejecutarse: {e}")),
            _ = ticker.tick() => {
                if let Some(path) = watch {
                    let size = file_len(path);
                    if size > last_size {
                        last_size = size;
                        last_growth = std::time::Instant::now();
                        DUMP_PROGRESS_BYTES.store(size, std::sync::atomic::Ordering::Relaxed);
                    }
                }
                let since = if watch.is_some() { last_growth.elapsed() } else { Duration::ZERO };
                match verdict(started.elapsed(), since, timeout, stall) {
                    Some(Stop::TimedOut) => break Err(format!("{what} superó el tiempo máximo ({} min) y se canceló", timeout.as_secs() / 60)),
                    Some(Stop::Stalled) => break Err(format!("{what} lleva {} min sin avanzar (disco, bloqueo o antivirus) y se canceló", stall.as_secs() / 60)),
                    None => {}
                }
            }
        }
    };
    if watch.is_some() {
        DUMP_PROGRESS_BYTES.store(0, std::sync::atomic::Ordering::Relaxed);
    }
    result
}

/// Genera el dump en formato custom (comprimido, restaurable con pg_restore).
/// La contraseña viaja por PGPASSWORD, nunca en la línea de comandos.
pub async fn dump(
    tools: &PgTools,
    conn: &ConnParams,
    out_file: &Path,
    timeout: Duration,
) -> Result<(), String> {
    let mut cmd = command(&tools.pg_dump);
    cmd.arg("--host")
        .arg(&conn.host)
        .arg("--port")
        .arg(conn.port.to_string())
        .arg("--username")
        .arg(&conn.user)
        .arg("--dbname")
        .arg(&conn.database)
        .arg("--format=custom")
        .arg("--compress=6")
        .arg("--no-password")
        .arg("--lock-wait-timeout=60000")
        .arg("--file")
        .arg(out_file);
    apply_env(&mut cmd, conn);
    cmd.stdout(Stdio::null()).stderr(Stdio::piped());

    let child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo iniciar pg_dump: {e}"))?;

    let output = supervise(child, Some(out_file), timeout, DUMP_STALL, WATCH_TICK, "pg_dump").await?;

    if !output.status.success() {
        return Err(format!(
            "pg_dump terminó con error: {}",
            tail(&output.stderr)
        ));
    }
    Ok(())
}

/// Verifica el respaldo en DOS pasos:
///  1. `pg_restore --list` lee el índice (la tabla de contenido, al principio del archivo);
///  2. una lectura COMPLETA: `pg_restore` sin base destino descomprime y recorre TODOS los bloques de
///     datos y escribe el SQL a la nada. Un archivo con el cuerpo cortado o dañado pasa el paso 1 pero
///     falla aquí (el índice no dice nada de si los datos están completos).
///
/// `timeout` aplica a cada paso.
pub async fn verify(tools: &PgTools, file: &Path, timeout: Duration) -> Result<(), String> {
    let timeout = scaled_timeout(timeout, file_len(file), 20, Duration::from_secs(60 * 60));
    run_reader(tools, &["--list"], file, timeout, "el índice").await?;
    run_reader(tools, &["--file=-"], file, timeout, "el contenido completo").await
}

async fn run_reader(tools: &PgTools, args: &[&str], file: &Path, timeout: Duration, what: &str) -> Result<(), String> {
    let mut cmd = command(&tools.pg_restore);
    cmd.args(args).arg(file);
    cmd.stdout(Stdio::null()).stderr(Stdio::piped());

    let child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo iniciar pg_restore: {e}"))?;
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| format!("La verificación del backup ({what}) tardó demasiado"))?
        .map_err(|e| format!("pg_restore falló al ejecutarse: {e}"))?;

    if !output.status.success() {
        return Err(format!(
            "El backup generado no pasó la verificación ({what}): {}",
            tail(&output.stderr)
        ));
    }
    Ok(())
}

#[derive(Debug, Default)]
pub struct ArchiveHeader {
    pub database: Option<String>,
    pub server_version: Option<String>,
    pub created_at: Option<String>,
}

impl ArchiveHeader {
    pub fn server_major(&self) -> Option<u32> {
        self.server_version.as_deref().and_then(parse_major)
    }
}

/// Extrae los metadatos de cabecera que emite `pg_restore --list`.
pub fn parse_header(listing: &str) -> ArchiveHeader {
    let mut header = ArchiveHeader::default();
    for line in listing.lines().take(60) {
        let Some(rest) = line.strip_prefix(';') else {
            continue;
        };
        let rest = rest.trim();
        if let Some(value) = rest.strip_prefix("dbname:") {
            header.database = Some(value.trim().to_string());
        } else if let Some(value) = rest.strip_prefix("Dumped from database version:") {
            header.server_version = Some(value.trim().to_string());
        } else if let Some(value) = rest.strip_prefix("Archive created at") {
            header.created_at = Some(value.trim().to_string());
        }
    }
    header
}

/// Devuelve el listado completo o un error si el archivo no es un dump válido.
pub async fn list(tools: &PgTools, file: &Path, timeout: Duration) -> Result<String, String> {
    let mut cmd = command(&tools.pg_restore);
    cmd.arg("--list").arg(file);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let timeout = scaled_timeout(timeout, file_len(file), 50, Duration::from_secs(30 * 60));

    let child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo iniciar pg_restore: {e}"))?;
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| "La lectura del backup tardó demasiado".to_string())?
        .map_err(|e| format!("pg_restore falló al ejecutarse: {e}"))?;

    if !output.status.success() {
        return Err(format!(
            "El archivo no es un backup válido de PostgreSQL: {}",
            tail(&output.stderr)
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Restaura el dump en una base ya creada, sin ownership ni privilegios externos.
pub async fn restore(
    tools: &PgTools,
    conn: &ConnParams,
    file: &Path,
    clean: bool,
    timeout: Duration,
) -> Result<(), String> {
    let mut cmd = command(&tools.pg_restore);
    cmd.arg("--host")
        .arg(&conn.host)
        .arg("--port")
        .arg(conn.port.to_string())
        .arg("--username")
        .arg(&conn.user)
        .arg("--dbname")
        .arg(&conn.database)
        .arg("--no-password")
        .arg("--no-owner")
        .arg("--no-privileges")
        .arg("--single-transaction")
        .arg("--exit-on-error");
    if clean {
        cmd.arg("--clean").arg("--if-exists");
    }
    cmd.arg(file);
    apply_env(&mut cmd, conn);
    cmd.stdout(Stdio::null()).stderr(Stdio::piped());
    // Restaurar recarga y reconstruye índices: ~1 MiB/s del archivo comprimido sobre el piso, tope 6 h.
    let timeout = scaled_timeout(timeout, file_len(file), 1, Duration::from_secs(6 * 60 * 60));

    let child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo iniciar pg_restore: {e}"))?;
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| {
            format!(
                "pg_restore superó el tiempo máximo ({} min) y se canceló",
                timeout.as_secs() / 60
            )
        })?
        .map_err(|e| format!("pg_restore falló al ejecutarse: {e}"))?;

    if !output.status.success() {
        return Err(format!(
            "pg_restore terminó con error: {}",
            tail(&output.stderr)
        ));
    }
    Ok(())
}

#[cfg(test)]
mod archive_header_tests {
    use super::*;

    #[test]
    fn parses_archive_header() {
        let listing = ";\n; Archive created at 2026-10-13 17:02:03 -05\n;     dbname: pos_db\n\
                       ;     Dumped from database version: 18.4\n;     Dumped by pg_dump version: 18.4\n\
                       ;\n1234; 1259 16394 TABLE public sales postgres\n";
        let header = parse_header(listing);
        assert_eq!(header.database.as_deref(), Some("pos_db"));
        assert_eq!(header.server_major(), Some(18));
        assert_eq!(
            header.created_at.as_deref(),
            Some("2026-10-13 17:02:03 -05")
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_major_version() {
        assert_eq!(parse_major("pg_dump (PostgreSQL) 18.4"), Some(18));
        assert_eq!(parse_major("pg_dump (PostgreSQL) 9.6.24"), Some(9));
        assert_eq!(parse_major("sin versión"), None);
    }

    #[test]
    fn parses_database_url() {
        let c = ConnParams::from_database_url(
            "postgres://postgres:p%40ss%3A1@localhost:5433/pos_db?sslmode=disable",
        )
        .unwrap();
        assert_eq!(c.host, "localhost");
        assert_eq!(c.port, 5433);
        assert_eq!(c.user, "postgres");
        assert_eq!(c.password.as_deref(), Some("p@ss:1"));
        assert_eq!(c.database, "pos_db");
        assert_eq!(c.ssl_mode.as_deref(), Some("disable"));
    }

    #[test]
    fn database_url_requires_database_name() {
        assert!(ConnParams::from_database_url("postgres://u:p@localhost:5432").is_err());
    }
}

#[cfg(test)]
mod watchdog_tests {
    use super::*;

    const MIB: u64 = 1024 * 1024;

    #[test]
    fn the_limit_grows_with_the_size_and_has_a_ceiling() {
        let base = Duration::from_secs(30 * 60);
        let cap = Duration::from_secs(4 * 3600);
        assert_eq!(scaled_timeout(base, 0, 5, cap), base);
        assert_eq!(scaled_timeout(base, 3000 * MIB, 5, cap), base + Duration::from_secs(600));
        assert_eq!(scaled_timeout(base, 10_000_000 * MIB, 5, cap), cap);
        // Nunca baja del piso aunque la velocidad sea absurda.
        assert_eq!(scaled_timeout(base, MIB, 0, cap), base + Duration::from_secs(1));
    }

    #[test]
    fn verdict_cuts_on_total_time_or_on_no_growth_only() {
        let (timeout, stall) = (Duration::from_secs(600), Duration::from_secs(300));
        assert_eq!(verdict(Duration::from_secs(100), Duration::from_secs(10), timeout, stall), None);
        assert_eq!(verdict(Duration::from_secs(601), Duration::from_secs(1), timeout, stall), Some(Stop::TimedOut));
        assert_eq!(verdict(Duration::from_secs(400), Duration::from_secs(301), timeout, stall), Some(Stop::Stalled));
        // Un volcado grande que sigue creciendo no se corta por llevar mucho tiempo mientras esté dentro del tope.
        assert_eq!(verdict(Duration::from_secs(590), Duration::from_secs(2), timeout, stall), None);
    }

    /// Proceso que no escribe nada y no termina en un rato.
    fn sleeper() -> Command {
        #[cfg(windows)]
        {
            let mut cmd = Command::new("ping");
            cmd.args(["-n", "30", "127.0.0.1"]);
            cmd
        }
        #[cfg(not(windows))]
        {
            let mut cmd = Command::new("sleep");
            cmd.arg("30");
            cmd
        }
    }

    #[tokio::test]
    async fn a_dump_that_stops_growing_is_cut_with_a_clear_reason() {
        let dir = std::env::temp_dir().join(format!("cf_stall_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.dump");
        std::fs::write(&file, b"x").unwrap();
        let mut cmd = sleeper();
        cmd.stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        let child = cmd.spawn().unwrap();
        let started = std::time::Instant::now();
        let error = supervise(child, Some(&file), Duration::from_secs(25), Duration::from_millis(400), Duration::from_millis(100), "pg_dump")
            .await
            .unwrap_err();
        assert!(error.contains("sin avanzar"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(10), "se cortó por falta de avance, no por el tope");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn a_process_over_the_total_limit_is_cut() {
        let mut cmd = sleeper();
        cmd.stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        let child = cmd.spawn().unwrap();
        let error = supervise(child, None, Duration::from_millis(300), Duration::from_secs(60), Duration::from_millis(100), "pg_restore")
            .await
            .unwrap_err();
        assert!(error.contains("tiempo máximo"), "{error}");
    }

    #[tokio::test]
    async fn a_growing_file_keeps_the_process_alive_until_it_ends() {
        let dir = std::env::temp_dir().join(format!("cf_grow_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("b.dump");
        std::fs::write(&file, b"x").unwrap();
        let writer_path = file.clone();
        let writer = tokio::spawn(async move {
            for i in 0..12u8 {
                tokio::time::sleep(Duration::from_millis(100)).await;
                std::fs::write(&writer_path, vec![b'x'; 10 + usize::from(i)]).unwrap();
            }
        });
        let mut cmd = sleeper();
        cmd.stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
        let child = cmd.spawn().unwrap();
        // El archivo crece ~1,2 s; el piso de «sin avance» es 600 ms: no debe cortar mientras crece.
        let result = tokio::time::timeout(
            Duration::from_millis(1000),
            supervise(child, Some(&file), Duration::from_secs(25), Duration::from_millis(600), Duration::from_millis(100), "pg_dump"),
        )
        .await;
        assert!(result.is_err(), "sigue vivo (nuestro timeout externo venció primero)");
        writer.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
