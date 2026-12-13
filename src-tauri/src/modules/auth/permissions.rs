//! Qué rol necesita cada comando Tauri.
//!
//! Se consulta ANTES de ejecutar el comando (ver `desktop.rs`, envoltorio del
//! `invoke_handler`). Un comando que no aparece aquí queda solo para
//! administradores: olvidar registrarlo nunca abre un hueco. La prueba
//! `every_registered_command_has_an_explicit_rule` exige que todos estén.

use super::models::Role;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// Sin sesión: arranque, licencia y la propia pantalla de entrada.
    Public,
    /// Sesión abierta con al menos este rol (o autorización puntual).
    Role(Role),
    /// Como `Role`, pero también sin sesión mientras no exista ningún
    /// usuario (instalación nueva que recupera un backup de otro equipo).
    SetupOrRole(Role),
}

impl Access {
    /// Rol mínimo, si el comando no es público.
    pub fn required_role(self) -> Option<Role> {
        match self {
            Access::Public => None,
            Access::Role(role) | Access::SetupOrRole(role) => Some(role),
        }
    }
}

const CASHIER: Access = Access::Role(Role::Cashier);
const SUPERVISOR: Access = Access::Role(Role::Supervisor);
const ADMIN: Access = Access::Role(Role::Admin);

pub fn access_for(command: &str) -> Access {
    explicit_rule(command).unwrap_or(ADMIN)
}

