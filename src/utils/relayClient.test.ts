import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { b64uEncode, sha256Hex, utf8 } from './relayCrypto';
import {
  canonicalString, canonicalTarget, normalizeEnrollmentCode, normalizeRelayUrl, RelayClient, RelayError, deviceIdOf,
} from './relayClient';
import { nodeSigner, RELAY_DIR, seedFromB64u } from '../test/relayServer';

const vectors = RELAY_DIR ? JSON.parse(readFileSync(resolve(RELAY_DIR, 'docs', 'vectors.json'), 'utf8')) : null;

describe.skipIf(!vectors)('firma de peticiones: vectores del contrato', () => {
  for (const index of [0, 1, 2]) {
    it(`vector ${index + 1}: cadena canónica y firma idénticas byte a byte`, async () => {
      const vector = vectors.requests[index];
      const keys = vectors.keys[index === 2 ? 'office' : 'phone'];
      const signer = nodeSigner(seedFromB64u(keys.ed25519_seed_b64url));
      expect(await deviceIdOf(signer.publicRaw)).toBe(keys.device_id);
      expect(b64uEncode(signer.publicRaw)).toBe(keys.public_key_b64url);
      const [path, query = ''] = (vector.url as string).split('?');
      const target = canonicalTarget(path, query);
      expect(target).toBe(vector.canonical_target);
      const bodySha256 = await sha256Hex(utf8(vector.body));
      expect(bodySha256).toBe(vector.body_sha256);
      const canonical = canonicalString({ method: vector.method, target, bodySha256, ts: vector.ts, nonce: vector.nonce, device: vector.device });
      expect(canonical).toBe(vector.canonical_string);
      expect(b64uEncode(await signer.sign(canonical))).toBe(vector.signature);
    });
  }

  it('el cliente firma con esos mismos pasos (cabeceras de una petición real)', async () => {
    const signer = nodeSigner(seedFromB64u(vectors.keys.phone.ed25519_seed_b64url));
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const client = new RelayClient({
      baseUrl: 'https://rele.example.com', signer, now: () => 1766400000_000,
      fetch: (async (url: string, init: { headers: Record<string, string> }) => {
        seen = { url, headers: init.headers };
        return new Response('{"items":[],"next_since":12,"has_more":false}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    await client.inbox(12, 50);
    expect(seen!.url).toBe('https://rele.example.com/v1/inbox?limit=50&since=12');
    expect(seen!.headers['X-Device']).toBe(vectors.keys.phone.device_id);
    expect(seen!.headers['X-Ts']).toBe('1766400000');
    expect(seen!.headers['X-Nonce']).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(seen!.headers['X-Sig']).toMatch(/^[A-Za-z0-9_-]{86}$/);
  });
});

describe('dirección del relé', () => {
  it('acepta https y localhost de pruebas; quita la barra final', () => {
    expect(normalizeRelayUrl(' https://rele-abc.onrender.com/ ')).toBe('https://rele-abc.onrender.com');
    expect(normalizeRelayUrl('http://127.0.0.1:4010')).toBe('http://127.0.0.1:4010');
    expect(normalizeRelayUrl('http://localhost:3000')).toBe('http://localhost:3000');
  });
  it('rechaza lo demás', () => {
    for (const bad of [
      'http://rele.onrender.com', 'ftp://x.com', 'rele.onrender.com', '', 'javascript:alert(1)', 'https://user:pw@rele.com',
      'https://rele.com/v1', 'https://rele.com/?a=1', 'https://intranet', 'http://192.168.1.5:3000', 'file:///c:/x',
    ]) expect(() => normalizeRelayUrl(bad), bad).toThrow();
  });
});

describe('código de alta', () => {
  it('quita guion y espacios, mayúsculas y confusiones O/I/L', () => {
    expect(normalizeEnrollmentCode('7k4m-q9xd')).toBe('7K4MQ9XD');
    expect(normalizeEnrollmentCode(' 7K4M Q9XD ')).toBe('7K4MQ9XD');
    expect(normalizeEnrollmentCode('OIL0-1111')).toBe('01101111');
    expect(normalizeEnrollmentCode('7K4M-Q9X')).toBeNull();
    expect(normalizeEnrollmentCode('7K4M-Q9XU')).toBeNull();
  });
});

describe('errores y reloj (con respuestas simuladas)', () => {
  const signer = nodeSigner(new Uint8Array(32).fill(5));
  const reply = (status: number, json: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(json), { status, headers });

  it('clock_skew: recalibra con server_time y repite una sola vez con hora nueva', async () => {
    const stamps: string[] = [];
    const offsets: number[] = [];
    const client = new RelayClient({
      baseUrl: 'https://r.example.com', signer, now: () => 1_000_000_000_000, onClockOffset: o => offsets.push(o),
      fetch: (async (_u: string, init: { headers: Record<string, string> }) => {
        stamps.push(init.headers['X-Ts']);
        return stamps.length === 1
          ? reply(401, { error: { code: 'clock_skew', message: 'x', server_time: 1_000_000_900 } })
          : reply(200, { server_time: 1_000_000_900, api: 'v1' });
      }) as unknown as typeof fetch,
    });
    await client.status();
    expect(stamps).toEqual(['1000000000', '1000000900']);
    expect(offsets).toEqual([900]);
  });

  it('clock_skew persistente no entra en bucle', async () => {
    let calls = 0;
    const client = new RelayClient({
      baseUrl: 'https://r.example.com', signer,
      fetch: (async () => { calls += 1; return reply(401, { error: { code: 'clock_skew', message: 'x', server_time: 5 } }); }) as unknown as typeof fetch,
    });
    await expect(client.status()).rejects.toMatchObject({ code: 'clock_skew' });
    expect(calls).toBe(2);
  });

  it('nonce_replay: se repite una vez con nonce nuevo', async () => {
    const nonces: string[] = [];
    const client = new RelayClient({
      baseUrl: 'https://r.example.com', signer,
      fetch: (async (_u: string, init: { headers: Record<string, string> }) => {
        nonces.push(init.headers['X-Nonce']);
        return nonces.length === 1 ? reply(401, { error: { code: 'nonce_replay', message: 'x' } }) : reply(200, { server_time: 1, api: 'v1' });
      }) as unknown as typeof fetch,
    });
    await client.status();
    expect(new Set(nonces).size).toBe(2);
  });

  it('clasifica reintentable / definitivo / revocado / desconocido', async () => {
    const make = (status: number, code: string, headers?: Record<string, string>) => new RelayClient({
      baseUrl: 'https://r.example.com', signer, fetch: (async () => reply(status, { error: { code, message: 'm' } }, headers)) as unknown as typeof fetch,
    });
    const caught = async (c: RelayClient) => { try { await c.status(); } catch (e) { return e as RelayError; } throw new Error('no falló'); };
    expect((await caught(make(503, 'store_unavailable'))).retryable).toBe(true);
    expect((await caught(make(429, 'rate_limited', { 'Retry-After': '7' }))).retryAfter).toBe(7);
    expect((await caught(make(400, 'bad_request'))).retryable).toBe(false);
    expect((await caught(make(403, 'device_revoked'))).revoked).toBe(true);
    expect((await caught(make(401, 'unknown_device'))).needsRelink).toBe(true);
  });

  it('una página HTML de error (servicio despertando) es reintentable; la red caída también', async () => {
    const html = new RelayClient({ baseUrl: 'https://r.example.com', signer, fetch: (async () => new Response('<html>502</html>', { status: 502 })) as unknown as typeof fetch });
    await expect(html.status()).rejects.toMatchObject({ retryable: true, code: 'bad_response' });
    const down = new RelayClient({ baseUrl: 'https://r.example.com', signer, fetch: (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch });
    await expect(down.status()).rejects.toMatchObject({ code: 'network', retryable: true });
  });

  it('tiempo agotado: aborta y lo reporta como reintentable', async () => {
    const slow = new RelayClient({
      baseUrl: 'https://r.example.com', signer, timeoutMs: 30,
      fetch: ((_u: string, init: { signal: AbortSignal }) => new Promise((_ok, fail) => {
        init.signal.addEventListener('abort', () => fail(new DOMException('abort', 'AbortError')));
      })) as unknown as typeof fetch,
    });
    await expect(slow.status()).rejects.toMatchObject({ code: 'timeout', retryable: true });
  });

  it('rechaza ids con caracteres que cambiarían la ruta firmada', async () => {
    const client = new RelayClient({ baseUrl: 'https://r.example.com', signer, fetch: (async () => reply(200, {})) as unknown as typeof fetch });
    await expect(client.outbox('../x')).rejects.toMatchObject({ code: 'bad_request' });
  });
});
