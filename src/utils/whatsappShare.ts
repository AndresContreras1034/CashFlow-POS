/**
 * Compartir la factura de una venta por WhatsApp desde el celular.
 *
 * WhatsApp no deja adjuntar archivos desde un enlace wa.me (solo texto), así que
 * el flujo es: 1) guardar el PDF con el selector del sistema (queda en el
 * teléfono y se puede adjuntar), 2) abrir el chat del cliente con un mensaje.
 */

import type { SaleDetail } from '../types';
import { formatMoney } from './format';
import { formatQty } from './quantity';

const DIGITS_MIN = 8;
const DIGITS_MAX = 15; // E.164

/**
 * Número listo para wa.me (solo dígitos, con código de país), o null si no sirve.
 * - Colombia: 10 dígitos que empiezan por 3 → se antepone 57; «57» + 10 dígitos se respeta.
 * - Internacional: solo si viene con «+» o «00» y tiene entre 8 y 15 dígitos.
 * - Fijos (7 dígitos, 60x…), vacío, null o demasiado largo: null.
 */
export function normalizeWhatsappPhone(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || text.length > 40) return null;
  if (/[^\d\s+\-().]/.test(text)) return null; // letras u otros símbolos: no es un número
  const explicitInternational = text.startsWith('+') || /^00\d/.test(text.replace(/[\s\-().]/g, ''));
  let digits = text.replace(/\D/g, '');
  if (/^00/.test(digits) && explicitInternational) digits = digits.slice(2);

  if (/^3\d{9}$/.test(digits)) return `57${digits}`;
  if (/^573\d{9}$/.test(digits)) return digits;
  if (explicitInternational && !digits.startsWith('57')
    && digits.length >= DIGITS_MIN && digits.length <= DIGITS_MAX && !digits.startsWith('0')) {
    return digits;
  }
  return null;
}

export const buildWhatsappUrl = (phone: string | null, text: string): string =>
  `https://wa.me/${phone ?? ''}?text=${encodeURIComponent(text)}`;

export function buildInvoiceMessage(
  customerName: string | null, saleId: number, total: string, business = 'Mundo de Sabores',
): string {
  const greeting = customerName?.trim() ? `Hola ${customerName.trim()},` : 'Hola,';
  return `${greeting} te comparto la factura #${saleId} por ${total} de ${business}. Gracias por tu compra.`;
}

export type WhatsappShareStatus =
  | 'cancelled'        // la persona canceló el selector: no se abrió nada
  | 'opened-to-number' // PDF guardado y chat del cliente abierto
  | 'opened-no-number' // PDF guardado; WhatsApp abierto sin destinatario (cliente sin teléfono válido)
  | 'saved-open-failed'; // PDF guardado, pero no se pudo abrir WhatsApp

export interface WhatsappShareResult {
  status: WhatsappShareStatus;
  phone: string | null;
  fileName: string;
  error?: string;
}

export interface WhatsappShareDeps {
  saveFile: (fileName: string, content: Blob) => Promise<boolean>;
  openUrl: (url: string) => Promise<void>;
}

export async function shareInvoiceViaWhatsapp(
  input: { fileName: string; pdf: Blob; rawPhone: string | null | undefined; message: string },
  deps: WhatsappShareDeps,
): Promise<WhatsappShareResult> {
  const phone = normalizeWhatsappPhone(input.rawPhone);
  const base = { phone, fileName: input.fileName };
  if (!await deps.saveFile(input.fileName, input.pdf)) return { ...base, status: 'cancelled' };
  try {
    await deps.openUrl(buildWhatsappUrl(phone, input.message));
  } catch (cause) {
    return { ...base, status: 'saved-open-failed', error: cause instanceof Error ? cause.message : String(cause) };
  }
  return { ...base, status: phone ? 'opened-to-number' : 'opened-no-number' };
}

