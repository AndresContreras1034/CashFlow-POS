//! ADM-11 fase 2: «el inventario ya incluye hasta la venta N de M» de cada celular.
//!
//! Cada celular numera sus ventas 1, 2, 3… (`source_local_id`). Con ellas el PC sabe qué parte de esa
//! secuencia ya está aplicada:
//! - `applied_through` (N) = el tramo continuo 1..=N donde TODAS las ventas están importadas (el primer hueco o
//!   la primera rechazada lo corta; un hueco puede ser una jornada que aún no llegó);
//! - `known_max` (M) = la venta de número más alto que el PC conoce de ese celular (importada o rechazada).
//!
//! Es una propuesta aditiva: la interfaz del PC la muestra siempre; al celular solo viaja si la capacidad
//! `APPLIED_THROUGH_ENABLED` se enciende (hoy apagada). Solo lectura.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use sqlx::PgPool;

/// ¿El inventario que recibe el celular trae `applied_through`? Apagado hasta tener el APK integrado.
pub const APPLIED_THROUGH_ENABLED: bool = false;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DeviceProgress {
    pub device_id: String,
    /// Persona del último archivo recibido de ese celular.
    pub worker_id: Option<String>,
    /// N: el inventario incluye de la venta 1 a la N sin huecos.
    pub applied_through: i64,
    /// M: la venta más alta conocida de ese celular.
    pub known_max: i64,
    /// Ventas conocidas por encima de N que aún no están aplicadas (huecos y rechazadas incluidos).
    pub not_applied: i64,
}

/// N y M a partir de los números locales aplicados y de los rechazados.
pub fn progress_of(applied: &BTreeSet<i64>, rejected: &BTreeSet<i64>) -> (i64, i64) {
    let known_max = applied.iter().chain(rejected.iter()).copied().max().unwrap_or(0);
    let mut through = 0;
    while applied.contains(&(through + 1)) && !rejected.contains(&(through + 1)) {
        through += 1;
    }
    (through, known_max)
}

pub async fn applied_progress(pool: &PgPool) -> Result<Vec<DeviceProgress>, sqlx::Error> {
    let mut connection = pool.acquire().await?;
    applied_progress_in(&mut connection).await
}

/// Igual, dentro de una conexión/transacción ya abierta (el inventario la usa para ver el mismo instante).
pub async fn applied_progress_in(connection: &mut sqlx::PgConnection) -> Result<Vec<DeviceProgress>, sqlx::Error> {
    let applied: Vec<(String, Vec<i64>)> = sqlx::query_as(
        "SELECT device_id, array_agg(source_local_id) FROM imported_workday_sales
          WHERE source_local_id IS NOT NULL GROUP BY device_id",
    )
    .fetch_all(&mut *connection)
    .await?;
    let rejected: Vec<(String, Vec<i64>)> = sqlx::query_as(
        "SELECT i.device_id,
                array_agg(DISTINCT substring(r.sale->>'source_sale_id' FROM '-([0-9]+)$')::BIGINT)
           FROM workday_sales_imports i
           CROSS JOIN LATERAL jsonb_array_elements(COALESCE(i.result->'rejected', '[]'::JSONB)) AS r(sale)
          WHERE substring(r.sale->>'source_sale_id' FROM '-([0-9]+)$') IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM imported_workday_sales s
                             WHERE s.device_id = i.device_id AND s.source_sale_id = r.sale->>'source_sale_id')
          GROUP BY i.device_id",
    )
    .fetch_all(&mut *connection)
    .await?;
    let workers: Vec<(String, String)> = sqlx::query_as(
        "SELECT DISTINCT ON (device_id) device_id, worker_id FROM workday_sales_imports ORDER BY device_id, id DESC",
    )
    .fetch_all(&mut *connection)
    .await?;

    let mut by_device: BTreeMap<String, (BTreeSet<i64>, BTreeSet<i64>)> = BTreeMap::new();
    for (device, ids) in applied {
        by_device.entry(device).or_default().0.extend(ids);
    }
    for (device, ids) in rejected {
        by_device.entry(device).or_default().1.extend(ids);
    }
    let workers: BTreeMap<String, String> = workers.into_iter().collect();
    Ok(by_device
        .into_iter()
        .map(|(device_id, (applied, rejected))| {
            let (applied_through, known_max) = progress_of(&applied, &rejected);
            let applied_above = applied.iter().filter(|id| **id > applied_through).count() as i64;
            let not_applied = known_max - applied_through - applied_above;
            DeviceProgress { worker_id: workers.get(&device_id).cloned(), device_id, applied_through, known_max, not_applied }
        })
        .collect())
}

/// El mapa que viaja en el inventario (`applied_through`), o `None` mientras la capacidad esté apagada.
pub async fn snapshot_field_in(connection: &mut sqlx::PgConnection) -> Result<Option<BTreeMap<String, i64>>, sqlx::Error> {
    snapshot_field_with(connection, APPLIED_THROUGH_ENABLED).await
}

/// Igual con la capacidad explícita (las pruebas comprueban encendida y apagada).
pub async fn snapshot_field_with(
    connection: &mut sqlx::PgConnection,
    enabled: bool,
) -> Result<Option<BTreeMap<String, i64>>, sqlx::Error> {
    if !enabled {
        return Ok(None);
    }
    Ok(Some(applied_progress_in(connection).await?.into_iter().map(|p| (p.device_id, p.applied_through)).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(ids: &[i64]) -> BTreeSet<i64> {
        ids.iter().copied().collect()
    }

    #[test]
    fn el_tramo_continuo_se_corta_en_el_primer_hueco_o_rechazo() {
        assert_eq!(progress_of(&set(&[1, 2, 3, 4]), &set(&[])), (4, 4));
        // La jornada de las ventas 3-4 aún no llega: se importaron 1, 2, 5, 6.
        assert_eq!(progress_of(&set(&[1, 2, 5, 6]), &set(&[])), (2, 6));
        // Una rechazada corta el tramo aunque venga después de la 2.
        assert_eq!(progress_of(&set(&[1, 2, 4]), &set(&[3])), (2, 4));
        // Si falta la 1 no se afirma nada (el celular numera desde 1).
        assert_eq!(progress_of(&set(&[2, 3]), &set(&[])), (0, 3));
        assert_eq!(progress_of(&set(&[]), &set(&[])), (0, 0));
    }

    const _: () = assert!(!APPLIED_THROUGH_ENABLED, "la capacidad nace apagada");
}
