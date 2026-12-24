//! Capacidades que el PC declara al celular (`capabilities` de `agenda.json`).
//!
//! El celular solo emite lo que el PC dice entender (contrato en
//! `docs/CONTRATO-CAPACIDADES.md` del celular y en
//! `docs/CONTRATO-VENTAS-DEVOLUCIONES-EDICION.md`). Cada capacidad es una
//! constante: **solo se pone en `1` cuando el PC ya cumple lo que promete**.
//! Es el único lugar donde se activan.

use serde::Serialize;

/// `creditSales[]`: importa fiados y pagos mixtos sin invalidar el archivo
/// (frontend `workday.ts` y Rust `mod.rs` aceptan pagos + fiado = total) y es
/// idempotente por `(device_id, creditSales.id)`. Verificado con
/// `fiados_integration` y `workday_import_integration`.
pub const CAP_FIADOS: u8 = 1;
/// `saleEdits[]` + `saleEditDecisions[]` (paso P3): el PC importa las ediciones de ventas ya
/// enviadas (idempotente por `(device_id, id)`, Δ de stock/fiado/pagos exacto, período liquidado →
/// «en revisión», rechazo con motivo) y publica una decisión por edición en la agenda.
/// Verificado con `sale_edit_integration`.
pub const CAP_SALE_EDITS: u8 = 1;
/// Atribución de devoluciones a una venta (paso P2): el PC enlaza el informe con la venta
/// (`saleLocalId` → `imported_workday_sales`), aplica el tope por venta al validar, permite
/// vincular a mano y publica `returnValidations` con `saleLocalId`/`link`/`moneyReturned`.
/// Verificado con `return_attribution_integration`.
pub const CAP_RETURN_ATTRIBUTION: u8 = 1;
/// Informes `regret` de punta a punta (paso P2): se aceptan, se validan y el celular recibe
/// la decisión, también el rechazo en la importación (`origin:"import"`).
pub const CAP_REGRET: u8 = 1;

/// Venta fraccionada («Caja», paso F-13): **apagada**. Aún no viaja en `capabilities` (la
/// huella de la agenda no cambia); solo la lee el PC al importar: con 0 una línea fraccionaria
/// se rechaza (esa venta, no la jornada). Se enciende —y se publica— en F-13.
pub const CAP_FRACTIONAL_SALES: u8 = 0;

/// Vinculación automática del celular por el relé (`relay` en la agenda): **encendida** (decisión del
/// dueño: nada de claves a mano). Apagada no viajaría en `capabilities` ni se publicaría `relay`;
/// se apaga aquí, en un solo lugar.
pub const CAP_RELAY_AUTO_LINK: u8 = 1;

/// ¿Publica el PC la invitación del relé en la agenda de cada trabajador?
pub const fn relay_auto_link_enabled() -> bool {
    CAP_RELAY_AUTO_LINK == 1
}

/// Detalle de entrega (QOE-10): renglones del pedido, teléfono/dirección/mapa y entrega parcial.
/// **Apagada**: no viaja en `capabilities` y `agenda.json` queda byte a byte igual. Encendida = el PC
/// publica el detalle y sabe validar/guardar `partial` (el celular solo emite `partial` si la ve).
pub const CAP_DELIVERY_DETAIL: u8 = 0;

/// ¿Publica el PC el detalle de las entregas?
pub const fn delivery_detail_enabled() -> bool {
    CAP_DELIVERY_DETAIL == 1
}

/// Rol por día (ROL-01): una persona puede ser vendedor un día y entregador otro. **Apagada**: no viaja
/// en `capabilities` ni se escribe `dayRoles`; `role` de la raíz queda como siempre.
pub const CAP_ROLE_PER_DAY: u8 = 1;

/// ¿Publica el PC el rol de cada día (`dayRoles`)?
pub const fn role_per_day_enabled() -> bool {
    CAP_ROLE_PER_DAY == 1
}

fn is_off(value: &u8) -> bool {
    *value == 0
}

/// ¿Admite el PC ventas fraccionarias en lo que importa?
pub const fn fractional_sales_enabled() -> bool {
    CAP_FRACTIONAL_SALES == 1
}

/// Objeto `capabilities` tal como viaja: cada valor es `1` o `0`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub fiados: u8,
    pub sale_edits: u8,
    pub return_attribution: u8,
    pub regret: u8,
    /// Solo se publica encendida (ausente = apagada para el celular).
    #[serde(skip_serializing_if = "is_off")]
    pub relay_auto_link: u8,
    /// Solo se publica encendida (ausente = apagada para el celular).
    #[serde(skip_serializing_if = "is_off")]
    pub delivery_detail: u8,
    /// Solo se publica encendida (ausente = apagada para el celular).
    #[serde(skip_serializing_if = "is_off")]
    pub role_per_day: u8,
}

/// Las capacidades vigentes de este PC (función única).
pub const fn current() -> Capabilities {
    Capabilities {
        fiados: CAP_FIADOS,
        sale_edits: CAP_SALE_EDITS,
        return_attribution: CAP_RETURN_ATTRIBUTION,
        regret: CAP_REGRET,
        relay_auto_link: CAP_RELAY_AUTO_LINK,
        delivery_detail: CAP_DELIVERY_DETAIL,
        role_per_day: CAP_ROLE_PER_DAY,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishes_the_agreed_object() {
        let json = serde_json::to_string(&current()).unwrap();
        assert_eq!(
            json,
            r#"{"fiados":1,"saleEdits":1,"returnAttribution":1,"regret":1,"relayAutoLink":1,"rolePerDay":1}"#
        );
    }

    #[test]
    fn el_detalle_de_entrega_solo_viaja_encendido() {
        let on = Capabilities { delivery_detail: 1, role_per_day: 0, ..current() };
        assert_eq!(
            serde_json::to_string(&on).unwrap(),
            r#"{"fiados":1,"saleEdits":1,"returnAttribution":1,"regret":1,"relayAutoLink":1,"deliveryDetail":1}"#
        );
        // Apagado: idéntico al objeto de siempre (la huella de la agenda no cambia).
        assert_eq!(CAP_DELIVERY_DETAIL, 0, "no se enciende hasta que el celular lo entienda");
        assert!(!serde_json::to_string(&current()).unwrap().contains("deliveryDetail"));
    }

    #[test]
    fn el_rol_por_dia_solo_viaja_encendido() {
        let on = Capabilities { role_per_day: 1, ..current() };
        assert!(serde_json::to_string(&on).unwrap().ends_with(r#","rolePerDay":1}"#));
        // Encendida (el celular nuevo la entiende; uno viejo ignora el campo): viaja en la agenda.
        assert_eq!(CAP_ROLE_PER_DAY, 1);
        // Apagada no viaja: la agenda queda como antes de la capacidad.
        let off = Capabilities { role_per_day: 0, ..current() };
        assert!(!serde_json::to_string(&off).unwrap().contains("rolePerDay"));
    }

    #[test]
    fn la_capacidad_del_rele_solo_viaja_encendida() {
        let on = Capabilities { relay_auto_link: 1, ..current() };
        assert!(serde_json::to_string(&on).unwrap().contains(r#","relayAutoLink":1"#));
        // Apagada no viaja: la huella de la agenda queda como antes de la capacidad.
        let off = Capabilities { relay_auto_link: 0, ..current() };
        assert!(!serde_json::to_string(&off).unwrap().contains("relayAutoLink"));
    }
}