/** Texto para mostrar a la persona según lo ocurrido. */
export function whatsappResultMessage(result: WhatsappShareResult): { ok: boolean; text: string } | null {
  switch (result.status) {
    case 'cancelled':
      return null;
    case 'opened-to-number':
      return { ok: true, text: `Factura guardada (${result.fileName}). En WhatsApp, toca el clip y adjunta el PDF guardado.` };
    case 'opened-no-number':
      return { ok: false, text: `El cliente no tiene un celular válido. La factura quedó guardada (${result.fileName}); en WhatsApp elige el contacto y adjunta el PDF.` };
    case 'saved-open-failed':
      return { ok: false, text: `La factura quedó guardada (${result.fileName}), pero no se pudo abrir WhatsApp${result.error ? `: ${result.error}` : ''}. Compártela desde tus archivos.` };
  }
}

export const INVALID_PHONE_MESSAGE =
  'El número no es válido. Escribe un celular colombiano de 10 dígitos que empiece por 3 (ej. 314 280 2480) o un número internacional con «+».';

/** Valida lo que escribió la persona. `phone` = dígitos para wa.me; `stored` = «+57…» para guardarlo en la tienda. */
export function parsePhoneInput(raw: string | null | undefined):
  { ok: true; phone: string; stored: string } | { ok: false; error: string } {
  const phone = normalizeWhatsappPhone(raw);
  if (!phone) return { ok: false, error: INVALID_PHONE_MESSAGE };
  return { ok: true, phone, stored: `+${phone}` };
}

/** Teléfono de una tienda nueva: también vale el fijo (60x + 7 cifras), que muchas tienen y no sirve para WhatsApp. */
export function parseStorePhone(raw: string | null | undefined): ReturnType<typeof parsePhoneInput> {
  const digits = (raw ?? '').replace(/[\s\-().]/g, '').replace(/^\+?57/, '');
  return /^60\d{8}$/.test(digits) ? { ok: true, phone: `57${digits}`, stored: `+57${digits}` } : parsePhoneInput(raw);
}

const dateTime = new Intl.DateTimeFormat('es-CO', {
  timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

/**
 * Texto de la factura para el chat. Los importes salen de lo que ya guardó la venta (cada línea se calculó con `lineAmount`
 * al vender): aquí no se recalcula nada, solo se formatea con las mismas funciones de la pantalla.
 */
export function buildInvoiceText(
  sale: SaleDetail, opts: { storeName?: string | null; business?: string | null; totalDebt?: number } = {},
): string {
  const lines: string[] = [];
  const title = opts.business?.trim();
  lines.push(`${title ? `${title} · ` : ''}Factura #${sale.id}`);
  lines.push(`Fecha: ${dateTime.format(new Date(sale.created_at)).replace(',', '')}`);
  if (opts.storeName?.trim()) lines.push(`Tienda: ${opts.storeName.trim()}`);
  lines.push('');
  for (const item of sale.items) {
    const info = sale.item_names.find(name => name.item_id === item.id);
    const name = info?.product_name ?? `Producto ${item.variant_id}`;
    const qty = formatQty(item.qty_milli ?? item.quantity * 1000);
    lines.push(`• ${name}: ${qty} × ${formatMoney(item.unit_price)} = ${formatMoney(item.subtotal)}`);
    if (item.discount > 0) lines.push(`   Descuento de la línea: -${formatMoney(item.discount)}`);
  }
  lines.push('');
  lines.push(`Subtotal: ${formatMoney(sale.subtotal)}`);
  if (sale.discount > 0) lines.push(`Descuento: -${formatMoney(sale.discount)}`);
  if (sale.tax > 0) lines.push(`Impuestos: ${formatMoney(sale.tax)}`);
  lines.push(`TOTAL: ${formatMoney(sale.total)}`);
  const credit = sale.credit?.amount ?? 0;
  const paid = sale.paid_amount ?? sale.payments.reduce((sum, payment) => sum + payment.amount, 0);
  if (credit > 0) {
    lines.push(`Pagado: ${formatMoney(paid)}`);
    lines.push(`Fiado: ${formatMoney(credit)}`);
    // `undefined` = no se pudo saber; `0` = ya está pagado.
    if (opts.totalDebt === undefined) lines.push(`Saldo pendiente: ${formatMoney(credit)}`);
  } else {
    lines.push(`Pagado: ${formatMoney(paid)}`);
  }
  if (opts.totalDebt) lines.push(`Deuda total de la tienda a hoy: ${formatMoney(opts.totalDebt)}`);
  lines.push('', 'Gracias por tu compra.');
  return lines.join('\n');
}
