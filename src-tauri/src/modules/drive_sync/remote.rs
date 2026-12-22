//! Transporte por HTTPS hacia el script de Apps Script del negocio
//! (`docs/drive-script/Codigo.gs`): el PC lee y escribe la carpeta
//! `CashFlow-Sync` directamente en la nube. Lo elige
//! `remote_config::select_transport` con la dirección de script guardada; la
//! clave vive solo en el Administrador de credenciales.
//!
//! Usa el cliente HTTP bloqueante, así que se llama desde `blocking(...)`. El cliente se crea en cada llamada: así este valor
//! se puede crear o soltar desde código async sin que el cliente bloqueante
//! entre en pánico.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{json, Value};

use super::transport::{sha256_hex, RemoteEntry, SyncTransport};
use crate::errors::app_error::AppError;

const TIMEOUT: Duration = Duration::from_secs(60);
/// Lo más que acepta el script en un `batch`.
const BATCH_MAX: usize = 25;
/// Contenido máximo que se manda en un solo `batch` (el cuerpo viaja entero por HTTPS).
const BATCH_MAX_BYTES: usize = 4 * 1024 * 1024;

pub struct RemoteScriptTransport {
    url: String,
    key: String,
    /// El script rechazó `batch` (versión anterior): el resto de esta conexión va de una en una.
    no_batch: AtomicBool,
}

// A mano: la clave nunca debe salir en un registro ni en un mensaje de error.
impl std::fmt::Debug for RemoteScriptTransport {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RemoteScriptTransport")
            .field("url", &self.url)
            .field("key", &"***")
            .finish()
    }
}

fn internal(message: impl Into<String>) -> AppError {
    AppError::Internal(message.into())
}

/// Solo HTTPS, salvo `localhost`/`127.0.0.1` (pruebas con un servidor falso).
fn valid_url(url: &str) -> bool {
    let rest = if let Some(rest) = url.strip_prefix("https://") {
        rest
    } else if let Some(rest) = url.strip_prefix("http://") {
        let host = rest.split(['/', ':']).next().unwrap_or_default();
        if host != "127.0.0.1" && host != "localhost" {
            return false;
        }
        rest
    } else {
        return false;
    };
    !rest.is_empty() && !url.contains(char::is_whitespace)
}

/// Un tramo de ruta: un nombre simple, sin `..`, barras ni `:`.
fn segment(text: &str) -> Result<String, AppError> {
    if text.is_empty() || text == "." || text == ".." || text.contains(['/', '\\', ':']) || text.len() > 200 {
        return Err(AppError::validation("Ruta de sincronización no válida"));
    }
    Ok(text.to_string())
}

/// `a/b/c.json` -> (`["a","b"]`, `"c.json"`).
fn split_file(relative: &str) -> Result<(Vec<String>, String), AppError> {
    let mut parts = relative.split('/').map(segment).collect::<Result<Vec<_>, _>>()?;
    let name = parts.pop().ok_or_else(|| AppError::validation("Ruta de sincronización no válida"))?;
    Ok((parts, name))
}

/// Carpeta: vacía (la raíz) o `a/b`.
fn split_dir(prefix: &str) -> Result<Vec<String>, AppError> {
    if prefix.is_empty() {
        return Ok(Vec::new());
    }
    prefix.split('/').map(segment).collect()
}

/// Entradas de la respuesta de `list_tree`; lo que llegue de la red no se da por bueno.
fn parse_entries(data: &Value, dir: &[String]) -> Result<Vec<RemoteEntry>, AppError> {
    let entries = data
        .get("entries")
        .and_then(Value::as_array)
        .ok_or_else(|| internal("La respuesta del script no trae la lista de archivos."))?;
    let base = dir.join("/");
    let mut out = Vec::with_capacity(entries.len());
    for entry in entries {
        let path = entry.get("path").and_then(Value::as_str).unwrap_or_default();
        let inside = base.is_empty() || path.starts_with(&format!("{base}/"));
        if !inside || path.split('/').any(|part| segment(part).is_err()) {
            continue;
        }
        out.push(RemoteEntry {
            relative_path: path.to_string(),
            size: entry.get("size").and_then(Value::as_u64).unwrap_or(0),
            modified_ms: entry.get("lastModified").and_then(Value::as_i64).unwrap_or(0),
        });
    }
    out.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(out)
}

