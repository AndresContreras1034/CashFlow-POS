/**
 * Detalle de entrega (QOE-10, capacidad `deliveryDetail`): cantidades en milésimas enteras, enlaces de llamada y mapa,
 * y validación de la entrega PARCIAL. Todo es puro y en enteros (sin decimales flotantes). Una entrega parcial solo se
 * REGISTRA: no mueve dinero, stock ni fiados (igual que cualquier resultado de entrega).
 */
import type { AgendaEntry, AgendaLine } from './agenda';
import { DELIVERY_NOTE_MAX, MAX_PARTIAL_ITEMS, type DeliveryPartialItem } from './deliveryResults';

/** Cantidad pedida de un renglón, en milésimas. */
export const orderedMilli = (line: Pick<AgendaLine, 'quantity' | 'quantityMilli'>): number => line.quantityMilli ?? line.quantity * 1000;

/** 3000 → «3»; 2500 → «2,5»; 500 → «0,5» (sin ceros de sobra). */
export function formatMilli(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const fraction = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${whole},${fraction}` : String(whole);
}

/**
 * Texto escrito por la persona → milésimas enteras. Acepta «2», «2,5», «2.5», «0,125». Hasta 3 decimales.
 * Cualquier otra cosa (vacío, negativo, letras, 4 decimales, notación científica) = `null`.
 */
export function parseMilli(textValue: string): number | null {
  const match = /^(\d{1,7})(?:[.,](\d{1,3}))?$/.exec(textValue.trim());
  if (!match) return null;
  return Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'));
}

/** `tel:` para «Llamar», o `null` si el teléfono no sirve (la fila queda sin botón). Pasa `isAllowedContactUrl`. */
export function telUrl(phone: string | undefined): string | null {
  if (!phone) return null;
  return /^\+?\d{7,15}$/.test(phone) ? `tel:${phone}` : null;
}

/**
 * «Abrir en Maps»: por coordenadas si vienen las dos; si no, por la dirección en texto; sin ninguna, `null`.
 * Las dos formas pasan `isAllowedContactUrl` (mismo mecanismo de enlaces permitidos que WhatsApp).
 */
export function mapsUrl(entry: Pick<AgendaEntry, 'latitude' | 'longitude' | 'address'>): string | null {
  const { latitude, longitude, address } = entry;
  if (latitude !== undefined && longitude !== undefined && Number.isFinite(latitude) && Number.isFinite(longitude)) {
    // `String(n)` nunca da notación científica en el rango de coordenadas reales con 5+ decimales; se fija a 6 decimales.
    return `https://www.google.com/maps/dir/?api=1&destination=${latitude.toFixed(6)},${longitude.toFixed(6)}&travelmode=driving`;
  }
  if (address) {
    // `encodeURIComponent` deja `!'()*` sin codificar; el permiso los admite todos.
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
  }
  return null;
}

/** ¿Se puede registrar una entrega parcial de este pedido? Necesita renglones íntegros y la capacidad encendida. */
export function partialBlockReason(entry: AgendaEntry, capabilityOn: boolean): string | null {
  if (!capabilityOn) return 'El PC aún no admite la entrega parcial: actualiza el PC.';
  if (!entry.items || entry.items.length === 0) return 'El detalle de este pedido aún no está en el celular.';
  if (entry.itemsTruncated) return 'El pedido tiene demasiados renglones: ve el pedido completo en el PC.';
  if (entry.itemsInvalid) return `${entry.itemsInvalid === 1 ? '1 renglón no legible' : `${entry.itemsInvalid} renglones no legibles`}: no se puede registrar parcial.`;
  return null;
}

/** Lo entregado por renglón (milésimas) que escribió la persona, por `lineId`. */
export type DeliveredMilliByLine = Readonly<Record<string, number>>;

/** Error en español o `null`. Reglas del contrato: 0..pedido por renglón y al menos un faltante. */
export function validatePartial(lines: readonly AgendaLine[], delivered: DeliveredMilliByLine): string | null {
  if (lines.length === 0 || lines.length > MAX_PARTIAL_ITEMS) return 'Entrega parcial sin renglones válidos.';
  let short = false;
  for (const line of lines) {
    const value = delivered[line.lineId];
    if (value === undefined || !Number.isSafeInteger(value) || value < 0) return `Escribe cuánto entregaste de «${line.name}».`;
    if (value > orderedMilli(line)) return `No puedes entregar más de lo pedido en «${line.name}» (pedido: ${formatMilli(orderedMilli(line))}).`;
    if (value < orderedMilli(line)) short = true;
  }
  return short ? null : 'No falta nada: usa «Entregado» (entrega completa).';
}

/** Renglones a exportar: `delivered` en unidades enteras y `deliveredMilli` solo si hay fracción. */
export function toPartialItems(lines: readonly AgendaLine[], delivered: DeliveredMilliByLine): DeliveryPartialItem[] {
  return lines.map(line => {
    const milli = delivered[line.lineId] ?? 0;
    return { lineId: line.lineId, delivered: Math.floor(milli / 1000), ...(milli % 1000 !== 0 ? { deliveredMilli: milli } : {}) };
  });
}

/** Lo entregado de un renglón guardado, otra vez en milésimas. */
export const deliveredMilliOf = (item: DeliveryPartialItem): number => item.deliveredMilli ?? item.delivered * 1000;

/** «Faltó: 1 Arroz 500 g; 2,5 Aceite 1 L» (nota que entiende hasta un PC viejo). Tope = largo de nota permitido. */
export function missingNote(lines: readonly AgendaLine[], delivered: DeliveredMilliByLine, max = DELIVERY_NOTE_MAX): string {
  const parts = lines
    .map(line => ({ line, missing: orderedMilli(line) - (delivered[line.lineId] ?? 0) }))
    .filter(item => item.missing > 0)
    .map(item => `${formatMilli(item.missing)} ${item.line.name}`);
  const full = `Faltó: ${parts.join('; ')}`;
  return full.length <= max ? full : `${full.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}
