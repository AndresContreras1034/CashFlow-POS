//! Construcción del ticket en comandos ESC/POS, para papel térmico de 58mm
//! (impresora DIG-58IIA, 32 caracteres por línea aprox.).

use crate::types::money::format_money;
use crate::modules::billing::models::{TicketData, TicketLine};
use crate::modules::sales::models::SaleStatus;

const CHARS_PER_LINE: usize = 32;

const ESC: u8 = 0x1B;
const GS: u8 = 0x1D;

// Logos pre-procesados a blanco/negro puro y ya convertidos a comandos
// ESC/POS raster (GS v 0) — ver /mnt/skills o el script de conversión que
// se usó para generarlos si algún día hay que regenerarlos con otro logo.
const LOGO_HEADER: &[u8] = include_bytes!("../../../assets/logo_header.bin");

pub fn build_sale_ticket(data: &TicketData) -> Vec<u8> {
    build_sale_ticket_with_copy(data, false)
}

pub fn build_sale_ticket_with_copy(data: &TicketData, copy: bool) -> Vec<u8> {
    let mut b = Vec::new();
    let money = |value: i64| format_money(value, data.currency_decimals);

    b.extend_from_slice(&[ESC, b'@']); // reset

    // ---- Logo (arriba) ----
    if data.show_logo {
        print_logo(&mut b, LOGO_HEADER);
    }

    // ---- Encabezado: negocio + slogan ----
    align_center(&mut b);
    bold_on(&mut b);
    double_size_on(&mut b);
    push_line(&mut b, &ascii_safe(&data.business_name));
    double_size_off(&mut b);
    bold_off(&mut b);

    if let Some(slogan) = &data.ticket_header {
        push_line(&mut b, &ascii_safe(slogan));
    }

    if data.show_tax_id {
        if let Some(tax_id) = &data.tax_id {
            push_line(&mut b, &format!("NIT: {}", ascii_safe(tax_id)));
        }
    }
    if data.show_address {
        if let Some(address) = &data.address {
            for line in wrap(&ascii_safe(address), CHARS_PER_LINE) {
                push_line(&mut b, &line);
            }
        }
    }
    if data.show_phone {
        if let Some(phone) = &data.phone {
            push_line(&mut b, &format!("Tel: {}", ascii_safe(phone)));
        }
    }
    push_line(&mut b, "Servicio a domicilio");

    push_line(&mut b, &"=".repeat(CHARS_PER_LINE));
    bold_on(&mut b);
    push_line(&mut b, "COMPROBANTE DE VENTA");
    bold_off(&mut b);
    if copy {
        bold_on(&mut b);
        push_line(&mut b, "*** COPIA ***");
        bold_off(&mut b);
    }
    let status_label = match data.status {
        SaleStatus::Completed => None,
        SaleStatus::Cancelled => Some("*** ANULADA ***"),
        SaleStatus::Refunded => Some("*** DEVUELTA ***"),
    };
    if let Some(label) = status_label {
        bold_on(&mut b);
        push_line(&mut b, label);
        bold_off(&mut b);
    }
    push_line(&mut b, &"-".repeat(CHARS_PER_LINE));

    // ---- Datos de la venta ----
    align_left(&mut b);
    push_line(&mut b, &format!("No. de venta: {}", data.ticket_number));
    push_line(
        &mut b,
        &format!("Fecha: {}", data.created_at.format("%d/%m/%Y")),
    );
    push_line(
        &mut b,
        &format!("Hora: {}", data.created_at.format("%I:%M %p")),
    );
    if data.show_cashier {
        push_line(
            &mut b,
            &format!("Vendedor: {}", ascii_safe(&data.created_by)),
        );
    }
    if let Some(reason) = &data.courtesy_reason {
        align_center(&mut b);
        bold_on(&mut b);
        push_line(&mut b, "VENTA DE CORTESIA");
        bold_off(&mut b);
        align_left(&mut b);
        for line in wrap(&format!("Motivo: {}", ascii_safe(reason)), CHARS_PER_LINE) {
            push_line(&mut b, &line);
        }
    }

    // Con los datos de la venta; sin ellos queda la línea para llenar a mano.
    match &data.customer_name {
        Some(name) => {
            for line in wrap(&format!("Cliente: {}", ascii_safe(name)), CHARS_PER_LINE) {
                push_line(&mut b, &line);
            }
        }
        None => push_line(&mut b, "Cliente: _______________________"),
    }
    match &data.customer_document {
        Some(document) => push_line(&mut b, &format!("Documento: {}", ascii_safe(document))),
        None => push_line(&mut b, "Documento: _____________________"),
    }

    push_line(&mut b, &"-".repeat(CHARS_PER_LINE));

    // ---- Productos ----
    for line in &data.lines {
        push_line(
            &mut b,
            &format_item_line(line, data.currency_decimals, data.show_discounts),
        );
    }

    push_line(&mut b, &"-".repeat(CHARS_PER_LINE));

    // ---- Totales ----
    let subtotal = if data.show_discounts {
        data.subtotal
    } else {
        data.subtotal - data.discount
    };
    push_line(&mut b, &two_col("Subtotal:", &money(subtotal)));
    if data.show_discounts && data.discount > 0 {
        push_line(
            &mut b,
            &two_col("Descuento:", &format!("-{}", money(data.discount))),
        );
    }
    if data.show_tax_breakdown {
        let label = format!("{} incl.:", ascii_safe(&data.tax_name));
        push_line(&mut b, &two_col(&label, &money(data.tax)));
    }

    push_line(&mut b, &"-".repeat(CHARS_PER_LINE));
    bold_on(&mut b);
    push_line(&mut b, &two_col("TOTAL:", &money(data.total)));
    bold_off(&mut b);
    push_line(&mut b, &"-".repeat(CHARS_PER_LINE));

    // ---- Forma de pago ----
    if data.show_payment_method && (!data.payments.is_empty() || data.credit_total > 0) {
        align_center(&mut b);
        push_line(&mut b, "FORMA DE PAGO");
        align_left(&mut b);

        // Lo cobrado sin método declarado va en su propia línea: no es efectivo.
        let undeclared: i64 = data
            .payments
            .iter()
            .filter(|p| p.undeclared)
            .map(|p| p.amount)
            .sum();
        let cash: i64 = sum_by_method(data, crate::modules::sales::models::PaymentMethod::Cash)
            - undeclared;
        let transfer: i64 =
            sum_by_method(data, crate::modules::sales::models::PaymentMethod::Transfer);
        let card: i64 = sum_by_method(data, crate::modules::sales::models::PaymentMethod::Card);
        let total_received = cash + transfer + card + undeclared;
        let change = (total_received - data.total).max(0);

        if data.credit_total > 0 || undeclared > 0 {
            // Venta con cobro simplificado del celular: solo se listan los montos que existen.
            if cash > 0 {
                push_line(&mut b, &two_col("Efectivo:", &money(cash)));
            }
            if transfer > 0 {
                push_line(&mut b, &two_col("Transferencia:", &money(transfer)));
            }
            if card > 0 {
                push_line(&mut b, &two_col("Tarjeta:", &money(card)));
            }
            if undeclared > 0 {
                push_line(&mut b, &two_col("Pagado (sin metodo):", &money(undeclared)));
            }
        } else {
            push_line(&mut b, &two_col("Efectivo:", &money(cash)));
            push_line(&mut b, &two_col("Transferencia:", &money(transfer)));
            push_line(&mut b, &two_col("Tarjeta:", &money(card)));
        }
        push_line(&mut b, &"-".repeat(CHARS_PER_LINE));
        if data.credit_total > 0 {
            // «Pagado $X · Fiado $Y»: lo fiado no es un cobro ni genera cambio.
            push_line(&mut b, &two_col("Pagado:", &money(total_received)));
            push_line(&mut b, &two_col("Fiado:", &money(data.credit_total)));
        } else if let Some(cash_received) = data.cash_received {
            push_line(
                &mut b,
                &two_col("Efectivo recibido:", &money(cash_received)),
            );
            push_line(
                &mut b,
                &two_col(
                    "Cambio:",
                    &money(data.change_given.unwrap_or((cash_received - cash).max(0))),
                ),
            );
        } else {
            push_line(&mut b, &two_col("Total recibido:", &money(total_received)));
            push_line(&mut b, &two_col("Cambio:", &money(change)));
        }

        push_line(&mut b, &"-".repeat(CHARS_PER_LINE));
    }

    // ---- Pie ----
    align_center(&mut b);
    bold_on(&mut b);
    push_line(&mut b, "GRACIAS POR TU COMPRA");
    bold_off(&mut b);
    push_line(&mut b, &ascii_safe(&data.business_name));
    if let Some(slogan) = &data.ticket_header {
        push_line(&mut b, &ascii_safe(slogan));
    }
    if data.show_phone {
        if let Some(phone) = &data.phone {
            push_line(&mut b, &format!("Tel: {}", ascii_safe(phone)));
        }
    }
    push_line(&mut b, "Servicio a domicilio");
    if let Some(footer) = &data.ticket_footer {
        for line in wrap(&ascii_safe(footer), CHARS_PER_LINE) {
            push_line(&mut b, &line);
        }
    }

    push_line(&mut b, &"=".repeat(CHARS_PER_LINE));

    b.extend_from_slice(b"\n\n\n");
    b.extend_from_slice(&[GS, b'V', 0x00]); // corte total
    b
}