impl RemoteScriptTransport {
    /// `url` es la dirección `…/exec` del script; `key` su clave del PC.
    pub fn new(url: impl Into<String>, key: impl Into<String>) -> Result<Self, AppError> {
        let (url, key) = (url.into().trim().to_string(), key.into().trim().to_string());
        if !valid_url(&url) {
            return Err(AppError::validation("La dirección del script debe empezar por https://"));
        }
        if key.is_empty() {
            return Err(AppError::validation("Falta la clave del script"));
        }
        Ok(Self { url, key, no_batch: AtomicBool::new(false) })
    }

    /// Una llamada `batch` con todas estas operaciones; devuelve un resultado por operación.
    fn batch_call(&self, ops: &[Value]) -> Result<Vec<Value>, AppError> {
        let data = self.call("batch", &[], json!({ "ops": ops }))?;
        data.get("results")
            .and_then(Value::as_array)
            .filter(|results| results.len() == ops.len())
            .cloned()
            .ok_or_else(|| internal("La respuesta del script no trae los resultados."))
    }

    /// Manda las operaciones válidas en tantos `batch` como hagan falta (por cantidad y tamaño).
    /// `ops[i]` es `Err` si la operación no se pudo armar (ruta no válida): ese error es su resultado
    /// y no se envía. `finish` interpreta el resultado de una operación; `single` repite la
    /// operación de una en una cuando el script no entiende `batch` (script anterior o respuesta
    /// rara). Sin conexión no se insiste: ya se reintentó dentro de `call`.
    fn run_batched<T>(
        &self,
        ops: Vec<Result<(Value, usize), AppError>>,
        finish: impl Fn(usize, &Value) -> Result<T, AppError>,
        single: impl Fn(usize) -> Result<T, AppError>,
    ) -> Vec<Result<T, AppError>> {
        let mut out: Vec<Option<Result<T, AppError>>> = ops.iter().map(|_| None).collect();
        let mut chunk: Vec<usize> = Vec::new();
        let mut chunk_bytes = 0usize;
        let flush = |chunk: &mut Vec<usize>, out: &mut Vec<Option<Result<T, AppError>>>, ops: &[Result<(Value, usize), AppError>]| {
            if chunk.is_empty() {
                return;
            }
            let values: Vec<Value> = chunk.iter().filter_map(|&i| ops[i].as_ref().ok().map(|(op, _)| op.clone())).collect();
            let attempt = if self.no_batch.load(Ordering::Relaxed) {
                Err(internal("Este script no usa batch."))
            } else {
                self.batch_call(&values)
            };
            match attempt {
                Ok(results) => {
                    for (&i, item) in chunk.iter().zip(&results) {
                        out[i] = Some(if item.get("ok").and_then(Value::as_bool) == Some(true) {
                            finish(i, item)
                        } else {
                            let reason = item.get("error").and_then(Value::as_str).unwrap_or("error desconocido");
                            Err(internal(format!("Drive rechazó la orden: {reason}")))
                        });
                    }
                }
                Err(AppError::Internal(message)) if message.starts_with("Sin conexión") => {
                    for &i in chunk.iter() {
                        out[i] = Some(Err(internal("Sin conexión con Drive. Se reintentará.")));
                    }
                }
                Err(_) => {
                    self.no_batch.store(true, Ordering::Relaxed);
                    for &i in chunk.iter() {
                        out[i] = Some(single(i));
                    }
                }
            }
            chunk.clear();
        };
        for (i, op) in ops.iter().enumerate() {
            match op {
                Err(e) => out[i] = Some(Err(AppError::validation(&e.to_string()))),
                Ok((_, size)) => {
                    if !chunk.is_empty() && (chunk.len() >= BATCH_MAX || chunk_bytes + size > BATCH_MAX_BYTES) {
                        flush(&mut chunk, &mut out, &ops);
                        chunk_bytes = 0;
                    }
                    chunk.push(i);
                    chunk_bytes += size;
                }
            }
        }
        flush(&mut chunk, &mut out, &ops);
        out.into_iter().map(|r| r.unwrap_or_else(|| Err(internal("Operación sin resultado.")))).collect()
    }

