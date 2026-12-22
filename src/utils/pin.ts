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

/** Fallos seguidos y bloqueo vigente. `wait` es la duración: si el reloj retrocede, nunca se espera más que eso. */
interface Attempts {
  fails: number;
  until: number;
  wait: number;
}

const ATTEMPTS_KEY = 'cashflow.mobile.pin.attempts';

/** 5 fallos: 30 s; 8: 5 min; 10 o más: 15 min. */
export function lockMsFor(fails: number): number {
  if (fails >= 10) return 15 * 60_000;
  if (fails >= 8) return 5 * 60_000;
  return fails >= 5 ? 30_000 : 0;
}

/** Milisegundos que faltan para poder volver a probar el PIN (0 si no hay bloqueo). */
export function pinLockRemaining(now = Date.now()): number {
  const attempts = readStored<Attempts>(ATTEMPTS_KEY);
  if (!attempts) return 0;
  return Math.max(0, Math.min(attempts.until - now, attempts.wait));
}

export async function verifyPin(pin: string): Promise<boolean> {
  const stored = readStored<StoredPin>(KEY);
  if (!stored || pinLockRemaining() > 0) return false;
  if ((await derive(pin, stored.salt)) === stored.hash) {
    writeStored(ATTEMPTS_KEY, null);
    return true;
  }
  const fails = (readStored<Attempts>(ATTEMPTS_KEY)?.fails ?? 0) + 1;
  const wait = lockMsFor(fails);
  writeStored(ATTEMPTS_KEY, { fails, until: wait ? Date.now() + wait : 0, wait });
  return false;
}

export const clearPin = (): boolean => {
  writeStored(ATTEMPTS_KEY, null);
  return writeStored(KEY, null);
};
