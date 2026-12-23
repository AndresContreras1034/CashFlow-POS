//! Servidor falso del script de Drive (misma lógica que `Codigo.gs`, en memoria)
//! para probar el transporte remoto sin red. Solo para pruebas.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

pub const KEY: &str = "clave-secreta-de-prueba";

/// Candado de TODA prueba que llame a `scan_once`. Ese escáner tiene un candado global y usa
/// `try_lock`: si otro escaneo (de otra prueba, en el mismo proceso) lo tiene, devuelve el estado
/// SIN escanear. Dos pruebas en paralelo se lo quitaban y una veía sus archivos sin tocar
/// (ciclo_tests.rs «sigue sin quitarse el archivo» de forma intermitente). Las pruebas del relé
/// y las del ciclo lo toman completo, así que se ejecutan de una en una.
pub static SCAN_GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Servidor falso con la misma lógica que `Codigo.gs`, en memoria.
pub fn fake_script() -> (String, Arc<Mutex<BTreeMap<String, String>>>) {
    fake_script_with(true)
}

/// Igual, pero con o sin el comando `batch` (un script anterior no lo tiene).
pub fn fake_script_with(batch: bool) -> (String, Arc<Mutex<BTreeMap<String, String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/exec", listener.local_addr().unwrap());
    let files: Arc<Mutex<BTreeMap<String, String>>> = Arc::default();
    let shared = files.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut raw = Vec::new();
            let mut chunk = [0u8; 4096];
            let body = loop {
                let read = stream.read(&mut chunk).unwrap_or(0);
                raw.extend_from_slice(&chunk[..read]);
                let text = String::from_utf8_lossy(&raw).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let length = text[..end]
                        .lines()
                        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
                        .unwrap_or(0);
                    if raw.len() >= end + 4 + length {
                        break String::from_utf8_lossy(&raw[end + 4..end + 4 + length]).to_string();
                    }
                }
                if read == 0 {
                    break String::new();
                }
            };
            let reply = handle(&shared, &body, batch);
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                reply.len(),
                reply
            );
        }
    });
    (url, files)
}

fn handle(files: &Mutex<BTreeMap<String, String>>, body: &str, batch: bool) -> String {
    let Ok(request) = serde_json::from_str::<Value>(body) else { return "<html>login</html>".into() };
    if request["key"] != KEY {
        return json!({ "ok": false, "error": "La clave de conexión no es válida." }).to_string();
    }
    if batch && request["command"] == "batch" {
        let results: Vec<Value> = request["ops"]
            .as_array()
            .map(|ops| {
                ops.iter()
                    .map(|op| {
                        let mut op = op.clone();
                        op["key"] = json!(KEY);
                        serde_json::from_str(&handle(files, &op.to_string(), false)).unwrap_or(Value::Null)
                    })
                    .collect()
            })
            .unwrap_or_default();
        return json!({ "ok": true, "results": results }).to_string();
    }
    let dir: Vec<&str> = request["path"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    let name = request["name"].as_str().unwrap_or_default();
    let full = |n: &str| dir.iter().copied().chain([n]).collect::<Vec<_>>().join("/");
    let mut files = files.lock().unwrap();
    match request["command"].as_str().unwrap_or_default() {
        "list_tree" => {
            let base = dir.join("/");
            let entries: Vec<Value> = files
                .iter()
                .filter(|(path, _)| base.is_empty() || path.starts_with(&format!("{base}/")))
                .map(|(path, text)| json!({ "path": path, "size": text.len(), "lastModified": 1_700_000_000_000i64 }))
                .collect();
            json!({ "ok": true, "entries": entries })
        }
        "read" => match files.get(&full(name)) {
            Some(text) => json!({ "ok": true, "content": text }),
            None => json!({ "ok": false, "error": format!("No existe {name}.") }),
        },
        "write" => {
            files.insert(full(name), request["content"].as_str().unwrap_or_default().to_string());
            json!({ "ok": true })
        }
        "remove" => match files.remove(&full(name)) {
            Some(_) => json!({ "ok": true }),
            None => json!({ "ok": false, "error": format!("No existe {name}.") }),
        },
        _ => json!({ "ok": false, "error": "Orden no válida." }),
    }
    .to_string()
}
