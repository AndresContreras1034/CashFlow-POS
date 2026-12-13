pub mod config;
pub mod db;
pub mod errors;
pub mod logging;
pub mod middleware;
pub mod modules;
pub mod router;
pub mod types;

use db::connection::probe_health;
use db::init_db;
use modules::audit::router::*;
use modules::auth::router::*;
use modules::backup::router::*;
use modules::billing::router::*;
use modules::cash::router::*;
use modules::commercial_calendar::router::*;
use modules::connection::router::*;
use modules::connection::state::{
    allowed_without_database, ConfigSource, ConnectionState, NOT_READY_PREFIX,
};
use modules::customers::router::*;
use modules::debts::router::*;
use modules::developer::router::*;
use modules::inventory::router::*;
use modules::licensing::router::*;
use modules::monitoring::router::*;
use modules::reports::router::*;
use modules::sales::handlers::import_workday_sales;
use modules::sales::router::*;
use modules::settings::router::*;
use modules::stocktake::router::*;
use modules::suppliers::router::*;
use tauri::Manager;

/// Envuelve los comandos de la app: antes de ejecutar cualquiera consulta la
/// tabla de permisos (modules/auth/permissions.rs) con la sesión actual.
/// Los comandos de plugins (diálogos, opener) no pasan por aquí.
fn guarded<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let command = invoke.message.command().to_string();
        // Modo configuración: sin base solo corren el asistente y el diagnóstico.
        if !ConnectionState::global().is_ready() {
            if allowed_without_database(&command) {
                return handler(invoke);
            }
            invoke.resolver.reject(format!(
                "{NOT_READY_PREFIX} La base de datos todavía no está configurada."
            ));
            return true;
        }
        match modules::auth::session::AuthState::global().check(&command, std::time::Instant::now())
        {
            Ok(()) => handler(invoke),
            Err(reason) => {
                tracing::info!(comando = %command, "Comando rechazado: falta sesión o permiso");
                invoke.resolver.reject(reason);
                true
            }
        }
    }
}

#[tauri::command]
fn show_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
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

/// Arma DATABASE_URL. Prioridad: variable de entorno > asistente
/// (connection.json + credencial) > `.env` antiguo en la carpeta de
/// configuración > `src-tauri/.env` en desarrollo.
fn resolve_connection(app: &tauri::AppHandle) -> Result<ConfigSource, String> {
    if std::env::var_os("DATABASE_URL").is_some() {
        return Ok(ConfigSource::Environment);
    }

    let config_dir = app.path().app_config_dir().map_err(|error| {
        format!("No se pudo resolver la configuración de la aplicación: {error}")
    })?;

    if let Some(stored) = modules::connection::store::load(&config_dir)? {
        if stored.embedded {
            tauri::async_runtime::block_on(modules::connection::embedded::start())?;
        }
        let form = modules::connection::models::ConnectionForm {
            host: stored.host,
            port: stored.port,
            database: stored.database,
            username: stored.username,
            password: modules::connection::store::password()?,
            embedded: stored.embedded,
        };
        std::env::set_var(
            "DATABASE_URL",
            modules::connection::service::database_url(&form),
        );
        return Ok(ConfigSource::Wizard);
    }

    let legacy_file = config_dir.join(".env");
    if legacy_file.exists() {
        dotenvy::from_path(&legacy_file).map_err(|error| {
            format!("No se pudo leer la configuración de la aplicación: {error}")
        })?;
        return Ok(ConfigSource::LegacyFile);
    }

    #[cfg(debug_assertions)]
    {
        let development_file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(".env");
        if development_file.exists() {
            dotenvy::from_path(&development_file).map_err(|error| {
                format!("No se pudo leer la configuración de desarrollo: {error}")
            })?;
            return Ok(ConfigSource::Development);
        }
    }

    Ok(ConfigSource::None)
}