    fn call(&self, command: &str, path: &[String], extra: Value) -> Result<Value, AppError> {
        let mut body = json!({ "key": self.key, "command": command, "path": path });
        if let (Some(target), Some(more)) = (body.as_object_mut(), extra.as_object()) {
            target.extend(more.clone());
        }
        let client = reqwest::blocking::Client::builder()
            .timeout(TIMEOUT)
            .build()
            .map_err(|_| internal("No se pudo preparar la conexión con Drive."))?;
        // Cuerpo de texto sin cabeceras propias, como el celular: el script no atiende la consulta previa.
        // Un corte breve de red no debe perder la vuelta: se reintenta dos veces con espera creciente.
        let mut text = None;
        for (attempt, wait_ms) in [0u64, 800, 2500].into_iter().enumerate() {
            if wait_ms > 0 {
                std::thread::sleep(std::time::Duration::from_millis(wait_ms));
            }
            match client.post(&self.url).body(body.to_string()).send().and_then(|response| response.text()) {
                Ok(t) => {
                    text = Some(t);
                    break;
                }
                Err(_) if attempt < 2 => continue,
                Err(_) => {}
            }
        }
        let text = text.ok_or_else(|| internal("Sin conexión con Drive. Se reintentará."))?;
        let data: Value = serde_json::from_str(&text).map_err(|_| {
            internal("El script de Drive no respondió como se esperaba. Revisa que la implementación sea pública y esté al día.")
        })?;
        if data.get("ok").and_then(Value::as_bool) == Some(true) {
            Ok(data)
        } else {
            let reason = data.get("error").and_then(Value::as_str).unwrap_or("error desconocido");
            Err(internal(format!("Drive rechazó la orden: {reason}")))
        }
    }
}

impl SyncTransport for RemoteScriptTransport {
    fn list(&self, prefix: &str) -> Result<Vec<RemoteEntry>, AppError> {
        let dir = split_dir(prefix)?;
        parse_entries(&self.call("list_tree", &dir, json!({}))?, &dir)
    }

    fn read(&self, relative_path: &str) -> Result<Vec<u8>, AppError> {
        let (dir, name) = split_file(relative_path)?;
        let data = self.call("read", &dir, json!({ "name": name }))?;
        data.get("content")
            .and_then(Value::as_str)
            .map(|text| text.as_bytes().to_vec())
            .ok_or_else(|| internal("La respuesta del script no trae el contenido del archivo."))
    }

    fn read_many(&self, paths: &[String]) -> Vec<Result<Vec<u8>, AppError>> {
        let one_by_one = |paths: &[String]| paths.iter().map(|path| self.read(path)).collect::<Vec<_>>();
        let mut out: Vec<Result<Vec<u8>, AppError>> = Vec::with_capacity(paths.len());
        for chunk in paths.chunks(BATCH_MAX) {
            let ops: Result<Vec<Value>, AppError> = chunk
                .iter()
                .map(|path| split_file(path).map(|(dir, name)| json!({ "command": "read", "path": dir, "name": name })))
                .collect();
            let results = ops
                .and_then(|ops| {
                    if self.no_batch.load(Ordering::Relaxed) {
                        return Err(internal("Este script no usa batch."));
                    }
                    self.call("batch", &[], json!({ "ops": ops }))
                })
                .and_then(|data| {
                    data.get("results")
                        .and_then(Value::as_array)
                        .filter(|results| results.len() == chunk.len())
                        .cloned()
                        .ok_or_else(|| internal("La respuesta del script no trae los resultados."))
                });
            match results {
                Ok(results) => out.extend(results.iter().map(|item| {
                    if item.get("ok").and_then(Value::as_bool) == Some(true) {
                        item.get("content")
                            .and_then(Value::as_str)
                            .map(|text| text.as_bytes().to_vec())
                            .ok_or_else(|| internal("La respuesta del script no trae el contenido del archivo."))
                    } else {
                        Err(internal("Drive rechazó la lectura."))
                    }
                })),
                // Script anterior sin `batch` (o respuesta rara): de una en una, como siempre.
                Err(_) => {
                    self.no_batch.store(true, Ordering::Relaxed);
                    out.extend(one_by_one(chunk));
                }
            }
        }
        out
    }

