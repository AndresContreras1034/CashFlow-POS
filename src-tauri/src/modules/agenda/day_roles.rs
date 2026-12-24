//! ROL-01/02: rol por día de la semana (vendedor, entregador o ambos).
//!
//! El rol del archivo (`role`) sigue siendo uno solo para el celular viejo; el detalle por día
//! viaja aparte (`dayRoles`) y solo con la capacidad `rolePerDay`. Nunca se ocultan entregas por rol.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::json;
use sqlx::{PgConnection, PgPool};

use crate::errors::app_error::AppError;
use crate::modules::audit::{
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repository,
};
use crate::modules::auth::session;

pub const ROLES: [&str; 3] = ["seller", "deliverer", "both"];

fn canonical(role: &str) -> Option<&'static str> {
    ROLES.iter().copied().find(|known| *known == role)
}

/// Rol base del archivo para el celular viejo (que solo entiende uno): `deliverer` únicamente si
/// **todos** los días efectivos son de entregador; si no, `seller` (así nunca pierde «Nueva venta»).
/// Pura: `linked` = tiene vínculo con un entregador (rol de siempre `deliverer`).
pub fn base_role(linked: bool, day_roles: &BTreeMap<u8, &'static str>) -> &'static str {
    let default = if linked { "deliverer" } else { "seller" };
    if day_roles.is_empty() {
        return default;
    }
    let all_deliverer = (1..=7u8).all(|day| day_roles.get(&day).copied().unwrap_or(default) == "deliverer");
    if all_deliverer {
        "deliverer"
    } else {
        "seller"
    }
}

/// Filas guardadas de un trabajador, por día 1..7.
pub async fn list(pool: &PgPool, worker_id: &str) -> Result<BTreeMap<u8, &'static str>, AppError> {
    let rows: Vec<(i16, String)> = sqlx::query_as("SELECT weekday, role FROM worker_day_roles WHERE worker_id = $1 ORDER BY weekday")
        .bind(worker_id)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(day, role)| Some((u8::try_from(day).ok()?, canonical(&role)?)))
        .collect())
}

/// Filas de todos los trabajadores (una consulta para toda la publicación).
pub async fn list_all(pool: &PgPool) -> Result<BTreeMap<String, BTreeMap<u8, &'static str>>, AppError> {
    let rows: Vec<(String, i16, String)> = sqlx::query_as("SELECT worker_id, weekday, role FROM worker_day_roles ORDER BY worker_id, weekday")
        .fetch_all(pool)
        .await?;
    let mut out: BTreeMap<String, BTreeMap<u8, &'static str>> = BTreeMap::new();
    for (worker, day, role) in rows {
        if let (Ok(day), Some(role)) = (u8::try_from(day), canonical(&role)) {
            out.entry(worker).or_default().insert(day, role);
        }
    }
    Ok(out)
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct DayRoleSaved {
    pub weekday: i16,
    pub role: Option<&'static str>,
    /// Aviso (no error): p. ej. «vendedor» un día con entregas programadas.
    pub warning: Option<String>,
}

