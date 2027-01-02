//! Dos aplicaciones en un mismo proyecto: el escritorio del administrador
//! (PostgreSQL) y la app Android del vendedor (SQLite).

#[cfg(not(target_os = "android"))]
include!("desktop.rs");

#[cfg(any(target_os = "android", test))]
mod workday_signing;
#[cfg(any(target_os = "android", test))]
mod share;
#[cfg(any(target_os = "android", test))]
mod sync_folder;

#[cfg(target_os = "android")]
#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(share::plugin())
        .plugin(sync_folder::plugin())
        .invoke_handler(tauri::generate_handler![
            share::share_file,
            share::share_pdf,
            sync_folder::sync_folder,
            workday_signing::sign_workday,
            workday_signing::relay_sign,
            workday_signing::workday_key_fingerprint
        ])
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar la aplicación");
}