fn sum_by_method(data: &TicketData, method: crate::modules::sales::models::PaymentMethod) -> i64 {
    data.payments
        .iter()
        .filter(|p| p.method == method)
        .map(|p| p.amount)
        .sum()
}

fn format_item_line(item: &TicketLine, decimals: u8, show_discounts: bool) -> String {
    let name = ascii_safe(&item.product_name);
    let mut out = String::new();

    for (i, wrapped) in wrap(&name, CHARS_PER_LINE).into_iter().enumerate() {
        if i > 0 {
            out.push('\n');
        }
        out.push_str(&wrapped);
    }

    if !item.attributes.is_empty() {
        out.push('\n');
        out.push_str(&ascii_safe(&item.attributes));
    }

    out.push('\n');
    // Línea con fracción: «0,75 x $ 3.333» y el importe GUARDADO (nunca recalculado aquí).
    let fractional = item.quantity_milli % crate::types::quantity::QTY_SCALE != 0;
    let detail = if fractional {
        format!(
            "{} x {}",
            crate::types::quantity::format_qty(item.quantity_milli),
            format_money(item.unit_price, decimals)
        )
    } else {
        format!(
            "{} x {}",
            item.quantity,
            format_money(item.unit_price, decimals)
        )
    };
    let line_total = if show_discounts && fractional {
        item.subtotal + item.discount
    } else if show_discounts {
        item.unit_price * i64::from(item.quantity)
    } else {
        item.subtotal
    };
    out.push_str(&two_col(&detail, &format_money(line_total, decimals)));
    if show_discounts && item.discount > 0 {
        out.push('\n');
        out.push_str(&two_col(
            "  Desc. linea",
            &format_money(-item.discount, decimals),
        ));
    }

    out
}

