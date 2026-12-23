use chrono::NaiveDate;
use sqlx::PgPool;

use super::dto::{
    CreateReturnDto, DevolucionesDelPeriodo, ReturnFilterDto, ReturnItemDto, VoidReturnDto,
};
use super::models::{
    ReturnDetail, ReturnListResponse, ReturnPreview, ReturnReason, ReturnableSale,
};
use super::repository::{self, ReturnError};
use crate::errors::app_error::AppError;
use crate::types::quantity::format_qty;

fn map_error(error: ReturnError) -> AppError {
    match error {
        ReturnError::Db(db) => AppError::from(db),
        ReturnError::SaleNotFound => AppError::not_found("La venta no existe"),
        ReturnError::SaleNotReturnable(message) => AppError::validation(&message),
        ReturnError::EmptyItems => {
            AppError::validation("Elige al menos un producto para devolver")
        }
        ReturnError::InvalidQuantity => {
            AppError::validation("La cantidad de cada producto debe ser mayor a cero")
        }
        ReturnError::DuplicateItem(_) => {
            AppError::validation("Un producto de la venta aparece repetido en la devolución")
        }
        ReturnError::ItemNotInSale(_) => {
            AppError::validation("Uno de los productos no pertenece a esa venta")
        }
        ReturnError::ExceedsAvailable {
            available_milli,
            requested_milli,
            ..
        } => AppError::validation(&format!(
            "No se puede devolver más de lo vendido. Disponible para devolver: {}, solicitado: {}",
            format_qty(available_milli),
            format_qty(requested_milli)
        )),
        ReturnError::InconsistentSale => AppError::validation(
            "Los importes de la venta no son consistentes; no se puede calcular la devolución",
        ),
        ReturnError::ReturnNotFound => AppError::not_found("La devolución no existe"),
        ReturnError::AlreadyVoided => AppError::validation("La devolución ya está anulada"),
        ReturnError::CannotRevertStock {
            stock_milli,
            needed_milli,
            ..
        } => AppError::validation(&format!(
            "No se puede anular: ese producto ya salió del stock. Stock actual: {}, necesario para revertir: {}",
            format_qty(stock_milli),
            format_qty(needed_milli)
        )),
    }
}

fn check_items(items: &[ReturnItemDto]) -> Result<(), AppError> {
    if items.is_empty() {
        return Err(AppError::validation(
            "Elige al menos un producto para devolver",
        ));
    }
    if items.iter().any(|item| item.milli() <= 0) {
        return Err(AppError::validation(
            "La cantidad de cada producto debe ser mayor a cero",
        ));
    }
    Ok(())
}

pub async fn preview_return(
    pool: &PgPool,
    sale_id: i32,
    items: Vec<ReturnItemDto>,
) -> Result<ReturnPreview, AppError> {
    check_items(&items)?;
    repository::preview_return(pool, sale_id, &items)
        .await
        .map_err(map_error)
}

pub async fn create_return(pool: &PgPool, dto: CreateReturnDto) -> Result<ReturnDetail, AppError> {
    check_items(&dto.items)?;
    let note = dto.reason_note.as_deref().map(str::trim).unwrap_or("");
    if note.chars().count() > 300 {
        return Err(AppError::validation(
            "La nota del motivo no puede superar 300 caracteres",
        ));
    }
    if dto.reason_code == ReturnReason::Other && note.is_empty() {
        return Err(AppError::validation(
            "Cuando el motivo es «Otro», escribe una breve explicación",
        ));
    }
    if dto
        .deliverer_name
        .as_deref()
        .is_some_and(|name| name.trim().chars().count() > 100)
    {
        return Err(AppError::validation(
            "El nombre del entregador no puede superar 100 caracteres",
        ));
    }
    crate::modules::drive_sync::publish::after_stock_change(pool, "devolución", repository::create_return(pool, dto)
        .await
        .map_err(map_error))
}

pub async fn void_return(
    pool: &PgPool,
    id: i64,
    mut dto: VoidReturnDto,
) -> Result<ReturnDetail, AppError> {
    dto.reason = dto.reason.trim().to_string();
    if !(1..=200).contains(&dto.reason.chars().count()) {
        return Err(AppError::validation(
            "El motivo debe tener entre 1 y 200 caracteres",
        ));
    }
    crate::modules::drive_sync::publish::after_stock_change(pool, "anulación de devolución", repository::void_return(pool, id, dto)
        .await
        .map_err(map_error))
}

pub async fn get_return(pool: &PgPool, id: i64) -> Result<ReturnDetail, AppError> {
    repository::get_return(pool, id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("La devolución no existe"))
}

pub async fn get_returnable_sale(pool: &PgPool, sale_id: i32) -> Result<ReturnableSale, AppError> {
    repository::get_returnable_sale(pool, sale_id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("La venta no existe"))
}

pub async fn list_returns(
    pool: &PgPool,
    filter: ReturnFilterDto,
) -> Result<ReturnListResponse, AppError> {
    if let (Some(from), Some(to)) = (filter.date_from, filter.date_to) {
        if from > to {
            return Err(AppError::validation(
                "La fecha inicial no puede ser posterior a la final",
            ));
        }
    }
    if filter
        .status
        .as_deref()
        .is_some_and(|status| !matches!(status, "confirmed" | "voided"))
    {
        return Err(AppError::validation(
            "El estado debe ser confirmed o voided",
        ));
    }
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(20).clamp(1, 100);
    let (data, total, totals) = repository::list_returns(pool, &filter, page, page_size)
        .await
        .map_err(AppError::from)?;
    Ok(ReturnListResponse {
        data,
        total,
        page,
        page_size,
        total_pages: (total + page_size - 1) / page_size,
        totals,
    })
}

/// Total devuelto por una persona (entregador) en un rango de fechas de
/// devolución, ambos extremos incluidos. Solo cuenta devoluciones CONFIRMADAS
/// (las anuladas no restan). Importes en centésimas, IVA incluido.
///
/// Pensado para la nómina: la comisión de `persona` puede descontar
/// `total_value` del periodo. `persona` es el `deliverer_id` guardado en la
/// devolución; al integrar la migración 061 es el id del entregador.
pub async fn devoluciones_del_periodo(
    pool: &PgPool,
    persona: i32,
    desde: NaiveDate,
    hasta: NaiveDate,
) -> Result<DevolucionesDelPeriodo, AppError> {
    if desde > hasta {
        return Err(AppError::validation(
            "La fecha inicial no puede ser posterior a la final",
        ));
    }
    repository::devoluciones_del_periodo(pool, persona, desde, hasta)
        .await
        .map_err(AppError::from)
}
