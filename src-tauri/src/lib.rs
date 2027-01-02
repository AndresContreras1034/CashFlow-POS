pub mod config;
pub mod db;
pub mod errors;
pub mod logging;
pub mod middleware;
pub mod modules;
pub mod printing;
pub mod router;
pub mod session;
pub mod types;

use db::connection::probe_health;
use db::init_db;
use modules::audit::router::*;
use modules::auth::router::*;
use modules::backup::router::*;
use modules::drive_sync::handlers::*;
use modules::drive_sync::relay::handlers::*;
use modules::billing::router::*;
use modules::commercial_calendar::router::*;
use modules::customers::router::*;
use modules::debts::router::*;
use modules::agenda::handlers::*;
use modules::deliveries::handlers::*;
use modules::developer::router::*;
use modules::field_team::handlers::*;
use modules::inventory::router::*;
use modules::licensing::router::*;
use modules::payroll::handlers::*;
use modules::reports::router::*;
use modules::presentations::router::*;
use modules::returns::router::*;
use modules::sales::router::*;
use modules::sales::sale_edits::handlers::*;
use modules::fiados::handlers::*;
use modules::seller_reports::handlers::*;
use modules::settings::router::*;
use modules::stocktake::router::*;
use modules::suppliers::router::*;
use tauri::Manager;

#[tauri::command]
fn show_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}