    fn list_many(&self, prefixes: &[String]) -> Vec<Result<Vec<RemoteEntry>, AppError>> {
        let dirs: Vec<Result<Vec<String>, AppError>> = prefixes.iter().map(|prefix| split_dir(prefix)).collect();
        let ops = dirs
            .iter()
            .map(|dir| match dir {
                Ok(dir) => Ok((json!({ "command": "list_tree", "path": dir }), 0)),
                Err(e) => Err(AppError::validation(&e.to_string())),
            })
            .collect();
        self.run_batched(
            ops,
            |i, item| parse_entries(item, dirs[i].as_ref().map_or(&[][..], Vec::as_slice)),
            |i| self.list(&prefixes[i]),
        )
    }

    fn write_many(&self, files: &[(String, Vec<u8>)]) -> Vec<Result<(), AppError>> {
        let ops = files
            .iter()
            .map(|(path, bytes)| {
                let (dir, name) = split_file(path)?;
                let content = std::str::from_utf8(bytes)
                    .map_err(|_| AppError::validation("Solo se pueden enviar archivos de texto a Drive"))?;
                Ok((json!({ "command": "write", "path": dir, "name": name, "content": content }), bytes.len()))
            })
            .collect();
        self.run_batched(ops, |_, _| Ok(()), |i| self.write(&files[i].0, &files[i].1))
    }

    fn remove_many(&self, paths: &[String]) -> Vec<Result<(), AppError>> {
        let ops = paths
            .iter()
            .map(|path| split_file(path).map(|(dir, name)| (json!({ "command": "remove", "path": dir, "name": name }), 0)))
            .collect();
        self.run_batched(ops, |_, _| Ok(()), |i| self.remove(&paths[i]))
    }

    /// Lo mismo que `move_verified`, por fases para juntar las llamadas: leer los orígenes, escribir
    /// los destinos, leer los destinos y comparar el SHA-256, y solo entonces borrar los orígenes.
    fn move_verified_many(&self, moves: &[(String, String)]) -> Vec<Result<(), AppError>> {
        let mut out: Vec<Option<Result<(), AppError>>> = moves.iter().map(|_| None).collect();
        let mut active: Vec<usize> = Vec::new();
        for (i, (from, to)) in moves.iter().enumerate() {
            if from == to {
                out[i] = Some(Err(AppError::validation("El origen y el destino son el mismo archivo")));
            } else {
                active.push(i);
            }
        }
        let sources: Vec<String> = active.iter().map(|&i| moves[i].0.clone()).collect();
        let mut copies: Vec<(usize, Vec<u8>)> = Vec::new();
        for (&i, read) in active.iter().zip(self.read_many(&sources)) {
            match read {
                Ok(bytes) => copies.push((i, bytes)),
                Err(e) => out[i] = Some(Err(e)),
            }
        }
        let writes: Vec<(String, Vec<u8>)> = copies.iter().map(|(i, bytes)| (moves[*i].1.clone(), bytes.clone())).collect();
        let mut written: Vec<(usize, String)> = Vec::new();
        for ((i, bytes), result) in copies.iter().zip(self.write_many(&writes)) {
            match result {
                Ok(()) => written.push((*i, sha256_hex(bytes))),
                Err(e) => out[*i] = Some(Err(e)),
            }
        }
        let targets: Vec<String> = written.iter().map(|(i, _)| moves[*i].1.clone()).collect();
        let mut verified: Vec<usize> = Vec::new();
        for ((i, expected), read) in written.iter().zip(self.read_many(&targets)) {
            match read {
                Ok(bytes) if sha256_hex(&bytes) == *expected => verified.push(*i),
                Ok(_) => out[*i] = Some(Err(internal("La copia no coincide con el original; el archivo no se movió"))),
                Err(e) => out[*i] = Some(Err(e)),
            }
        }
        let origins: Vec<String> = verified.iter().map(|&i| moves[i].0.clone()).collect();
        for (&i, result) in verified.iter().zip(self.remove_many(&origins)) {
            out[i] = Some(result);
        }
        out.into_iter().map(|r| r.unwrap_or_else(|| Err(internal("Operación sin resultado.")))).collect()
    }

