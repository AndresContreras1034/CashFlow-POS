// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // La tarea programada de Windows abre este mismo programa sin ventana
    // solo para hacer el backup (ver modules::backup::task).
    if std::env::args().any(|arg| arg == pos_lib::modules::backup::task::SCHEDULED_BACKUP_FLAG) {
        std::process::exit(pos_lib::run_scheduled_backup());
    }
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == pos_lib::RECOVER_ACCESS_FLAG) {
        std::process::exit(pos_lib::run_recover_access(&args));
    }
    if args.iter().any(|arg| arg == pos_lib::DECRYPT_BACKUP_FLAG) {
        std::process::exit(pos_lib::run_decrypt_backup(&args));
    }
    pos_lib::run()
}