#[cfg(windows)]
fn show_fatal_dialog(title: &str, message: &str) {
    use std::ptr::null_mut;
    use winapi::um::winuser::{MessageBoxW, MB_ICONERROR, MB_OK};
    let to_wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let text = to_wide(message);
    let cap = to_wide(title);
    unsafe {
        MessageBoxW(
            null_mut(),
            text.as_ptr(),
            cap.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

#[cfg(windows)]
fn show_startup_warning(title: &str, message: &str) {
    use std::ptr::null_mut;
    use winapi::um::winuser::{MessageBoxW, MB_ICONWARNING, MB_OK};
    let to_wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let text = to_wide(message);
    let cap = to_wide(title);
    unsafe {
        MessageBoxW(
            null_mut(),
            text.as_ptr(),
            cap.as_ptr(),
            MB_OK | MB_ICONWARNING,
        );
    }
}

#[cfg(not(windows))]
fn show_startup_warning(title: &str, message: &str) {
    eprintln!("{title}: {message}");
}

#[cfg(not(windows))]
fn show_fatal_dialog(title: &str, message: &str) {
    eprintln!("{title}: {message}");
}

fn load_runtime_environment(app: &tauri::AppHandle) -> Result<(), String> {
    let config_file = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("No se pudo resolver la configuración de la aplicación: {error}"))?
        .join(".env");
    load_runtime_environment_from(&config_file)
}

/// Igual que la app: `DATABASE_URL` del entorno, del `.env` de desarrollo
/// (solo en debug) o del `.env` en la carpeta de configuración.
fn load_runtime_environment_from(config_file: &std::path::Path) -> Result<(), String> {
    if std::env::var_os("DATABASE_URL").is_none() {
        #[cfg(debug_assertions)]
        {
            let development_file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(".env");
            if development_file.exists() {
                dotenvy::from_path(&development_file).map_err(|error| {
                    format!("No se pudo leer la configuración de desarrollo: {error}")
                })?;
            }
        }

        if config_file.exists() {
            dotenvy::from_path(config_file).map_err(|error| {
                format!("No se pudo leer la configuración de la aplicación: {error}")
            })?;
        }
    }

    if std::env::var_os("DATABASE_URL").is_some() {
        return Ok(());
    }

    Err(format!(
        "No se encontró DATABASE_URL. Configura {}",
        config_file.display()
    ))
}

struct StopDatabaseOnCleanup;

impl tauri::Resource for StopDatabaseOnCleanup {}

impl Drop for StopDatabaseOnCleanup {
    fn drop(&mut self) {
        db::embedded::stop();
    }
}

/// Fija el tipo del manejador generado para poder envolverlo con el control
/// de sesión.
fn typed_handler<F>(handler: F) -> F
where
    F: Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
{
    handler
}

/// Identificador de la app en `tauri.conf.json`; Tauri guarda la
/// configuración en `%APPDATA%\\<identificador>`.
const APP_IDENTIFIER: &str = "com.toonk.pos";

/// Modo sin ventana para la tarea programada de Windows
/// (`--scheduled-backup`). Hace el backup si toca y termina.
/// Devuelve el código de salida del proceso.
pub fn run_scheduled_backup() -> i32 {
    logging::init(modules::developer::state::shared());
    tracing::info!("Tarea programada de backup: inicio");

    let config_file = match dirs::config_dir() {
        Some(dir) => dir.join(APP_IDENTIFIER).join(".env"),
        None => {
            tracing::error!("No se pudo ubicar la carpeta de configuración (APPDATA)");
            return 2;
        }
    };
    if let Err(error) = load_runtime_environment_from(&config_file) {
        tracing::error!("{error}");
        return 2;
    }
    let _database = db::embedded::headless();
    let Some(documents) = dirs::document_dir() else {
        tracing::error!("No se pudo ubicar la carpeta Documentos");
        return 2;
    };
    let default_dir = documents.join("CashFlow-Backups");

    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(error) => {
            tracing::error!(error = %error, "No se pudo iniciar el runtime");
            return 2;
        }
    };
    runtime.block_on(async move {
        let url = std::env::var("DATABASE_URL").unwrap_or_default();
        let pool = match sqlx::postgres::PgPoolOptions::new()
            .max_connections(3)
            .acquire_timeout(std::time::Duration::from_secs(10))
            .connect(&url)
            .await
        {
            Ok(pool) => pool,
            Err(error) => {
                tracing::error!(error = %error, "Tarea programada de backup: sin conexión a PostgreSQL");
                return 1;
            }
        };
        let code = match modules::backup::scheduler::run_if_due(&pool, &default_dir).await {
            Ok(Some(kind)) => {
                tracing::info!(kind = kind.as_str(), "Tarea programada de backup: backup realizado");
                0
            }
            Ok(None) => {
                tracing::info!("Tarea programada de backup: no hacía falta");
                0
            }
            Err(error) => {
                tracing::error!(error = %error, "Tarea programada de backup: falló");
                1
            }
        };
        pool.close().await;
        code
    })
}

pub const RECOVER_ACCESS_FLAG: &str = "--recover-access";
pub const NEW_PASSWORD_ENV: &str = "CASHFLOW_NEW_PASSWORD";

/// Recuperar el acceso si se olvidó la contraseña (por ejemplo, del único
/// administrador). Se ejecuta en el equipo de la tienda, desde CMD:
///
/// ```text
/// set CASHFLOW_NEW_PASSWORD=<contraseña nueva>
/// "CashFlow POS.exe" --recover-access <usuario>
/// ```
///
/// Usa la conexión guardada del equipo; queda en la auditoría. Devuelve el
/// código de salida.
pub fn run_recover_access(args: &[String]) -> i32 {
    attach_parent_console();
    let username = args
        .iter()
        .position(|arg| arg == RECOVER_ACCESS_FLAG)
        .and_then(|index| args.get(index + 1));
    let Some(username) = username else {
        eprintln!("Uso: {RECOVER_ACCESS_FLAG} <usuario>");
        eprintln!("La contraseña nueva se lee de la variable de entorno {NEW_PASSWORD_ENV}.");
        return 2;
    };
    let Some(password) = std::env::var(NEW_PASSWORD_ENV)
        .ok()
        .filter(|p| !p.is_empty())
    else {
        eprintln!("Falta la variable de entorno {NEW_PASSWORD_ENV} con la contraseña nueva.");
        return 2;
    };
    let Some(config_file) = dirs::config_dir().map(|dir| dir.join(APP_IDENTIFIER).join(".env"))
    else {
        eprintln!("No se pudo ubicar la carpeta de configuración (APPDATA).");
        return 2;
    };
    if let Err(error) = load_runtime_environment_from(&config_file) {
        eprintln!("{error}");
        return 2;
    }
    let _database = db::embedded::headless();
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("No se pudo iniciar: {error}");
            return 2;
        }
    };
    runtime.block_on(async move {
        let url = std::env::var("DATABASE_URL").unwrap_or_default();
        let pool = match sqlx::postgres::PgPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(std::time::Duration::from_secs(10))
            .connect(&url)
            .await
        {
            Ok(pool) => pool,
            Err(error) => {
                eprintln!("No se pudo conectar a la base de datos: {error}");
                return 1;
            }
        };
        let code = match modules::auth::handlers::recover_access(&pool, username, password).await {
            Ok(username) => {
                eprintln!("Listo: «{username}» ya puede entrar con la contraseña nueva.");
                0
            }
            // En la consola sí se muestra el detalle: quien la usa es soporte.
            Err(errors::app_error::AppError::Database(error)) => {
                let missing_table = matches!(
                    &error,
                    sqlx::Error::Database(db) if db.code().as_deref() == Some("42P01")
                );
                if missing_table {
                    eprintln!(
                        "No se recuperó el acceso: la base no tiene la tabla de usuarios. \
                         Abre CashFlow POS una vez para que se actualice la base y vuelve a intentarlo."
                    );
                } else {
                    eprintln!("No se recuperó el acceso: error de base de datos: {error}");
                }
                1
            }
            Err(error) => {
                eprintln!("No se recuperó el acceso: {error}");
                1
            }
        };
        pool.close().await;
        code
    })
}

