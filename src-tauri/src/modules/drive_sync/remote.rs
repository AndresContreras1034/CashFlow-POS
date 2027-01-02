//! Transporte por HTTPS hacia el script de Apps Script del negocio
//! (`docs/drive-script/Codigo.gs`): el PC lee y escribe la carpeta
//! `CashFlow-Sync` directamente en la nube. Lo elige
//! `remote_config::select_transport` con la dirección de script guardada; la
//! clave vive solo en el Administrador de credenciales.
//!
//! Usa el cliente HTTP bloqueante, así que se llama desde `blocking(...)`. El cliente se crea en cada llamada: así este valor
//! se puede crear o soltar desde código async sin que el cliente bloqueante
//! entre en pánico.

use std::time::Duration;

use serde_json::{json, Value};

use super::transport::{sha256_hex, RemoteEntry, SyncTransport};
use crate::errors::app_error::AppError;

const TIMEOUT: Duration = Duration::from_secs(120);
/// Lo más que acepta el script en un `batch`.
const BATCH_MAX: usize = 25;

pub struct RemoteScriptTransport {
    url: String,
    key: String,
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

/// Solo HTTPS hacia el script de Google (la clave viaja en cada llamada, así que no se
/// acepta cualquier servidor). En pruebas también `http://localhost` / `127.0.0.1`.
fn valid_url(url: &str) -> bool {
    if url.contains(char::is_whitespace) {
        return false;
    }
    let host_of = |rest: &str| rest.split(['/', '?', '#']).next().unwrap_or_default().to_ascii_lowercase();
    if let Some(rest) = url.strip_prefix("https://") {
        return matches!(host_of(rest).as_str(), "script.google.com" | "script.googleusercontent.com");
    }
    #[cfg(test)]
    if let Some(rest) = url.strip_prefix("http://") {
        let host = rest.split(['/', ':']).next().unwrap_or_default();
        return host == "127.0.0.1" || host == "localhost";
    }
    false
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
            return Err(AppError::validation("La dirección del script debe ser de script.google.com (https://script.google.com/macros/s/…/exec)"));
        }
        if key.is_empty() {
            return Err(AppError::validation("Falta la clave del script"));
        }
        Ok(Self { url, key })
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
                .and_then(|ops| self.call("batch", &[], json!({ "ops": ops })))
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
                Err(_) => out.extend(one_by_one(chunk)),
            }
        }
        out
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
        self.finish_move(from, to, &expected)
    }
}

impl RemoteScriptTransport {
    /// Borra el origen ya copiado y verificado.
    fn finish_move(&self, from: &str, to: &str, expected: &str) -> Result<(), AppError> {
        match self.remove(from) {
            // Un reintento de red puede repetir un borrado que ya se hizo: si el origen ya no
            // está y el destino sigue verificado, el movimiento terminó bien.
            Err(error) if super::transport::is_missing(&error) => {
                if self.read(to).is_ok_and(|bytes| sha256_hex(&bytes) == expected) {
                    Ok(())
                } else {
                    Err(error)
                }
            }
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::testing::{fake_script, fake_script_with, KEY};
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
    fn solo_el_host_de_google_y_la_maquina_local_en_pruebas() {
        for bad in [
            "https://evil.example/exec",
            "https://script.google.com.evil.example/exec",
            "https://evil.example/script.google.com/exec",
            "https://script.google.com@evil.example/exec",
            "https://script.google.com:8443/exec",
            "https://script.google.com.evil.example",
        ] {
            assert!(RemoteScriptTransport::new(bad, KEY).is_err(), "{bad}");
        }
        for ok in ["https://script.google.com/macros/s/x/exec", "https://script.googleusercontent.com/macros/echo?user_content_key=1"] {
            assert!(RemoteScriptTransport::new(ok, KEY).is_ok(), "{ok}");
        }
    }

    #[test]
    fn un_borrado_repetido_tras_un_reintento_cuenta_como_exito() {
        let (url, files) = fake_script();
        let t = RemoteScriptTransport::new(url, KEY).unwrap();
        let bytes = b"{\"ventas\":3}";
        t.write("procesadas/V001/J.json", bytes).unwrap();
        // El primer borrado llegó al script pero se perdió la respuesta: el origen ya no está.
        assert!(files.lock().unwrap().get("jornadas/V001/J.json").is_none());
        t.finish_move("jornadas/V001/J.json", "procesadas/V001/J.json", &sha256_hex(bytes)).unwrap();
        // Con el destino distinto o ausente, el «No existe» sigue siendo un error.
        assert!(t.finish_move("jornadas/V001/J.json", "procesadas/V001/J.json", &sha256_hex(b"otro")).is_err());
        assert!(t.finish_move("jornadas/V001/J.json", "procesadas/V001/NO.json", &sha256_hex(bytes)).is_err());
    }

    #[test]
    fn solo_https_salvo_la_maquina_local() {
        for ok in ["https://script.google.com/macros/s/x/exec", "http://127.0.0.1:8080/exec", "http://localhost/exec"] {
            assert!(RemoteScriptTransport::new(ok, KEY).is_ok(), "{ok}");
        }
        for bad in ["http://script.google.com/exec", "https://example.com/exec", "ftp://x", "script.google.com", "https://", "https://a b"] {
            assert!(RemoteScriptTransport::new(bad, KEY).is_err(), "{bad}");
        }
        assert!(RemoteScriptTransport::new("https://script.google.com/x/exec", "  ").is_err());
    }
}
