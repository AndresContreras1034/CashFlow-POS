// @ts-nocheck El proyecto no incluye los tipos de Node; este módulo solo corre en Node (pruebas y script).
/**
 * Firma de prueba para los datos de demostración.
 *
 * El celular firma con la orden `sign_workday` (Rust, `src-tauri/src/workday_signing.rs`).
 * Aquí se pasa por la misma ruta de la app (`signWorkdays`) y solo la orden
 * nativa se sustituye por Ed25519 de `node:crypto`. Las dos implementaciones
 * coinciden: la prueba de Rust y la de este módulo comprueban la misma clave
 * y la misma firma (semilla `[7; 32]`).
 */
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import type { WorkdayExport } from '../types/workforce';
import { signWorkdays, type SignedWorkdayFile } from '../utils/signedWorkday';

/** Prefijo PKCS#8 de una clave privada Ed25519 de 32 bytes. */
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** Semilla fija del celular de prueba: no es un secreto, solo sirve para la demo. */
export const DEMO_SEED = createHash('sha256').update('cashflow-pos-celular-de-prueba-camilo.demo').digest();

export interface DemoKey {
  privateKey: ReturnType<typeof createPrivateKey>;
  publicKeyHex: string;
  fingerprint: string;
}

export function deviceKey(seed: Buffer = DEMO_SEED): DemoKey {
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const publicKey = spki.subarray(spki.length - 32);
  return { privateKey, publicKeyHex: publicKey.toString('hex'), fingerprint: fingerprintOf(publicKey) };
}

/** Huella de `workday_key_fingerprint`: 16 hex mayúsculas del SHA-256, en grupos de 4. */
export function fingerprintOf(publicKey: Uint8Array): string {
  const digest = createHash('sha256').update(publicKey).digest('hex').toUpperCase().slice(0, 16);
  return digest.match(/.{4}/g)!.join('-');
}

/** Firma cada jornada con la ruta real de la app y la clave de prueba. */
export async function signDemoWorkdays(
  workdays: WorkdayExport[],
  key: DemoKey = deviceKey(),
): Promise<SignedWorkdayFile | { workdays: SignedWorkdayFile[] }> {
  const internals = {
    invoke: async (command: string, args: { workdayJson: string }): Promise<SignedWorkdayFile> => {
      if (command !== 'sign_workday') throw new Error(`Orden no simulada: ${command}`);
      return {
        format: 'cashflow-signed-workday',
        format_version: 1,
        algorithm: 'ed25519',
        public_key: key.publicKeyHex,
        signature: edSign(null, Buffer.from(args.workdayJson, 'utf8'), key.privateKey).toString('hex'),
        payload: args.workdayJson,
      };
    },
  };
  const scope = globalThis as unknown as { window?: unknown };
  const previous = scope.window;
  scope.window = { __TAURI_INTERNALS__: internals };
  try {
    return await signWorkdays(workdays);
  } finally {
    scope.window = previous;
  }
}

/** Misma comprobación que hace el PC: la firma cubre los bytes exactos del texto. */
export function verifySignedFile(file: SignedWorkdayFile): boolean {
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(file.public_key, 'hex')]);
  const publicKey = createPublicKey({ key: spki, format: 'der', type: 'spki' });
  return edVerify(null, Buffer.from(file.payload, 'utf8'), publicKey, Buffer.from(file.signature, 'hex'));
}

export const asList = (signed: SignedWorkdayFile | { workdays: SignedWorkdayFile[] }): SignedWorkdayFile[] =>
  'workdays' in signed ? signed.workdays : [signed];
