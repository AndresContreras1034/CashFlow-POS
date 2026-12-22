/**
 * «Código de vinculación» que el PC entrega al trabajador (contrato 1.2):
 * `CFP1.` + base64url(JSON `{"u":"<url del relé>","c":"<código de invitación>","w":"<nombre del trabajador>"}`).
 * Se acepta pegado con saltos de línea, espacios, comillas o texto alrededor (lo que pasa al copiarlo de WhatsApp).
 */
import { b64uDecode, b64uEncode, fromUtf8, utf8 } from './relayCrypto';
import { normalizeEnrollmentCode, normalizeRelayUrl } from './relayClient';

export const LINK_PREFIX = 'CFP1.';

export interface LinkCode {
  /** Dirección del relé, sin barra final. */
  url: string;
  /** Código de invitación, ya normalizado (8 caracteres). */
  code: string;
  /** Nombre del trabajador tal como lo escribió el PC (solo para mostrar). */
  workerName: string;
}

/** Para pruebas y para quien genere códigos: el mismo formato que el PC. */
export const encodeLinkCode = (link: { url: string; code: string; workerName: string }): string =>
  LINK_PREFIX + b64uEncode(utf8(JSON.stringify({ u: link.url, c: link.code, ...(link.workerName ? { w: link.workerName } : {}) })));

const INVALID = 'Ese código de vinculación no es válido. Cópialo completo (empieza con CFP1.) o pide uno nuevo al administrador.';

/** Quita comillas tipográficas, invisibles y signos que se pegan junto al código. */
const clean = (raw: string): string =>
  raw.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ').replace(/["'`“”‘’«»<>]/g, ' ');

const decodePayload = (token: string): unknown => {
  const text = token.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return JSON.parse(fromUtf8(b64uDecode(text)));
};

/** Texto de la forma `CFP1.…` dentro de lo pegado; si el código se partió en varias líneas, se prueba cuántas piezas hacen falta. */
function extractPayload(raw: string): unknown {
  const text = clean(raw);
  const at = text.search(/CFP1\./i);
  if (at < 0) throw new Error(INVALID);
  const pieces = text.slice(at + LINK_PREFIX.length).split(/\s+/).filter(Boolean);
  let joined = '';
  for (const piece of pieces.slice(0, 40)) {
    if (!/^[A-Za-z0-9_\-+/=]+$/.test(piece)) break;
    joined += piece;
    try {
      const value = decodePayload(joined);
      if (value && typeof value === 'object') return value;
    } catch { /* todavía incompleto: se suma la siguiente pieza */ }
  }
  throw new Error(INVALID);
}

/** Lee y valida un código de vinculación. Lanza `Error` con un mensaje en español. */
export function parseLinkCode(raw: string): LinkCode {
  const payload = extractPayload(raw) as { u?: unknown; c?: unknown; w?: unknown };
  if (typeof payload.u !== 'string' || typeof payload.c !== 'string') throw new Error(INVALID);
  let url: string;
  try {
    url = normalizeRelayUrl(payload.u);
  } catch {
    throw new Error('El código apunta a una dirección que no es segura (debe empezar por https://). No se vinculó nada; pide un código nuevo al administrador.');
  }
  // Códigos de 8 letras (1.0/1.1); si el relé 1.2 usara otro largo, se envía tal cual y el relé decide.
  const code = normalizeEnrollmentCode(payload.c) ?? (/^[A-Za-z0-9_-]{6,64}$/.test(payload.c.trim()) ? payload.c.trim() : null);
  if (!code) throw new Error(INVALID);
  const workerName = typeof payload.w === 'string' ? payload.w.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  return { url, code, workerName };
}

/** ¿Lo pegado parece un código de vinculación (aunque esté dañado)? Sirve para decidir qué mensaje dar. */
export const looksLikeLinkCode = (raw: string): boolean => /CFP1\./i.test(raw);