/// Conecta, migra y pone en marcha lo que depende de la base. La usan el
/// arranque y el asistente de conexión (sin reiniciar la app).
/// Devuelve los avisos de la recuperación de una restauración interrumpida.
pub async fn start_database(
    handle: &tauri::AppHandle,
    started: std::time::Instant,
) -> Result<Vec<String>, String> {
    let recovery_warnings = modules::backup::restore::recover_startup_state().await;

    let pool = init_db().await.map_err(|error| {
        tracing::error!(error = %error, "No se pudo inicializar la base de datos");
        match modules::backup::pg_tools::ConnParams::from_env() {
            Ok(conn) => modules::connection::service::humanize(&error, &conn.host, conn.port),
            Err(_) => error.to_string(),
        }
    })?;
    // Deja listo el "modo sin usuarios" antes de que cargue la interfaz: la
    // pantalla de licencia ofrece restaurar un backup antes de que nadie
    // consulte auth_status (equipo nuevo tras una falla).
    if let Err(error) =
        modules::auth::service::status(&pool, modules::auth::session::AuthState::global()).await
    {
        tracing::warn!(%error, "No se pudo comprobar si hay usuarios creados");
    }
    let health_pool = pool.clone();
    let scheduler_pool = pool.clone();
    let monitoring_pool = pool.clone();
    if !handle.manage(pool) {
        return Err("No se pudo registrar el pool de base de datos en la aplicación.".into());
    }
    modules::backup::scheduler::spawn(handle.clone(), scheduler_pool);
    modules::monitoring::sender::spawn(monitoring_pool);
    ConnectionState::global().mark_ready();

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
            log_filter: logging::effective_filter(std::env::var("RUST_LOG").ok().as_deref()),
            db,
            pool_size: health_pool.size(),
            pool_idle: health_pool.num_idle(),
            pool_max: health_pool.options().get_max_connections(),
            startup: started.elapsed(),
        });
    });

    Ok(recovery_warnings)
}

pub fn run() {
    let started = std::time::Instant::now();
    dotenvy::dotenv().ok();

    let developer_state = modules::developer::state::shared();
    logging::init(developer_state.clone());

    tauri::Builder::default()
        // =====================================================
        // Plugins
        // =====================================================
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // Antes de instalar, el actualizador llama a cleanup_before_exit,
        // que apaga la base incluida (ver embedded::init).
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
            let connection = ConnectionState::global();
            modules::connection::embedded::init(&handle);

            // Sin base, la app no se cierra: abre el asistente de conexión.
            match resolve_connection(&handle) {
                Ok(ConfigSource::None) => {
                    tracing::warn!("No hay una base de datos configurada: modo configuración");
                    connection.mark_unavailable(
                        "Todavía no hay una base de datos configurada en este equipo.".into(),
                    );
                }
                Ok(source) => {
                    connection.set_source(source);
                    match tauri::async_runtime::block_on(start_database(&handle, started)) {
                        Ok(warnings) if !warnings.is_empty() => {
                            let message = warnings.join("\n\n");
                            tracing::warn!(%message, "Se detectaron avisos durante la recuperación inicial");
                            show_startup_warning("Aviso de recuperación - CashFlow POS", &message);
                        }
                        Ok(_) => {}
                        Err(error) => {
                            tracing::warn!(%error, "Base no disponible: modo configuración");
                            connection.mark_unavailable(error);
                        }
                    }
                }
                Err(error) => {
                    tracing::error!("{error}");
                    connection.mark_unavailable(error);
                }
            }

            Ok(())
        })
        // =====================================================
        // Comandos Tauri
        // =====================================================
        .invoke_handler(guarded(tauri::generate_handler![
            show_main_window,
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
            open_cash_session,
            close_cash_session,
            get_current_cash_session,
            get_cash_session,
            get_cash_session_report,
            list_cash_sessions,
            register_cash_movement,
            list_cash_movements,
            print_cash_report,
            // =================================================
            // Sales
            // =================================================
            create_sale,
            get_sale,
            list_sales,
            void_sale,
            assign_sale_customer,
            import_workday_sales,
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
            search_linkable_variants,
            list_linkable_variant_ids,
            update_supplier_variant,
            unlink_supplier_variant,
            list_supplier_variants,
            list_variant_suppliers,
            get_restock_overview,
            get_supplier_restock,
            get_supplier_payables,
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
            add_purchase_items,
            add_recommended_to_list,
            update_purchase_item,
            remove_purchase_item,
            search_purchasable_variants,
            list_purchasable_variant_ids,
            // =================================================
            // Backup
            // =================================================
            get_backup_settings,
            get_backup_status,
            update_backup_settings,
            check_backup_environment,
            run_backup_now,
            list_backup_history,
            is_backup_running,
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
            // Usuarios y sesión
            // Conexión a la base y diagnóstico
            db_connection_status,
            db_test_connection,
            db_save_connection,
            db_create_database,
            db_setup_embedded,
            export_diagnostics,
            // Monitoreo
            get_monitoring_status,
            set_monitoring_enabled,
            preview_monitoring_report,
            send_monitoring_report,
            auth_status,
            auth_setup,
            auth_login,
            auth_logout,
            auth_authorize,
            auth_change_own_pin,
            list_users,
            create_user,
            update_user,
        ]))
        // =====================================================
        // Ejecutar aplicación
        // =====================================================
        .build(tauri::generate_context!())
        .expect("Error al iniciar la aplicación Tauri")
        .run(|_, event| {
            // La base incluida vive mientras la app esté abierta.
            if let tauri::RunEvent::Exit = event {
                modules::connection::embedded::stop();
            }
        });
}
