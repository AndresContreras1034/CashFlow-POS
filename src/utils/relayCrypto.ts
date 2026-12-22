/**
 * Primitivas del relé (CONTRATO.md §2 y §9) en TypeScript puro, sin dependencias.
 *
 * Por qué no @noble/*: no estaban en el proyecto y añadirlas obliga a instalar paquetes; aquí solo hacen
 * falta X25519, ChaCha20-Poly1305 y HKDF, que son cortos. HKDF y SHA-256 salen de WebCrypto (disponible
 * en cualquier WebView de Android). X25519 y ChaCha20-Poly1305 se verifican en las pruebas contra
 * `node:crypto` (otra implementación) y contra el vector del contrato.
 * Los cálculos con BigInt no son de tiempo constante: aquí solo se usan con la clave efímera de cada
 * mensaje y la clave pública del PC, así que no hay un secreto de larga vida expuesto a medición.
 */

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
export const utf8 = (text: string): Uint8Array => ENCODER.encode(text);
export const fromUtf8 = (bytes: Uint8Array): string => DECODER.decode(bytes);

// ---------- base64url sin relleno ----------

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function b64uEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += ALPHABET[n & 63];
  }
  return out;
}

export function b64uDecode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('base64url no válido');
  const bytes: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const char of text) {
    acc = (acc << 6) | ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 255);
    }
  }
  return Uint8Array.from(bytes);
}

export const toHex = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
export function fromHex(text: string): Uint8Array {
  if (!/^([0-9a-fA-F]{2})*$/.test(text)) throw new Error('hex no válido');
  return Uint8Array.from(text.match(/../g) ?? [], pair => parseInt(pair, 16));
}

export const randomBytes = (length: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(length));

// ---------- SHA-256 y HKDF (WebCrypto) ----------

const buffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', buffer(bytes)));
}
export const sha256Hex = async (bytes: Uint8Array): Promise<string> => toHex(await sha256(bytes));

export async function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey('raw', buffer(ikm), 'HKDF', false, ['deriveBits']);
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: buffer(salt), info: buffer(info) }, key, length * 8,
  );
  return new Uint8Array(bits);
}

// ---------- X25519 (RFC 7748) ----------

const P = (1n << 255n) - 19n;
const A24 = 121665n;
const BASE_POINT = Uint8Array.from([9, ...new Array<number>(31).fill(0)]);

const leToBig = (bytes: Uint8Array): bigint => {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
};
const bigToLe = (n: bigint, length: number): Uint8Array => {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) { out[i] = Number(n & 255n); n >>= 8n; }
  return out;
};
const mod = (n: bigint): bigint => ((n % P) + P) % P;
function powMod(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

export function x25519(scalar: Uint8Array, u: Uint8Array): Uint8Array {
  if (scalar.length !== 32 || u.length !== 32) throw new Error('X25519 pide 32 bytes');
  const k = scalar.slice();
  k[0] &= 248; k[31] &= 127; k[31] |= 64;
  const kn = leToBig(k);
  const uMasked = u.slice();
  uMasked[31] &= 127;
  const x1 = mod(leToBig(uMasked));
  let x2 = 1n; let z2 = 0n; let x3 = x1; let z3 = 1n; let swap = 0n;
  for (let t = 254; t >= 0; t--) {
    const bit = (kn >> BigInt(t)) & 1n;
    swap ^= bit;
    if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
    swap = bit;
    const a = mod(x2 + z2); const aa = mod(a * a);
    const b = mod(x2 - z2); const bb = mod(b * b);
    const e = mod(aa - bb);
    const c = mod(x3 + z3); const d = mod(x3 - z3);
    const da = mod(d * a); const cb = mod(c * b);
    x3 = mod((da + cb) ** 2n);
    z3 = mod(x1 * mod((da - cb) ** 2n));
    x2 = mod(aa * bb);
    z2 = mod(e * mod(aa + A24 * e));
  }
  if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
  return bigToLe(mod(x2 * powMod(z2, P - 2n)), 32);
}

export const x25519PublicKey = (seed: Uint8Array): Uint8Array => x25519(seed, BASE_POINT);

// ---------- ChaCha20-Poly1305 (RFC 8439) ----------

const rotl = (v: number, n: number): number => ((v << n) | (v >>> (32 - n))) >>> 0;
const le32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function chachaBlock(key: Uint8Array, counter: number, nonce: Uint8Array): Uint8Array {
  const s = new Uint32Array(16);
  s.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
  for (let i = 0; i < 8; i++) s[4 + i] = le32(key, i * 4);
  s[12] = counter >>> 0;
  for (let i = 0; i < 3; i++) s[13 + i] = le32(nonce, i * 4);
  const x = Uint32Array.from(s);
  const quarter = (a: number, b: number, c: number, d: number) => {
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl(x[d] ^ x[a], 16);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl(x[b] ^ x[c], 12);
    x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl(x[d] ^ x[a], 8);
    x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl(x[b] ^ x[c], 7);
  };
  for (let round = 0; round < 10; round++) {
    quarter(0, 4, 8, 12); quarter(1, 5, 9, 13); quarter(2, 6, 10, 14); quarter(3, 7, 11, 15);
    quarter(0, 5, 10, 15); quarter(1, 6, 11, 12); quarter(2, 7, 8, 13); quarter(3, 4, 9, 14);
  }
  const out = new Uint8Array(64);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 16; i++) view.setUint32(i * 4, (x[i] + s[i]) >>> 0, true);
  return out;
}

function chachaXor(key: Uint8Array, nonce: Uint8Array, counter: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += 64) {
    const block = chachaBlock(key, counter + offset / 64, nonce);
    const end = Math.min(64, data.length - offset);
    for (let i = 0; i < end; i++) out[offset + i] = data[offset + i] ^ block[i];
  }
  return out;
}