/// Fija (o con `None`, quita) el rol de un día. `deliverer`/`both` exigen estar vinculado a un entregador.
pub async fn set_day_role(
    pool: &PgPool,
    worker_id: &str,
    weekday: i16,
    role: Option<&str>,
    upcoming_deliveries: impl FnOnce(i16) -> i64,
) -> Result<DayRoleSaved, AppError> {
    if !(1..=7).contains(&weekday) {
        return Err(AppError::validation("El día debe estar entre 1 (lunes) y 7 (domingo)"));
    }
    let role = match role {
        None => None,
        Some(text) => Some(canonical(text).ok_or_else(|| AppError::validation("El rol debe ser vendedor, entregador o ambos"))?),
    };
    let mut tx = pool.begin().await?;
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM field_workers WHERE id = $1 FOR UPDATE")
        .bind(worker_id)
        .fetch_optional(&mut *tx)
        .await?;
    let name = name.ok_or_else(|| AppError::not_found("El trabajador no existe"))?;
    let driver: Option<i32> = sqlx::query_scalar("SELECT driver_id FROM agenda_driver_links WHERE worker_id = $1")
        .bind(worker_id)
        .fetch_optional(&mut *tx)
        .await?;
    if matches!(role, Some("deliverer" | "both")) && driver.is_none() {
        return Err(AppError::validation("Vincúlalo primero a un entregador"));
    }
    let mut warning = None;
    match role {
        None => {
            sqlx::query("DELETE FROM worker_day_roles WHERE worker_id = $1 AND weekday = $2").bind(worker_id).bind(weekday).execute(&mut *tx).await?;
        }
        Some(role) => {
            sqlx::query(
                "INSERT INTO worker_day_roles (worker_id, weekday, role) VALUES ($1, $2, $3)
                 ON CONFLICT (worker_id, weekday) DO UPDATE SET role = EXCLUDED.role, updated_at = NOW()",
            )
            .bind(worker_id)
            .bind(weekday)
            .bind(role)
            .execute(&mut *tx)
            .await?;
            let pending = upcoming_deliveries(weekday);
            if role == "seller" && pending > 0 {
                warning = Some(format!("Ese día tiene {pending} entrega(s) programada(s): el celular las seguirá mostrando"));
            }
        }
    }
    audit(
        &mut tx,
        worker_id,
        format!("{name}: día {weekday} → {}", role.unwrap_or("como siempre")),
        json!({ "worker_id": worker_id, "weekday": weekday, "role": role }),
    )
    .await?;
    tx.commit().await?;
    Ok(DayRoleSaved { weekday, role, warning })
}

/// Al quitar o cambiar el vínculo, el trabajador ya no puede ser entregador esos días.
pub async fn clear_delivery_roles(conn: &mut PgConnection, worker_id: &str) -> Result<u64, AppError> {
    Ok(sqlx::query("DELETE FROM worker_day_roles WHERE worker_id = $1 AND role IN ('deliverer', 'both')")
        .bind(worker_id)
        .execute(conn)
        .await?
        .rows_affected())
}

async fn audit(conn: &mut PgConnection, worker_id: &str, summary: String, metadata: serde_json::Value) -> Result<(), AppError> {
    audit_repository::insert_event(
        conn,
        NewAuditEvent {
            correlation_id: None,
            category: AuditCategory::Business,
            module: AuditModule::Sales,
            action: "agenda.day_role".to_string(),
            outcome: AuditOutcome::Success,
            actor: session::current_actor(),
            entity_type: Some("worker_agenda".to_string()),
            entity_id: Some(worker_id.to_string()),
            summary,
            changes: None,
            metadata: Some(metadata),
            error_message: None,
        },
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roles(list: &[(u8, &'static str)]) -> BTreeMap<u8, &'static str> {
        list.iter().copied().collect()
    }

    #[test]
    fn el_rol_base_es_deliverer_solo_si_todos_los_dias_lo_son() {
        assert_eq!(base_role(false, &roles(&[])), "seller");
        assert_eq!(base_role(true, &roles(&[])), "deliverer", "sin filas manda el vínculo, como siempre");
        // 2 días entregador + 5 de vendedor.
        assert_eq!(base_role(false, &roles(&[(1, "deliverer"), (2, "deliverer")])), "seller");
        // Vinculado, pero vende los sábados: el celular viejo debe poder vender.
        assert_eq!(base_role(true, &roles(&[(6, "seller")])), "seller");
        assert_eq!(base_role(true, &roles(&[(6, "both")])), "seller", "«ambos» necesita «Nueva venta»");
        // Sin vínculo, los 7 días entregador (no se puede guardar, pero el cálculo es total).
        let all: Vec<(u8, &'static str)> = (1..=7).map(|d| (d, "deliverer")).collect();
        assert_eq!(base_role(false, &roles(&all)), "deliverer");
        // Vinculado y filas «como siempre» en el resto: todos los días son entregador.
        assert_eq!(base_role(true, &roles(&[(1, "deliverer")])), "deliverer");
    }
}
