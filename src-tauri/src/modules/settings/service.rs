use sqlx::PgPool;

use crate::errors::app_error::AppError;
use crate::modules::settings::{dto::UpdateSettingsDto, models::AppSettings, repository};

fn clean(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// El nombre vacío se conserva como "" para poder quitar la impresora
/// (`clean` lo volvería `None`, que significa "no cambiar").
fn normalize_printer_name(value: Option<String>) -> Result<Option<String>, AppError> {
    let value = value.map(|name| name.trim().to_string());
    if value
        .as_ref()
        .is_some_and(|name| name.chars().count() > 100)
    {
        return Err(AppError::validation(
            "El nombre de la impresora admite hasta 100 caracteres",
        ));
    }
    Ok(value)
}

pub async fn get_settings(pool: &PgPool) -> Result<AppSettings, AppError> {
    repository::get_settings(pool)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::internal("Ajustes no inicializados. Revisa la migración 004."))
}

pub async fn update_settings(
    pool: &PgPool,
    mut dto: UpdateSettingsDto,
) -> Result<AppSettings, AppError> {
    if let Some(ref name) = dto.business_name {
        if name.trim().is_empty() {
            return Err(AppError::validation(
                "El nombre del negocio no puede estar vacío",
            ));
        }
    }

    if let Some(bps) = dto.tax_rate_bps {
        if !(0..=10000).contains(&bps) {
            return Err(AppError::validation("El IVA debe estar entre 0% y 100%"));
        }
    }

    if let Some(ref currency) = dto.currency {
        let currency = currency.trim();
        if currency.chars().count() != 3
            || !currency
                .chars()
                .all(|character| character.is_ascii_alphabetic())
        {
            return Err(AppError::validation(
                "La moneda debe ser un código de 3 letras (ej: COP, USD)",
            ));
        }
    }

    if let Some(threshold) = dto.low_stock_default_threshold {
        if threshold < 0 {
            return Err(AppError::validation(
                "El umbral de stock bajo no puede ser negativo",
            ));
        }
    }

    if let Some(decimals) = dto.currency_decimals {
        if decimals != 0 && decimals != 2 {
            return Err(AppError::validation(
                "Los decimales de la moneda deben ser 0 o 2",
            ));
        }
    }

    if let Some(ref tax_name) = dto.tax_name {
        let tax_name = tax_name.trim();
        if tax_name.is_empty() || tax_name.chars().count() > 30 {
            return Err(AppError::validation(
                "El nombre del impuesto debe tener entre 1 y 30 caracteres",
            ));
        }
    }

    if let Some(ref timezone) = dto.timezone {
        let exists = repository::timezone_exists(pool, timezone.trim())
            .await
            .map_err(AppError::from)?;
        if !exists {
            return Err(AppError::validation(
                "Zona horaria no válida (ej: America/Bogota)",
            ));
        }
    }

    dto.business_name = dto.business_name.map(|name| name.trim().to_string());
    dto.currency = dto.currency.map(|currency| currency.trim().to_uppercase());
    dto.tax_name = dto.tax_name.map(|name| name.trim().to_string());
    dto.timezone = dto.timezone.map(|timezone| timezone.trim().to_string());
    dto.tax_id = clean(dto.tax_id);
    dto.address = clean(dto.address);
    dto.phone = clean(dto.phone);
    dto.email = clean(dto.email);
    dto.ticket_header = clean(dto.ticket_header);
    dto.ticket_footer = clean(dto.ticket_footer);
    dto.logo_url = clean(dto.logo_url);
    dto.printer_name = normalize_printer_name(dto.printer_name)?;

    repository::update_settings(pool, dto)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::internal("Ajustes no inicializados. Revisa la migración 004."))
}

#[cfg(test)]
mod tests {
    use super::normalize_printer_name;

    #[test]
    fn el_nombre_de_impresora_se_recorta_se_puede_quitar_y_se_limita() {
        let normalize = |name: &str| normalize_printer_name(Some(name.to_string()));

        assert_eq!(
            normalize("  POS-58 USB ").unwrap().as_deref(),
            Some("POS-58 USB")
        );
        assert_eq!(normalize("   ").unwrap().as_deref(), Some(""));
        assert_eq!(normalize_printer_name(None).unwrap(), None);
        assert!(normalize(&"ñ".repeat(100)).is_ok());
        assert!(normalize(&"ñ".repeat(101)).is_err());
    }
}