fn explicit_rule(command: &str) -> Option<Access> {
    let access = match command {
        // ---------------------------------------------------------
        // Público: arranque, licencia, entrada
        // ---------------------------------------------------------
        "show_main_window"
        | "get_health"
        | "get_settings"
        | "get_license_status"
        | "activate_license"
        | "set_developer_mode"
        | "auth_status"
        | "auth_setup"
        | "auth_login"
        // Estado de la conexión (sin datos sensibles)
        | "db_connection_status" => Access::Public,

        // ---------------------------------------------------------
        // Cajero: vender, caja propia, clientes, cobros y consultas
        // ---------------------------------------------------------
        "auth_logout" | "auth_authorize" | "auth_change_own_pin"
        // Ventas
        | "create_sale" | "get_sale" | "list_sales" | "assign_sale_customer"
        | "print_sale_ticket"
        // Caja
        | "open_cash_session" | "close_cash_session" | "get_current_cash_session"
        | "get_cash_session" | "get_cash_session_report" | "print_cash_report"
        | "list_cash_movements" | "list_cash_sessions"
        // Clientes
        | "create_customer" | "update_customer" | "get_customer" | "list_customers"
        | "get_customer_names"
        // Deudas: crear, cobrar y consultar
        | "create_debt" | "register_debt_payment" | "get_debt" | "list_debts"
        | "list_debt_history" | "list_due_debts" | "get_debt_summary" | "get_debt_options"
        | "get_debt_category_stats" | "get_upcoming_dues"
        // Inventario: consultas y etiquetas
        | "list_categories" | "get_category" | "list_products" | "get_product"
        | "list_variants" | "get_variant" | "search_variants" | "find_by_barcode"
        | "get_low_stock" | "get_stock_alerts" | "get_kardex" | "get_product_stock_stats"
        | "get_inventory_value" | "print_variant_labels"
        // Conteo físico: contar sí; iniciar, aplicar y cancelar no
        | "get_current_stocktake" | "list_stocktakes" | "list_stocktake_lines"
        | "find_stocktake_line_by_code" | "increment_stocktake_count"
        | "set_stocktake_count" | "get_stocktake_review"
        // Calendario comercial (avisos en pantalla)
        | "list_commercial_events" | "get_upcoming_commercial_events"
        | "get_commercial_context" | "get_current_sales_pace"
        // Aviso de backup en la barra superior
        | "get_backup_status" | "is_backup_running" => CASHIER,

        // ---------------------------------------------------------
        // Supervisor: dinero que sale, correcciones, inventario,
        // proveedores, reportes y auditoría
        // ---------------------------------------------------------
        "void_sale" | "register_cash_movement" | "set_customer_active"
        | "update_debt" | "void_debt" | "void_debt_payment"
        | "import_workday_sales"
        // Catálogo
        | "create_category" | "update_category" | "create_product" | "update_product"
        | "deactivate_product" | "create_variant" | "update_variant"
        | "generate_internal_barcode"
        // Movimientos de stock
        | "register_stock_entry" | "register_initial_stock" | "register_manual_entry"
        | "register_manual_out" | "adjust_stock"
        | "preview_import_inventory" | "execute_import_inventory"
        | "export_inventory" | "export_inventory_template"
        // Conteo físico
        | "start_stocktake" | "apply_stocktake" | "cancel_stocktake"
        // Proveedores y compras
        | "list_suppliers" | "get_supplier" | "create_supplier" | "update_supplier"
        | "set_supplier_active" | "list_supplier_categories" | "set_supplier_categories"
        | "list_supplier_variants" | "list_variant_suppliers" | "link_supplier_variant"
        | "link_supplier_variants" | "update_supplier_variant" | "unlink_supplier_variant"
        | "list_linkable_variant_ids" | "search_linkable_variants"
        | "get_restock_overview" | "get_supplier_restock"
        | "list_purchase_lists" | "get_purchase_list" | "create_purchase_list"
        | "update_purchase_list" | "set_purchase_list_status" | "receive_purchase_list"
        | "add_purchase_items" | "add_recommended_to_list" | "update_purchase_item"
        | "remove_purchase_item" | "list_purchasable_variant_ids"
        | "search_purchasable_variants" | "save_purchase_pdf"
        | "get_supplier_payables" | "get_payables_summary" | "get_payables_aging"
        | "get_top_creditors"
        // Reportes
        | "get_dashboard_kpis" | "get_sales_series" | "get_sales_by_payment_method"
        | "get_sales_heatmap" | "get_top_products" | "get_sales_by_category"
        | "get_top_customers" | "get_customer_sales_split" | "get_stale_products"
        | "get_inventory_valuation" | "get_inventory_turnover" | "save_report_csv"
        | "get_ai_advice" | "generate_ai_advice" | "set_ai_feedback"
        // Calendario comercial (edición)
        | "create_commercial_event" | "update_commercial_event" | "delete_commercial_event"
        // Auditoría (solo lectura)
        | "list_audit_events" | "get_audit_event" | "list_audit_events_by_correlation"
        // Backup manual (no restaura ni cambia ajustes)
        | "run_backup_now"
        // Diagnóstico para soporte (logs redactados, sin datos de negocio)
        | "export_diagnostics" => SUPERVISOR,

        // ---------------------------------------------------------
        // Administrador: configuración, usuarios, backups, diagnóstico
        // ---------------------------------------------------------
        "update_settings"
        | "list_users" | "create_user" | "update_user"
        | "get_ai_settings" | "update_ai_settings"
        | "get_backup_settings" | "update_backup_settings" | "check_backup_environment"
        | "list_backup_history" | "list_backup_deliveries"
        | "get_backup_secrets_status"
        | "set_backup_encryption_password" | "set_backup_smtp_password"
        | "list_backup_recipients" | "add_backup_recipient" | "update_backup_recipient"
        | "delete_backup_recipient" | "send_backup_test_email"
        | "get_developer_status" | "get_developer_events" | "clear_developer_events"
        // Cambiar la base. Sin base configurada no pasan por aquí: los deja
        // pasar el modo configuración (connection::state).
        | "db_test_connection" | "db_save_connection" | "db_create_database"
        | "db_setup_embedded"
        // Monitoreo: informe técnico al soporte (lo puede apagar la tienda).
        | "get_monitoring_status" | "set_monitoring_enabled" | "preview_monitoring_report"
        | "send_monitoring_report" => ADMIN,

        "inspect_backup_file" | "restore_backup" => Access::SetupOrRole(Role::Admin),

        _ => return None,
    };
    Some(access)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Nombres de comando dentro de `generate_handler![...]` en desktop.rs.
    fn registered_commands() -> Vec<String> {
        let source = include_str!("../../desktop.rs");
        let start = source
            .find("generate_handler![")
            .expect("desktop.rs registra comandos con generate_handler!");
        let body = &source[start + "generate_handler![".len()..];
        let end = body.find(']').expect("cierre de generate_handler!");
        body[..end]
            .lines()
            .map(|line| line.split("//").next().unwrap_or("").trim())
            .flat_map(|line| line.split(','))
            .map(|item| item.trim().rsplit("::").next().unwrap_or("").to_string())
            .filter(|name| !name.is_empty())
            .collect()
    }

    #[test]
    fn every_registered_command_has_an_explicit_rule() {
        let commands = registered_commands();
        assert!(
            commands.len() > 150,
            "solo se leyeron {} comandos",
            commands.len()
        );
        let missing: Vec<_> = commands
            .iter()
            .filter(|name| explicit_rule(name).is_none())
            .collect();
        assert!(
            missing.is_empty(),
            "comandos sin regla de permisos: {missing:?}"
        );
    }

    #[test]
    fn unknown_commands_require_admin() {
        assert_eq!(access_for("comando_que_no_existe"), ADMIN);
    }

    #[test]
    fn sensitive_commands_are_not_open_to_cashiers() {
        for command in [
            "void_sale",
            "register_cash_movement",
            "adjust_stock",
            "apply_stocktake",
            "void_debt_payment",
        ] {
            assert_eq!(access_for(command), SUPERVISOR, "{command}");
        }
        for command in ["update_settings", "create_user", "update_user"] {
            assert_eq!(access_for(command), ADMIN, "{command}");
        }
        assert_eq!(
            access_for("restore_backup"),
            Access::SetupOrRole(Role::Admin)
        );
    }

    #[test]
    fn login_flow_is_reachable_without_a_session() {
        for command in [
            "auth_status",
            "auth_setup",
            "auth_login",
            "get_license_status",
        ] {
            assert_eq!(access_for(command), Access::Public, "{command}");
        }
    }
}