const POLY_P = (1n << 130n) - 5n;
function poly1305(key: Uint8Array, message: Uint8Array): Uint8Array {
  const r = leToBig(key.slice(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  const s = leToBig(key.slice(16, 32));
  let acc = 0n;
  for (let offset = 0; offset < message.length; offset += 16) {
    const chunk = message.slice(offset, offset + 16);
    const n = leToBig(chunk) + (1n << BigInt(8 * chunk.length));
    acc = ((acc + n) * r) % POLY_P;
  }
  return bigToLe((acc + s) & ((1n << 128n) - 1n), 16);
}

function macData(aad: Uint8Array, cipher: Uint8Array): Uint8Array {
  const pad = (length: number) => (16 - (length % 16)) % 16;
  const out = new Uint8Array(aad.length + pad(aad.length) + cipher.length + pad(cipher.length) + 16);
  out.set(aad, 0);
  out.set(cipher, aad.length + pad(aad.length));
  const view = new DataView(out.buffer);
  const tail = out.length - 16;
  view.setBigUint64(tail, BigInt(aad.length), true);
  view.setBigUint64(tail + 8, BigInt(cipher.length), true);
  return out;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i] ^ b[i];
  return diff === 0;
};

/** Devuelve `texto cifrado ‖ etiqueta(16)`. */
export function chacha20Poly1305Seal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
  if (key.length !== 32 || nonce.length !== 12) throw new Error('ChaCha20-Poly1305: clave de 32 y nonce de 12 bytes');
  const oneTime = chachaBlock(key, 0, nonce).slice(0, 32);
  const cipher = chachaXor(key, nonce, 1, plaintext);
  const tag = poly1305(oneTime, macData(aad, cipher));
  const out = new Uint8Array(cipher.length + 16);
  out.set(cipher, 0);
  out.set(tag, cipher.length);
  return out;
}

export function chacha20Poly1305Open(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array {
  if (sealed.length < 16) throw new Error('Sobre dañado');
  const cipher = sealed.slice(0, sealed.length - 16);
  const oneTime = chachaBlock(key, 0, nonce).slice(0, 32);
  if (!sameBytes(poly1305(oneTime, macData(aad, cipher)), sealed.slice(sealed.length - 16))) {
    throw new Error('El sobre no se pudo verificar');
  }
  return chachaXor(key, nonce, 1, cipher);
}

// ---------- Sobre (CONTRATO.md §9) ----------

export const ENVELOPE_ALG = 'X25519-HKDF-SHA256-CHACHA20POLY1305';
const ENVELOPE_INFO = utf8('rele-envelope-v1');

export const envelopeAad = (kid: string, kind: string, exportId: string): Uint8Array =>
  utf8(`RELE-ENV1|${kid}|${kind}|${exportId}`);

async function envelopeKey(shared: Uint8Array, ephemeralPublic: Uint8Array, recipientPublic: Uint8Array): Promise<Uint8Array> {
  if (shared.every(byte => byte === 0)) throw new Error('Clave del PC no válida');
  const salt = new Uint8Array(64);
  salt.set(ephemeralPublic, 0);
  salt.set(recipientPublic, 32);
  return hkdfSha256(shared, salt, ENVELOPE_INFO, 32);
}

export interface EnvelopeParts {
  /** Clave X25519 pública del destinatario (32 bytes). */
  recipientPublic: Uint8Array;
  kid: string;
  kind: string;
  exportId: string;
  plaintext: Uint8Array;
  /** Solo para pruebas con vectores fijos; en producción siempre aleatorios. */
  ephemeralSeed?: Uint8Array;
  nonce?: Uint8Array;
}

/** Devuelve el texto JSON del sobre, listo para ir como `body` con `encrypted:true`. */
export async function sealEnvelope(parts: EnvelopeParts): Promise<string> {
  const seed = parts.ephemeralSeed ?? randomBytes(32);
  const nonce = parts.nonce ?? randomBytes(12);
  const ephemeralPublic = x25519PublicKey(seed);
  const key = await envelopeKey(x25519(seed, parts.recipientPublic), ephemeralPublic, parts.recipientPublic);
  const sealed = chacha20Poly1305Seal(key, nonce, envelopeAad(parts.kid, parts.kind, parts.exportId), parts.plaintext);
  return JSON.stringify({
    v: 1, alg: ENVELOPE_ALG, kid: parts.kid, epk: b64uEncode(ephemeralPublic), nonce: b64uEncode(nonce), ct: b64uEncode(sealed),
  });
}

/** Lo contrario (el PC lo hace en Rust; aquí sirve para pruebas y para mensajes `down` cifrados al celular). */
export async function openEnvelope(
  envelopeJson: string, recipientSeed: Uint8Array, expected: { kid: string; kind: string; exportId: string },
): Promise<Uint8Array> {
  const envelope = JSON.parse(envelopeJson) as { v?: number; alg?: string; kid?: string; epk?: string; nonce?: string; ct?: string };
  if (envelope.v !== 1 || envelope.alg !== ENVELOPE_ALG || envelope.kid !== expected.kid) throw new Error('Sobre no reconocido');
  const ephemeralPublic = b64uDecode(envelope.epk ?? '');
  const recipientPublic = x25519PublicKey(recipientSeed);
  const key = await envelopeKey(x25519(recipientSeed, ephemeralPublic), ephemeralPublic, recipientPublic);
  return chacha20Poly1305Open(
    key, b64uDecode(envelope.nonce ?? ''), envelopeAad(expected.kid, expected.kind, expected.exportId), b64uDecode(envelope.ct ?? ''),
  );
}
