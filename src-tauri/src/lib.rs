//! Dos aplicaciones en un mismo proyecto: el escritorio del administrador
//! (PostgreSQL) y la app Android del vendedor (SQLite).

#[cfg(not(target_os = "android"))]
include!("desktop.rs");

#[cfg(target_os = "android")]
#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar la aplicación");
}