    fn write(&self, relative_path: &str, bytes: &[u8]) -> Result<(), AppError> {
        let (dir, name) = split_file(relative_path)?;
        // El script guarda texto: los archivos de la sincronización son JSON o texto.
        let content = std::str::from_utf8(bytes)
            .map_err(|_| AppError::validation("Solo se pueden enviar archivos de texto a Drive"))?;
        self.call("write", &dir, json!({ "name": name, "content": content })).map(|_| ())
    }

    fn remove(&self, relative_path: &str) -> Result<(), AppError> {
        let (dir, name) = split_file(relative_path)?;
        self.call("remove", &dir, json!({ "name": name })).map(|_| ())
    }

    /// Lee, escribe, vuelve a leer el destino y compara el SHA-256; solo entonces borra el origen.
    fn move_verified(&self, from: &str, to: &str) -> Result<(), AppError> {
        if from == to {
            return Err(AppError::validation("El origen y el destino son el mismo archivo"));
        }
        let bytes = self.read(from)?;
        let expected = sha256_hex(&bytes);
        self.write(to, &bytes)?;
        if sha256_hex(&self.read(to)?) != expected {
            return Err(internal("La copia no coincide con el original; el archivo no se movió"));
        }
        self.remove(from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::testing::{fake_script, fake_script_counted, fake_script_with, KEY};
    use std::sync::atomic::Ordering;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn escribe_lee_lista_y_borra() {
        let (url, files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        t.write("inventario/Inventario_a.json", r#"{"x":"ñ"}"#.as_bytes()).unwrap();
        t.write("jornadas/V001/Jornada_1.json", b"{}").unwrap();
        assert_eq!(t.read("inventario/Inventario_a.json").unwrap(), r#"{"x":"ñ"}"#.as_bytes());
        let all = t.list("").unwrap();
        assert_eq!(all.len(), 2);
        let only = t.list("jornadas").unwrap();
        assert_eq!(only.iter().map(|e| e.relative_path.as_str()).collect::<Vec<_>>(), ["jornadas/V001/Jornada_1.json"]);
        t.remove("jornadas/V001/Jornada_1.json").unwrap();
        assert!(t.read("jornadas/V001/Jornada_1.json").is_err());
        assert_eq!(files.lock().unwrap().len(), 1);
    }

    #[test]
    fn lee_varios_juntos_con_batch_y_sin_batch_de_uno_en_uno() {
        for with_batch in [true, false] {
            let (url, _files) = fake_script_with(with_batch);
            let t = RemoteScriptTransport::new(url, KEY).unwrap();
            t.write("jornadas/V001/Perfil_V001.json", b"{\"a\":1}").unwrap();
            t.write("jornadas/V002/Perfil_V002.json", b"{\"b\":2}").unwrap();
            let paths = vec![
                "jornadas/V001/Perfil_V001.json".to_string(),
                "jornadas/V999/No_existe.json".to_string(),
                "jornadas/V002/Perfil_V002.json".to_string(),
            ];
            let out = t.read_many(&paths);
            assert_eq!(out.len(), 3, "batch={with_batch}");
            assert_eq!(out[0].as_ref().unwrap(), b"{\"a\":1}");
            assert!(out[1].is_err(), "una que falta no tumba las demás");
            assert_eq!(out[2].as_ref().unwrap(), b"{\"b\":2}");
        }
    }


    #[test]
    fn escribe_lista_mueve_y_borra_varios_con_batch_y_sin_batch() {
        for with_batch in [true, false] {
            let (url, files, calls) = fake_script_counted(with_batch);
            let t = RemoteScriptTransport::new(url, KEY).unwrap();
            let many: Vec<(String, Vec<u8>)> =
                (0..30).map(|n| (format!("inventario/Inventario_{n:02}.json"), format!("{{\"n\":{n}}}").into_bytes())).collect();
            let mut with_bad = many.clone();
            with_bad.push(("../fuera.json".to_string(), b"{}".to_vec()));
            with_bad.push(("inventario/binario.json".to_string(), vec![0xff, 0xfe]));
            calls.store(0, Ordering::SeqCst);
            let written = t.write_many(&with_bad);
            assert_eq!(written.len(), 32, "batch={with_batch}");
            assert!(written[..30].iter().all(Result::is_ok), "batch={with_batch}");
            assert!(written[30].is_err() && written[31].is_err(), "las no válidas fallan sin llamar a la red");
            assert_eq!(files.lock().unwrap().len(), 30);
            // Con batch: 30 archivos = 2 llamadas (25 + 5). Sin batch: 1 intento fallido + 1 por archivo.
            assert_eq!(calls.load(Ordering::SeqCst), if with_batch { 2 } else { 1 + 30 }, "batch={with_batch}");

            calls.store(0, Ordering::SeqCst);
            let listed = t.list_many(&["inventario".to_string(), "jornadas".to_string(), "../x".to_string()]);
            assert_eq!(listed[0].as_ref().unwrap().len(), 30);
            assert!(listed[1].as_ref().unwrap().is_empty());
            assert!(listed[2].is_err());
            // Sin batch ya se sabe que el script no lo usa: una llamada por carpeta.
            assert_eq!(calls.load(Ordering::SeqCst), if with_batch { 1 } else { 2 });

            // Mover: uno falta (error propio), el resto se copia, verifica y borra.
            let moves: Vec<(String, String)> = (0..3)
                .map(|n| (format!("inventario/Inventario_{n:02}.json"), format!("inventario/archivo/Inventario_{n:02}.json")))
                .chain([("inventario/falta.json".to_string(), "inventario/archivo/falta.json".to_string())])
                .chain([("inventario/Inventario_05.json".to_string(), "inventario/Inventario_05.json".to_string())])
                .collect();
            let moved = t.move_verified_many(&moves);
            assert!(moved[..3].iter().all(Result::is_ok), "batch={with_batch}: {moved:?}");
            assert!(moved[3].is_err() && moved[4].is_err());
            {
                let files = files.lock().unwrap();
                assert!(!files.contains_key("inventario/Inventario_01.json"));
                assert_eq!(files.get("inventario/archivo/Inventario_01.json").map(String::as_str), Some("{\"n\":1}"));
                assert!(files.contains_key("inventario/Inventario_05.json"), "mover a sí mismo no borra");
            }

            // Borrar varios: el que no existe da error y no tumba a los demás.
            let removed = t.remove_many(&[
                "inventario/Inventario_10.json".to_string(),
                "inventario/no_existe.json".to_string(),
                "inventario/Inventario_11.json".to_string(),
            ]);
            assert!(removed[0].is_ok() && removed[1].is_err() && removed[2].is_ok(), "batch={with_batch}");
            assert!(!files.lock().unwrap().contains_key("inventario/Inventario_11.json"));
        }
    }

    #[test]
    fn sin_conexion_un_batch_no_se_repite_archivo_por_archivo() {
        // Un servidor que corta cada conexión: el batch se intenta 3 veces (sus reintentos) y ahí termina.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/exec", listener.local_addr().unwrap());
        let accepted = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = accepted.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                counter.fetch_add(1, Ordering::SeqCst);
                drop(stream);
            }
        });
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        let out = t.write_many(&[("a/x.json".to_string(), b"{}".to_vec()), ("a/y.json".to_string(), b"{}".to_vec())]);
        assert!(out.iter().all(|r| r.as_ref().is_err_and(|e| e.to_string().contains("Sin conexión"))), "{out:?}");
        assert_eq!(accepted.load(Ordering::SeqCst), 3, "un solo batch con sus reintentos, no uno por archivo");
    }

    #[test]
    fn mueve_verificando_y_borra_el_origen() {
        let (url, files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        t.write("jornadas/V001/J.json", b"{\"ventas\":3}").unwrap();
        t.move_verified("jornadas/V001/J.json", "procesadas/V001/J.json").unwrap();
        let files = files.lock().unwrap();
        assert!(!files.contains_key("jornadas/V001/J.json"));
        assert_eq!(files.get("procesadas/V001/J.json").map(String::as_str), Some("{\"ventas\":3}"));
    }

    #[test]
    fn mover_a_si_mismo_o_un_origen_que_falta_no_borra_nada() {
        let (url, files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        t.write("a/x.json", b"{}").unwrap();
        assert!(t.move_verified("a/x.json", "a/x.json").is_err());
        assert!(t.move_verified("a/falta.json", "b/falta.json").is_err());
        assert_eq!(files.lock().unwrap().len(), 1);
    }

    #[test]
    fn una_clave_mala_falla_sin_filtrar_la_clave() {
        let (url, _) = fake_script();
        let t = RemoteScriptTransport::new(url, "otra-clave-equivocada").unwrap();
        let error = t.list("").unwrap_err().to_string();
        assert!(error.contains("rechazó"), "{error}");
        assert!(!error.contains("otra-clave-equivocada"));
        assert!(!format!("{t:?}").contains("otra-clave-equivocada"));
    }

    #[test]
    fn una_pagina_que_no_es_json_da_un_mensaje_claro() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/exec", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>");
            }
        });
        let error = RemoteScriptTransport::new(url, KEY).unwrap().list("").unwrap_err().to_string();
        assert!(error.contains("no respondió como se esperaba"), "{error}");
    }

    #[test]
    fn rechaza_rutas_peligrosas_sin_llamar_a_la_red() {
        // Dirección que no existe: si llegara a llamar, fallaría con otro mensaje.
        let t = RemoteScriptTransport::new("https://script.google.com/macros/s/x/exec", KEY).unwrap();
        for bad in ["../x.json", "a/../../x.json", "/abs.json", "a\\b.json", "C:/x.json", "a//b.json", ""] {
            let error = t.read(bad).unwrap_err().to_string();
            assert!(error.contains("no válida"), "{bad}: {error}");
        }
        assert!(t.list("../fuera").is_err());
        assert!(t.write("a/b.json", &[0xff, 0xfe]).is_err());
    }

    #[test]
    fn ignora_entradas_raras_de_la_respuesta() {
        let data = json!({ "entries": [
            { "path": "jornadas/V001/ok.json", "size": 5, "lastModified": 7 },
            { "path": "jornadas/../secreto.json" },
            { "path": "inventario/otra.json" },
            { "path": "jornadas//vacio.json" },
        ]});
        let entries = parse_entries(&data, &["jornadas".to_string()]).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].relative_path, "jornadas/V001/ok.json");
        assert!(parse_entries(&json!({}), &[]).is_err());
    }

    #[test]
    fn solo_https_salvo_la_maquina_local() {
        for ok in ["https://script.google.com/macros/s/x/exec", "http://127.0.0.1:8080/exec", "http://localhost/exec"] {
            assert!(RemoteScriptTransport::new(ok, KEY).is_ok(), "{ok}");
        }
        for bad in ["http://script.google.com/exec", "ftp://x", "script.google.com", "https://", "https://a b"] {
            assert!(RemoteScriptTransport::new(bad, KEY).is_err(), "{bad}");
        }
        assert!(RemoteScriptTransport::new("https://script.google.com/x/exec", "  ").is_err());
    }
}