fn two_col(left: &str, right: &str) -> String {
    let max_left = CHARS_PER_LINE.saturating_sub(right.len() + 1);
    let left_trunc: String = left.chars().take(max_left).collect();
    let padding = CHARS_PER_LINE
        .saturating_sub(left_trunc.len())
        .saturating_sub(right.len());
    format!("{}{}{}", left_trunc, " ".repeat(padding.max(1)), right)
}

fn wrap(text: &str, width: usize) -> Vec<String> {
    let mut lines = Vec::new();
    let mut current = String::new();

    for word in text.split_whitespace() {
        if current.is_empty() {
            current.push_str(word);
        } else if current.len() + 1 + word.len() <= width {
            current.push(' ');
            current.push_str(word);
        } else {
            lines.push(current.clone());
            current = word.to_string();
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

fn ascii_safe(s: &str) -> String {
    s.chars()
        .filter(|c| !matches!(c, '¡' | '¿'))
        .map(|c| match c {
            '°' | 'º' => 'o',
            'ª' => 'a',
            'Ü' => 'U',
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'Á' => 'A',
            'É' => 'E',
            'Í' => 'I',
            'Ó' => 'O',
            'Ú' => 'U',
            'ñ' => 'n',
            'Ñ' => 'N',
            other => other,
        })
        .collect()
}

fn push_line(buf: &mut Vec<u8>, text: &str) {
    buf.extend_from_slice(text.as_bytes());
    buf.push(b'\n');
}

fn print_logo(buf: &mut Vec<u8>, logo_raster: &[u8]) {
    align_center(buf);
    buf.extend_from_slice(logo_raster);
    buf.push(b'\n');
}

fn align_center(buf: &mut Vec<u8>) {
    buf.extend_from_slice(&[ESC, b'a', 0x01]);
}

fn align_left(buf: &mut Vec<u8>) {
    buf.extend_from_slice(&[ESC, b'a', 0x00]);
}

fn bold_on(buf: &mut Vec<u8>) {
    buf.extend_from_slice(&[ESC, b'E', 0x01]);
}

fn bold_off(buf: &mut Vec<u8>) {
    buf.extend_from_slice(&[ESC, b'E', 0x00]);
}

fn double_size_on(buf: &mut Vec<u8>) {
    buf.extend_from_slice(&[GS, b'!', 0x11]); // doble ancho + doble alto
}

fn double_size_off(buf: &mut Vec<u8>) {
    buf.extend_from_slice(&[GS, b'!', 0x00]);
}

#[cfg(test)]
mod tests {
    use super::{build_sale_ticket, build_sale_ticket_with_copy, format_item_line, format_money};
    use crate::modules::billing::models::{TicketData, TicketLine};
    use crate::modules::sales::models::SaleStatus;
    use chrono::{NaiveDate, TimeZone, Utc};

    #[test]
    fn formats_money_using_currency_precision() {
        assert_eq!(format_money(2_800_050, 0), "$ 28.001");
        assert_eq!(format_money(2_800_050, 2), "$ 28.000,50");
        assert_eq!(format_money(-50, 0), "-$ 1");
        assert_eq!(format_money(0, 0), "$ 0");
    }

    #[test]
    fn ticket_respects_hidden_output_settings() {
        let data = TicketData {
            business_name: "Tienda".into(),
            tax_id: Some("900123".into()),
            address: Some("Calle 1".into()),
            phone: Some("3010000000".into()),
            ticket_header: None,
            ticket_footer: None,
            tax_name: "IVA".into(),
            currency_decimals: 0,
            show_logo: false,
            show_tax_id: false,
            show_address: false,
            show_phone: false,
            show_cashier: false,
            show_tax_breakdown: false,
            show_discounts: false,
            show_payment_method: false,
            sale_id: 1,
            ticket_number: "V-1".into(),
            created_at: Utc.timestamp_opt(0, 0).single().unwrap().naive_utc(),
            created_by: "Operador".into(),
            status: SaleStatus::Completed,
            courtesy_reason: Some("Apoyo a cliente".into()),
            customer_name: None,
            customer_document: None,
            lines: Vec::new(),
            payments: Vec::new(),
            subtotal: 1000,
            discount: 100,
            tax: 190,
            total: 1090,
            cash_received: None,
            change_given: None,
            credit_total: 0,
        };

        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();
        for hidden in [
            "NIT:",
            "Calle 1",
            "Tel:",
            "Vendedor:",
            "Descuento:",
            "IVA incl.:",
            "FORMA DE PAGO",
        ] {
            assert!(!ticket.contains(hidden), "unexpected ticket text: {hidden}");
        }
        assert!(ticket.contains("VENTA DE CORTESIA"));
        assert!(ticket.contains("Motivo: Apoyo a cliente"));
    }

    #[test]
    fn courtesy_ticket_omits_payment_block_when_payment_method_is_enabled() {
        let data = TicketData {
            business_name: "Tienda".into(),
            tax_id: None,
            address: None,
            phone: None,
            ticket_header: None,
            ticket_footer: None,
            tax_name: "IVA".into(),
            currency_decimals: 0,
            show_logo: false,
            show_tax_id: false,
            show_address: false,
            show_phone: false,
            show_cashier: false,
            show_tax_breakdown: false,
            show_discounts: false,
            show_payment_method: true,
            sale_id: 2,
            ticket_number: "V-2".into(),
            created_at: Utc.timestamp_opt(0, 0).single().unwrap().naive_utc(),
            created_by: "Operador".into(),
            status: SaleStatus::Completed,
            courtesy_reason: Some("Apoyo a cliente".into()),
            customer_name: None,
            customer_document: None,
            lines: Vec::new(),
            payments: Vec::new(),
            subtotal: 1000,
            discount: 1000,
            tax: 0,
            total: 0,
            cash_received: None,
            change_given: None,
            credit_total: 0,
        };

        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();
        assert!(ticket.contains("VENTA DE CORTESIA"));
        assert!(ticket.contains("Motivo:"));
        assert!(!ticket.contains("Efectivo:"));
        assert!(!ticket.contains("Total recibido"));
    }

    fn cash_payment_ticket(cash_received: Option<i64>, change_given: Option<i64>) -> TicketData {
        use crate::modules::billing::models::TicketPayment;
        use crate::modules::sales::models::PaymentMethod;

        TicketData {
            business_name: "Tienda".into(),
            tax_id: None,
            address: None,
            phone: None,
            ticket_header: None,
            ticket_footer: None,
            tax_name: "IVA".into(),
            currency_decimals: 0,
            show_logo: false,
            show_tax_id: false,
            show_address: false,
            show_phone: false,
            show_cashier: false,
            show_tax_breakdown: false,
            show_discounts: false,
            show_payment_method: true,
            sale_id: 3,
            ticket_number: "V-3".into(),
            created_at: Utc.timestamp_opt(0, 0).single().unwrap().naive_utc(),
            created_by: "Operador".into(),
            status: SaleStatus::Completed,
            courtesy_reason: None,
            customer_name: None,
            customer_document: None,
            lines: Vec::new(),
            payments: vec![TicketPayment {
                method: PaymentMethod::Cash,
                amount: 10_000,
                undeclared: false,
            }],
            subtotal: 10_000,
            discount: 0,
            tax: 0,
            total: 10_000,
            cash_received,
            change_given,
            credit_total: 0,
        }
    }

    #[test]
    fn ticket_prints_recorded_cash_received_and_change() {
        let data = cash_payment_ticket(Some(15_000), Some(5_000));
        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();

        assert!(ticket.contains("Efectivo recibido:"));
        assert!(ticket.contains(&format_money(15_000, 0)));
        assert!(ticket.contains("Cambio:"));
        assert!(ticket.contains(&format_money(5_000, 0)));
        assert!(!ticket.contains("Total recibido:"));
    }

    #[test]
    fn ticket_keeps_legacy_total_received_when_cash_received_is_missing() {
        let data = cash_payment_ticket(None, None);
        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();

        assert!(ticket.contains("Total recibido:"));
        assert!(ticket.contains(&format_money(10_000, 0)));
    }

    #[test]
    fn ticket_item_prints_gross_and_line_discount_when_enabled() {
        let line = TicketLine {
            product_name: "Producto".into(),
            attributes: String::new(),
            sku: None,
            quantity: 2,
            quantity_milli: 2_000,
            unit_price: 10_000,
            discount: 2_000,
            subtotal: 18_000,
        };

        let rendered = format_item_line(&line, 0, true);

        assert!(rendered.contains("2 x $ 100"));
        assert!(rendered.contains("$ 200"));
        assert!(rendered.contains("Desc. linea"));
        assert!(rendered.contains("-$ 20"));
    }

    #[test]
    fn ticket_item_fraccionado_imprime_cantidad_decimal_y_el_importe_guardado() {
        // 0,75 × $3.333 = $2.500 (COP, sin decimales): el importe es el guardado.
        let line = TicketLine {
            product_name: "Panela".into(),
            attributes: String::new(),
            sku: None,
            quantity: 1,
            quantity_milli: 750,
            unit_price: 333_300,
            discount: 0,
            subtotal: 250_000,
        };
        let rendered = format_item_line(&line, 2, true);
        assert!(rendered.contains("0,75 x"), "{rendered}");
        assert!(rendered.contains(&format_money(250_000, 2)), "{rendered}");
        let net = format_item_line(&line, 2, false);
        assert!(net.contains("0,75 x") && net.contains(&format_money(250_000, 2)), "{net}");
    }

    #[test]
    fn ticket_item_prints_net_without_discount_line_when_discounts_are_hidden() {
        let line = TicketLine {
            product_name: "Producto".into(),
            attributes: String::new(),
            sku: None,
            quantity: 2,
            quantity_milli: 2_000,
            unit_price: 10_000,
            discount: 2_000,
            subtotal: 18_000,
        };

        let rendered = format_item_line(&line, 0, false);

        assert!(rendered.contains("2 x $ 100"));
        assert!(rendered.contains("$ 180"));
        assert!(!rendered.contains("Desc. linea"));
        assert!(!rendered.contains("-$ 20"));
    }

    fn totals_ticket(show_discounts: bool) -> TicketData {
        TicketData {
            business_name: "Tienda".into(),
            tax_id: None,
            address: None,
            phone: None,
            ticket_header: None,
            ticket_footer: None,
            tax_name: "IVA".into(),
            currency_decimals: 0,
            show_logo: false,
            show_tax_id: false,
            show_address: false,
            show_phone: false,
            show_cashier: false,
            show_tax_breakdown: false,
            show_discounts,
            show_payment_method: false,
            sale_id: 4,
            ticket_number: "V-4".into(),
            created_at: Utc.timestamp_opt(0, 0).single().unwrap().naive_utc(),
            created_by: "Operador".into(),
            status: SaleStatus::Completed,
            courtesy_reason: None,
            customer_name: None,
            customer_document: None,
            lines: Vec::new(),
            payments: Vec::new(),
            subtotal: 10_000,
            discount: 2_000,
            tax: 0,
            total: 8_000,
            cash_received: None,
            change_given: None,
            credit_total: 0,
        }
    }

    #[test]
    fn ticket_prints_local_wall_time_without_shifting_the_date() {
        let mut data = totals_ticket(false);
        data.created_at = NaiveDate::from_ymd_opt(2024, 12, 31)
            .unwrap()
            .and_hms_opt(20, 30, 0)
            .unwrap();

        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();
        assert!(ticket.contains("Fecha: 31/12/2024"));
        assert!(ticket.contains("Hora: 08:30 PM"));
    }

    #[test]
    fn ticket_totals_show_gross_subtotal_and_discount_when_enabled() {
        let ticket = String::from_utf8(build_sale_ticket(&totals_ticket(true))).unwrap();

        assert!(ticket.contains("Subtotal:"));
        assert!(ticket.contains("$ 100"));
        assert!(ticket.contains("Descuento:"));
        assert!(ticket.contains("-$ 20"));
        assert!(ticket.contains("TOTAL:"));
        assert!(ticket.contains("$ 80"));
    }

    #[test]
    fn ticket_totals_show_net_subtotal_without_discount_line_when_hidden() {
        let ticket = String::from_utf8(build_sale_ticket(&totals_ticket(false))).unwrap();

        assert!(ticket.contains("Subtotal:"));
        assert!(ticket.contains("$ 80"));
        assert!(!ticket.contains("Descuento:"));
        assert!(ticket.contains("TOTAL:"));
    }

    #[test]
    fn ticket_shows_paid_without_method_and_credit_apart_from_cash() {
        let mut data = cash_payment_ticket(None, None);
        data.total = 25_000;
        data.payments[0].undeclared = true;
        data.credit_total = 15_000;
        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();

        assert!(ticket.contains("Pagado (sin metodo):"));
        assert!(!ticket.contains("Efectivo:"), "lo sin método no se imprime como efectivo");
        assert!(ticket.contains("Pagado:"));
        assert!(ticket.contains("Fiado:"));
        assert!(ticket.contains(&format_money(15_000, 0)));
        assert!(!ticket.contains("Cambio:"));
    }

    #[test]
    fn fully_credited_ticket_prints_the_credit_without_payments() {
        let mut data = cash_payment_ticket(None, None);
        data.payments.clear();
        data.credit_total = 10_000;
        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();

        assert!(ticket.contains("FORMA DE PAGO"));
        assert!(ticket.contains("Fiado:"));
    }

    #[test]
    fn ticket_without_credit_or_undeclared_payment_is_unchanged() {
        let data = cash_payment_ticket(None, None);
        let ticket = String::from_utf8(build_sale_ticket(&data)).unwrap();

        assert!(ticket.contains("Efectivo:"));
        assert!(ticket.contains("Transferencia:"));
        assert!(!ticket.contains("Fiado:"));
        assert!(!ticket.contains("sin metodo"));
    }

    #[test]
    fn sale_reprint_is_marked_as_copy_and_original_is_not() {
        let mut data = totals_ticket(false);
        let original = String::from_utf8(build_sale_ticket(&data)).unwrap();
        let copy = String::from_utf8(build_sale_ticket_with_copy(&data, true)).unwrap();
        assert!(!original.contains("*** COPIA ***"));
        assert!(copy.contains("*** COPIA ***"));

        data.status = SaleStatus::Refunded;
        let refunded = String::from_utf8(build_sale_ticket(&data)).unwrap();
        assert!(refunded.contains("*** DEVUELTA ***"));
    }
}
