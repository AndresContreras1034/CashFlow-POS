/**
 * Compartir la factura de una venta por WhatsApp desde el celular.
 *
 * WhatsApp no deja adjuntar archivos desde un enlace wa.me (solo texto), así que
 * el flujo es: 1) guardar el PDF con el selector del sistema (queda en el
 * teléfono y se puede adjuntar), 2) abrir el chat del cliente con un mensaje.
 */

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
