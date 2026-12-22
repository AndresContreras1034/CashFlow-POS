/**
 * Arranca el servidor REAL del relé (`rele-render`, almacén en memoria) como proceso propio en un puerto libre y
 * lo detiene al terminar, por su PID. Si la carpeta del relé no está junto a este repo, `RELAY_DIR` es null y las
 * pruebas que lo necesitan se omiten.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPrivateKey, createPublicKey, sign as nodeSign } from 'node:crypto';
import { b64uEncode, fromHex, utf8 } from '../utils/relayCrypto';
import type { RelaySigner } from '../utils/relayClient';

const here = dirname(fileURLToPath(import.meta.url));
const candidate = process.env.RELE_RENDER_DIR ?? resolve(here, '..', '..', '..', 'rele-render');
export const RELAY_DIR: string | null = existsSync(resolve(candidate, 'src', 'server.ts')) ? candidate : null;

export const BOOTSTRAP = 'codigo-de-arranque-de-prueba-0123456789';

const freePort = (): Promise<number> => new Promise((done, fail) => {
  const probe = createServer();
  probe.once('error', fail);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => done(port));
  });
});

export interface RunningRelay { url: string; port: number; pid: number; stop(): Promise<void> }

export async function startRelay(port?: number, env: Record<string, string> = {}): Promise<RunningRelay> {
  if (!RELAY_DIR) throw new Error('No está la carpeta rele-render');
  const chosen = port ?? await freePort();
  const child: ChildProcess = spawn(process.execPath, ['src/server.ts'], {
    cwd: RELAY_DIR, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, PORT: String(chosen), OFFICE_BOOTSTRAP_CODE: BOOTSTRAP, DATABASE_URL: '', ...env },
  });
  const url = `http://127.0.0.1:${chosen}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      if ((await fetch(`${url}/healthz`)).ok) break;
    } catch { /* todavía arrancando */ }
    if (child.exitCode !== null || Date.now() > deadline) throw new Error('El relé de pruebas no arrancó');
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  return {
    url, port: chosen, pid: child.pid as number,
    stop: () => new Promise(done => {
      if (child.exitCode !== null) { done(); return; }
      child.once('exit', () => done());
      child.kill();
    }),
  };
}

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** Firmante de pruebas con `node:crypto` (otra implementación de Ed25519 distinta de la del celular real). */
export function nodeSigner(seed: Uint8Array): RelaySigner & { sync(message: string): Uint8Array; publicRaw: Uint8Array } {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
  const publicRaw = new Uint8Array(createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(SPKI_ED25519.length));
  const sync = (message: string) => new Uint8Array(nodeSign(null, Buffer.from(utf8(message)), key));
  return { publicRaw, sync, publicKey: async () => publicRaw, sign: async message => sync(message) };
}

export const seedFromB64u = (text: string): Uint8Array => fromHex(Buffer.from(text, 'base64url').toString('hex'));
export { b64uEncode };
