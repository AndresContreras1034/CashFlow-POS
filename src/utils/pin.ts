/**
 * PIN de entrada del celular. Se guarda solo su derivación (PBKDF2), nunca el
 * PIN. Protege contra quien coja el celular; no cifra la base de datos.
 */
import { readStored, writeStored } from './mobileStorage';

const KEY = 'cashflow.mobile.pin';
const ITERATIONS = 150_000;

export const PIN_LENGTH = 4;

interface StoredPin {
  salt: string;
  hash: string;
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

async function derive(pin: string, salt: string): Promise<string> {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', encoder.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations: ITERATIONS },
    material,
    256,
  );
  return toHex(new Uint8Array(bits));
}

export const hasPin = (): boolean => readStored<StoredPin>(KEY) !== null;

export async function savePin(pin: string): Promise<void> {
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin)) throw new Error(`El PIN son ${PIN_LENGTH} números.`);
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  if (!writeStored(KEY, { salt, hash: await derive(pin, salt) })) {
    throw new Error('El celular no pudo guardar el PIN.');
  }
}

export async function verifyPin(pin: string): Promise<boolean> {
  const stored = readStored<StoredPin>(KEY);
  return !!stored && (await derive(pin, stored.salt)) === stored.hash;
}

export const clearPin = (): boolean => writeStored(KEY, null);