pub const DECRYPT_BACKUP_FLAG: &str = "--decrypt-backup";
pub const BACKUP_PASSWORD_ENV: &str = "CASHFLOW_BACKUP_PASSWORD";

/// En release el programa no tiene consola propia; si se lanzó desde CMD o
/// PowerShell, se engancha a la de ese proceso para poder mostrar mensajes.
fn attach_parent_console() {
    #[cfg(windows)]
    unsafe {
        winapi::um::wincon::AttachConsole(winapi::um::wincon::ATTACH_PARENT_PROCESS);
    }
}

/// Recuperación a mano de un backup cifrado cuando la app no arranca:
///
/// ```text
/// set CASHFLOW_BACKUP_PASSWORD=<contraseña de cifrado>
/// "CashFlow POS.exe" --decrypt-backup cashflow_....dump.enc salida.dump
/// ```
///
/// La contraseña va por variable de entorno y no como argumento, para que
/// no quede en el historial de la consola ni en la lista de procesos.
/// El resultado es un `.dump` que se restaura con `pg_restore`
/// (ver `docs/RESTAURACION.md`). Devuelve el código de salida.
pub fn run_decrypt_backup(args: &[String]) -> i32 {
    attach_parent_console();
    let position = args.iter().position(|arg| arg == DECRYPT_BACKUP_FLAG);
    let (Some(source), Some(target)) = (
        position.and_then(|index| args.get(index + 1)),
        position.and_then(|index| args.get(index + 2)),
    ) else {
        eprintln!("Uso: {DECRYPT_BACKUP_FLAG} <archivo.dump.enc> <salida.dump>");
        eprintln!("La contraseña se lee de la variable de entorno {BACKUP_PASSWORD_ENV}.");
        return 2;
    };
    let Some(password) = std::env::var(BACKUP_PASSWORD_ENV)
        .ok()
        .filter(|p| !p.is_empty())
    else {
        eprintln!(
            "Falta la variable de entorno {BACKUP_PASSWORD_ENV} con la contraseña de cifrado."
        );
        return 2;
    };
    let target_path = std::path::PathBuf::from(target);
    if target_path.exists() {
        eprintln!("{target} ya existe; elige otro nombre para no sobrescribirlo.");
        return 2;
    }
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("No se pudo iniciar: {error}");
            return 2;
        }
    };
    match runtime.block_on(modules::backup::crypto::decrypt_file(
        std::path::PathBuf::from(source),
        target_path,
        password,
    )) {
        Ok(()) => {
            eprintln!("Listo: {target} descifrado. Restáuralo con pg_restore.");
            0
        }
        Err(error) => {
            eprintln!("No se pudo descifrar: {error}");
            1
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started = std::time::Instant::now();
    dotenvy::dotenv().ok();

    let developer_state = modules::developer::state::shared();
    logging::init(developer_state.clone());

    tauri::Builder::default()
        // =====================================================
        // Plugins
        // =====================================================
        // Va primero: un segundo doble clic (el primer arranque tarda) solo trae la ventana abierta.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // Actualizaciones firmadas (canal rutas-pc-estable) y reinicio tras instalarlas.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .on_window_event(|_, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if modules::backup::service::is_running() {
                    api.prevent_close();
                }
            }
        })
        // =====================================================
        // Inicialización
        // =====================================================
        .manage(developer_state)
        .setup(move |app| {
            let handle = app.handle().clone();

            // Sin conexión utilizable la app no se cierra: abre el asistente
            // de conexión (db::setup) en lugar de pedir editar el .env.
            db::embedded::init(handle.path().resource_dir().ok());
            db::embedded::mark_in_use();
            // El actualizador y el reinicio liberan los recursos antes de seguir: se apaga la base.
            app.resources_table().add(StopDatabaseOnCleanup);
            let loaded = load_runtime_environment(&handle);
            // PC nuevo: la base que trae el instalador se crea sola.
            let mut creation_failure = None;
            let loaded = match (loaded, handle.path().app_config_dir()) {
                (Err(error), Ok(dir)) => {
                    match tauri::async_runtime::block_on(db::embedded::provision(dir.join(".env"))) {
                        Ok(true) => Ok(()),
                        Ok(false) => Err(error),
                        Err(failure) => {
                            tracing::error!("{failure}");
                            creation_failure = Some(failure.clone());
                            Err(failure)
                        }
                    }
                }
                (loaded, _) => loaded,
            };
            let mut recovery_warnings = Vec::new();
            let connection = match loaded {
                Err(error) => {
                    tracing::warn!("{error}");
                    Err(match creation_failure {
                        // El motivo real, no «falta configurar la conexión».
                        Some(message) => db::setup::ConnectionProblem { kind: "other", message },
                        None => db::setup::ConnectionProblem::not_configured(),
                    })
                }
                Ok(()) => {
                    if let Ok(dir) = handle.path().app_config_dir() {
                        if let Err(error) = db::embedded::keep_port_usable(&dir.join(".env")) {
                            tracing::error!("{error}");
                        }
                    }
                    if let Err(error) = db::embedded::start_if_configured() {
                        tracing::error!("{error}");
                    }
                    // Un corte a mitad de una restauración deja la base renombrada: se repara antes de probar.
                    recovery_warnings = tauri::async_runtime::block_on(
                        modules::backup::restore::recover_startup_state(),
                    );
                    tauri::async_runtime::block_on(db::setup::probe_configured())
                }
            };
            if let Err(problem) = connection {
                db::setup::enter_setup_mode(problem);
                return Ok(());
            }

            if !recovery_warnings.is_empty() {
                let message = recovery_warnings.join("\n\n");
                tracing::warn!(%message, "Se detectaron avisos durante la recuperación inicial");
                show_startup_warning("Aviso de recuperación - CashFlow POS", &message);
            }

            let pool = match tauri::async_runtime::block_on(init_db()) {
                Ok(pool) => pool,
                Err(error) => {
                    tracing::error!(
                        error = %error,
                        "No se pudo inicializar la base de datos"
                    );
                    show_fatal_dialog(
                        "Error de Base de Datos - CashFlow POS",
                        &format!(
                            "No se pudo conectar a la base de datos PostgreSQL.\n\n\
                             Verifica que el servicio de PostgreSQL esté iniciado y accesible en este equipo, y que las credenciales en .env sean correctas.\n\n\
                             Detalle: {error}"
                        ),
                    );
                    return Err(error.into());
                }
            };
            // Primera vez: usuario «admin», clave «admin» (pedido del dueño).
            if let Err(error) = tauri::async_runtime::block_on(modules::auth::handlers::ensure_default_admin(&pool)) {
                tracing::error!(error = %error, "No se pudo crear el usuario inicial");
            }
            let health_pool = pool.clone();
            let scheduler_pool = pool.clone();
            if !handle.manage(pool) {
                tracing::error!("No se pudo registrar el pool de base de datos");
                show_fatal_dialog(
                    "Error de Inicio - CashFlow POS",
                    "No se pudo registrar el pool de base de datos en la aplicación.",
                );
                return Err(std::io::Error::other(
                    "No se pudo registrar el pool de base de datos en la aplicación.",
                )
                .into());
            }

            {
                // Relé automático: alta sola del PC si el .env trae el código (sin código no hace nada).
                let relay_pool = scheduler_pool.clone();
                tauri::async_runtime::spawn(async move { modules::drive_sync::relay::auto::startup(&relay_pool).await });
            }
            modules::drive_sync::service::spawn(handle.clone(), scheduler_pool.clone());
            modules::drive_sync::publish::spawn(scheduler_pool.clone());
            modules::reports::summary::spawn_warm_up(scheduler_pool.clone());
            modules::backup::scheduler::spawn(handle.clone(), scheduler_pool);

            tauri::async_runtime::spawn(async move {
                tracing::info!(ok = true, "Base de datos lista");
                let db = probe_health(&health_pool)
                    .await
                    .map_err(|error| error.to_string());
                logging::print_startup_panel(&logging::StartupInfo {
                    app_version: env!("CARGO_PKG_VERSION"),
                    profile: if cfg!(debug_assertions) {
                        "debug"
                    } else {
                        "release"
                    },
                    log_filter: logging::effective_filter(
                        std::env::var("RUST_LOG").ok().as_deref(),
                    ),
                    db,
                    pool_size: health_pool.size(),
                    pool_idle: health_pool.num_idle(),
                    pool_max: health_pool.options().get_max_connections(),
                    startup: started.elapsed(),
                });
            });

            Ok(())
        })
        // =====================================================
        // Comandos Tauri
        // =====================================================
        // Todo comando pasa por el control de sesión antes de ejecutarse.
        // La política (qué es público) está en `modules::auth::gate`.
        .invoke_handler({
            let handler = typed_handler(tauri::generate_handler![
            // =================================================
            // Asistente de conexión (solo sin base configurada)
            // =================================================
            db::setup::db_setup_status,
            db::setup::db_setup_test,
            db::setup::db_setup_save,
            show_main_window,
            // =================================================
            // Autenticación
            // =================================================
            auth_status,
            auth_setup,
            auth_login,
            auth_logout,
            auth_change_password,
            auth_list_users,
            auth_create_user,
            auth_set_user_active,
            auth_reset_user_password,
            // =================================================
            // Categories
            // =================================================
            list_categories,
            get_category,
            create_category,
            update_category,
            // =================================================
            // Products
            // =================================================
            list_products,
            get_product,
            create_product,
            update_product,
            deactivate_product,
            // =================================================
            // Variants
            // =================================================
            list_variants,
            get_variant,
            find_by_barcode,
            generate_internal_barcode,
            search_variants,
            create_variant,
            update_variant,
            // =================================================
            // Inventory
            // =================================================
            register_stock_entry,
            register_initial_stock,
            register_manual_entry,
            register_manual_out,
            adjust_stock,
            get_kardex,
            get_low_stock,
            get_inventory_value,
            list_inactive_stock,
            get_product_stock_stats,
            // =================================================
            // Importación masiva de inventario
            // =================================================
            preview_import_inventory,
            execute_import_inventory,
            export_inventory,
            export_inventory_template,
            print_variant_labels,
            // =================================================
            // Licencias offline
            // =================================================
            get_license_status,
            activate_license,
            // =================================================
            // Stocktake
            // =================================================
            start_stocktake,
            get_current_stocktake,
            list_stocktakes,
            list_stocktake_lines,
            find_stocktake_line_by_code,
            set_stocktake_count,
            increment_stocktake_count,
            get_stocktake_review,
            apply_stocktake,
            cancel_stocktake,
            // =================================================
            // Settings
            // =================================================
            get_settings,
            update_settings,
            // =================================================
            // Calendario comercial
            // =================================================
            list_commercial_events,
            create_commercial_event,
            update_commercial_event,
            delete_commercial_event,
            get_upcoming_commercial_events,
            get_current_sales_pace,
            // =================================================
            // Cash
            // =================================================
            // =================================================
            // Sales
            // =================================================
            create_sale,
            import_workday_sales,
            list_pending_workday_sales,
            list_workday_cash,
            retry_workday_import,
            dismiss_workday_sale,
            inspect_workday_file,
            list_workday_devices,
            pair_workday_device,
            revoke_workday_device,
            get_workday_sync_policy,
            set_workday_sync_policy,
            export_inventory_snapshot,
            get_applied_progress,
            list_field_workers,
            save_field_worker,
            delete_field_worker,
            list_phone_links,
            list_route_stores,
            assign_route_store,
            assign_route_stores,
            set_field_absence,
            get_workday_board,
            get_worker_sales,
            list_delivery_drivers,
            save_delivery_driver,
            list_delivery_routes,
            save_delivery_route,
            set_delivery_route_driver,
            set_delivery_route_stops,
            delete_delivery_route,
            set_sale_delivery,
            schedule_deliveries_by_route,
            list_delivery_day_rules,
            save_delivery_day_rule,
            add_store_to_delivery_route,
            set_delivery_route_worker,
            list_sales_for_delivery,
            get_weekly_deliveries,
            get_delivery_load,
            list_overdue_deliveries,
            mark_delivery_done,
            get_agenda_overview,
            get_worker_agenda,
            save_agenda_day,
            copy_agenda_day,
            link_agenda_driver,
            set_worker_day_role,
            list_delivery_results,
            get_payroll_settings,
            save_payroll_settings,
            preview_payroll_proration,
            list_payroll_profiles,
            save_payroll_profile,
            save_payroll_cycle,
            save_payroll_advance_reserve,
            get_payroll_due_notice,
            modules::payments_calendar::get_payments_calendar,
            modules::reports::receivables::get_receivables_aging,
            modules::reports::dormant::get_dormant_capital,
            modules::reports::sellers::get_seller_performance,
            modules::reports::reorder::get_reorder_report,
            modules::reports::payment_mix::get_payment_mix,
            modules::reports::returns_report::get_returns_report,
            modules::reports::discounts::get_discounts_report,
            modules::reports::profitability::get_profitability,
            modules::reports::weekly::get_weekly_comparison,
            modules::field_team::silent::list_silent_workers,
            get_payroll_preview,
            close_payroll,
            list_payroll_settlements,
            mark_payroll_paid,
            get_sale,
            list_sales,
            void_sale,
            assign_sale_customer,
            // =================================================
            // Devoluciones
            // =================================================
            list_presentations,
            list_presentations_for_variants,
            preview_presentation,
            save_presentation,
            set_presentation_active,
            recalculate_presentations,
            create_sale_return,
            preview_sale_return,
            void_sale_return,
            get_sale_return,
            get_returnable_sale,
            list_sale_returns,
            get_devoluciones_del_periodo,
            list_seller_return_reports,
            count_pending_seller_return_reports,
            list_rejected_seller_return_reports,
            resolve_seller_return_report,
            validate_seller_return_report,
            link_seller_return_report,
            unlink_seller_return_report,
            search_sales_for_return_report,
            list_seller_return_reports_for_sale,
            return_money_for_seller_report,
            // =================================================
            // Fiados (lo que los clientes deben)
            // =================================================
            list_fiados,
            get_fiado_totals,
            get_fiado,
            create_fiado,
            register_fiado_payment,
            preview_customer_fiado_payment,
            register_customer_fiado_payment,
            void_fiado_payment,
            void_fiado,
            write_off_fiado,
            list_rejected_fiado_imports,
            seller_returns_summary,
            list_sale_edits,
            count_open_sale_edits,
            sale_edit_counts_by_export,
            decide_sale_edit,
            list_delivery_result_rejections,
            resolve_delivery_result_rejection,
            // =================================================
            // Billing / Printer
            // =================================================
            print_sale_ticket,
            // =================================================
            // Reports
            // =================================================
            get_dashboard_kpis,
            get_sales_series,
            get_sales_by_payment_method,
            get_sales_heatmap,
            get_top_products,
            get_sales_by_category,
            get_stale_products,
            get_inventory_valuation,
            get_inventory_turnover,
            get_stock_alerts,
            get_payables_summary,
            get_payables_aging,
            get_top_creditors,
            get_upcoming_dues,
            get_top_customers,
            get_customer_sales_split,
            get_commercial_context,
            get_ai_advice,
            generate_ai_advice,
            get_ai_settings,
            update_ai_settings,
            set_ai_feedback,
            save_report_csv,
            // =================================================
            // Audit
            // =================================================
            list_audit_events,
            get_audit_event,
            list_audit_events_by_correlation,
            // =================================================
            // Debts
            // =================================================
            get_debt_options,
            list_debts,
            get_debt,
            get_debt_summary,
            get_debt_category_stats,
            list_due_debts,
            list_debt_history,
            create_debt,
            update_debt,
            void_debt,
            register_debt_payment,
            void_debt_payment,
            // =================================================
            // Customers
            // =================================================
            list_customers,
            get_customer,
            get_customer_names,
            create_customer,
            update_customer,
            preview_customer_import,
            apply_customer_import,
            list_new_customers,
            find_duplicate_customers,
            merge_customers,
            set_customer_active,
            // =================================================
            // Suppliers
            // =================================================
            list_suppliers,
            get_supplier,
            create_supplier,
            update_supplier,
            set_supplier_active,
            set_supplier_categories,
            list_supplier_categories,
            link_supplier_variant,
            link_supplier_variants,
            preview_supplier_import,
            apply_supplier_import,
            search_linkable_variants,
            list_linkable_variant_ids,
            update_supplier_variant,
            unlink_supplier_variant,
            list_supplier_variants,
            list_variant_suppliers,
            get_restock_overview,
            get_shortages,
            register_shortage_order,
            get_supplier_restock,
            get_supplier_payables,
            list_supplier_purchases,
            get_supplier_purchase,
            search_purchase_variants,
            create_supplier_purchase,
            list_supplier_purchase_catalog,
            void_supplier_purchase,
            // =================================================
            // Purchase lists
            // =================================================
            list_purchase_lists,
            get_purchase_list,
            save_purchase_pdf,
            create_purchase_list,
            update_purchase_list,
            set_purchase_list_status,
            receive_purchase_list,
            receive_purchase_partial,
            get_purchase_receiving,
            add_purchase_items,
            add_recommended_to_list,
            update_purchase_item,
            remove_purchase_item,
            search_purchasable_variants,
            list_purchasable_variant_ids,
            // =================================================
            // Backup
            // =================================================
            drive_sync_status,
            drive_sync_scan_now,
            drive_sync_fetch_new,
            drive_sync_ack,
            drive_sync_publish_now,
            drive_sync_cleanup_now,
            drive_sync_set_publish_schedule,
            drive_sync_set_remote,
            drive_sync_test_remote,
            drive_sync_clear_remote,
            relay_status,
            relay_save_url,
            relay_test,
            relay_enroll,
            relay_set_mode,
            relay_issue_code,
            relay_phones,
            relay_revoke_phone,
            relay_rotate_keys,
            relay_dismiss_epoch_alert,
            relay_create_invitation,
            relay_list_invitations,
            relay_revoke_invitation,
            relay_dismiss_joined,
            relay_clear,
            get_backup_settings,
            get_backup_status,
            update_backup_settings,
            get_backup_mirror_status,
            set_backup_mirror_dir,
            check_backup_environment,
            run_backup_now,
            list_backup_history,
            is_backup_running,
            get_backup_task_status,
            register_backup_task,
            remove_backup_task,
            get_backup_secrets_status,
            set_backup_encryption_password,
            set_backup_smtp_password,
            list_backup_recipients,
            add_backup_recipient,
            update_backup_recipient,
            delete_backup_recipient,
            send_backup_test_email,
            list_backup_deliveries,
            inspect_backup_file,
            restore_backup,
            // Developer Mode
            set_developer_mode,
            get_developer_status,
            get_developer_events,
            clear_developer_events,
            get_health,
            ]);
            move |invoke: tauri::ipc::Invoke<tauri::Wry>| {
                let command = invoke.message.command().to_string();
                if let Err(message) =
                    modules::auth::gate::authorize_connection(&command, db::setup::in_setup_mode())
                {
                    invoke.resolver.reject(message);
                    return true;
                }
                let authorized = modules::auth::gate::authorize(
                    &command,
                    modules::auth::session::current().is_some(),
                    modules::auth::session::is_setup_done(),
                );
                if let Err(message) = authorized {
                    tracing::warn!(command = %command, "Comando rechazado: sesión no iniciada");
                    invoke.resolver.reject(message);
                    return true;
                }
                handler(invoke)
            }
        })
        // =====================================================
        // Ejecutar aplicación
        // =====================================================
        .build(tauri::generate_context!())
        .expect("Error al iniciar la aplicación Tauri")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                db::embedded::stop();
            }
        });
}
