use tauri::State;

use super::dto::PresentationInput;
use super::models::{Presentation, PresentationPreview, PresentationSummary, PriceChange};
use super::service;
use crate::db::DbPool;
use crate::modules::drive_sync::publish::publish_soon;

/// Un cambio de presentaciones cambia lo que se manda al celular.
fn published<T>(pool: &DbPool, result: Result<T, String>) -> Result<T, String> {
    if result.is_ok() {
        publish_soon(pool, "presentación");
    }
    result
}

#[tauri::command]
pub async fn list_presentations(
    pool: State<'_, DbPool>,
    variant_id: i32,
) -> Result<Vec<Presentation>, String> {
    service::list(&pool, variant_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_presentations_for_variants(
    pool: State<'_, DbPool>,
    variant_ids: Vec<i32>,
) -> Result<Vec<PresentationSummary>, String> {
    service::list_for_variants(&pool, variant_ids)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn preview_presentation(
    pool: State<'_, DbPool>,
    input: PresentationInput,
) -> Result<PresentationPreview, String> {
    service::preview(&pool, input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_presentation(
    pool: State<'_, DbPool>,
    input: PresentationInput,
) -> Result<Presentation, String> {
    published(
        &pool,
        service::save(&pool, input).await.map_err(|e| e.to_string()),
    )
}

#[tauri::command]
pub async fn set_presentation_active(
    pool: State<'_, DbPool>,
    id: i32,
    active: bool,
    performed_by: Option<String>,
) -> Result<Presentation, String> {
    published(
        &pool,
        service::set_active(&pool, id, active, performed_by)
            .await
            .map_err(|e| e.to_string()),
    )
}

#[tauri::command]
pub async fn recalculate_presentations(
    pool: State<'_, DbPool>,
    variant_id: i32,
    apply: bool,
    performed_by: Option<String>,
) -> Result<Vec<PriceChange>, String> {
    let result = service::recalculate(&pool, variant_id, apply, performed_by)
        .await
        .map_err(|e| e.to_string());
    if apply {
        published(&pool, result)
    } else {
        result
    }
}
