//! ESC-03 (lado PC): «fiados abiertos por venta». El celular solo puede archivar una venta a fiado si sabe que
//! su fiado ya no debe nada; hasta hoy no recibía saldos. Aditivo y APAGADO: el inventario trae
//! `open_credit_sale_ids` (ids de venta del celular con fiado que aún tiene saldo) solo si `OPEN_CREDIT_ENABLED`.
//! Con la capacidad apagada el archivo es idéntico al de antes. Solo lectura.

use sqlx::PgConnection;

/// ¿El inventario trae `open_credit_sale_ids`? Apagado hasta que el celular (archivado, ESC-03) lo lea.
pub const OPEN_CREDIT_ENABLED: bool = false;

/// Ventas del celular (`source_sale_id`) cuyo fiado sigue con saldo > 0 y no está anulado.
pub async fn open_credit_sale_ids(connection: &mut PgConnection) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT f.source_sale_id
           FROM fiados f
           LEFT JOIN LATERAL (SELECT COALESCE(SUM(amount), 0) AS paid FROM fiado_payments
                               WHERE fiado_id = f.id AND status = 'active') p ON TRUE
          WHERE f.source_sale_id IS NOT NULL AND f.status = 'active' AND f.total - f.returned - p.paid > 0
          GROUP BY f.source_sale_id
          ORDER BY f.source_sale_id",
    )
    .fetch_all(connection)
    .await
}

/// El campo del inventario, o `None` con la capacidad apagada.
pub async fn snapshot_field_with(connection: &mut PgConnection, enabled: bool) -> Result<Option<Vec<String>>, sqlx::Error> {
    if !enabled {
        return Ok(None);
    }
    Ok(Some(open_credit_sale_ids(connection).await?))
}

const _: () = assert!(!OPEN_CREDIT_ENABLED, "la capacidad nace apagada");
