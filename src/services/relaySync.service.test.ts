/**
 * Transporte «relé» contra el servidor REAL de `rele-render` (proceso propio, puerto libre, almacén en memoria).
 * Lo que no se puede reproducir con el servidor real (relé que olvida un mensaje, red caída, servicio dormido,
 * respuesta perdida) se simula envolviendo `fetch`; en esos casos el servidor real sigue detrás.
 */
import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, verify as nodeVerify } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30_000 });
const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana Pérez' }),
  saveMobileBusiness: (...a: unknown[]) => saveBusiness(...a), saveWorkerProfile: vi.fn(),
}));
const notify = vi.fn();
vi.mock('../utils/notifications', () => ({ notify: (...a: unknown[]) => notify(...a) }));
const saveBusiness = vi.fn();
const saveAdminEmail = vi.fn();
vi.mock('../utils/workdayFile', () => ({ saveAdminEmail: (...a: unknown[]) => saveAdminEmail(...a) }));
const saveAgendaStatus = vi.fn();
vi.mock('../utils/agendaStatus', () => ({ saveAgendaStatus: (...a: unknown[]) => saveAgendaStatus(...a) }));
const saveAgenda = vi.fn(async () => true);
const unconfirmed = vi.fn(async (): Promise<unknown[]> => []);
const applyInventory = vi.fn(async (_raw: unknown) => ({ generatedOn: '2026-12-22', updated: 3 }));
let snapshot: string | undefined;
vi.mock('./mobileApp.service', () => ({
  applyInventory: (raw: unknown) => applyInventory(raw), currentSnapshotId: async () => snapshot,
  getWorkdayExport: async (exportId: string) => workdayOf(exportId),
  saveAgenda: (...a: unknown[]) => (saveAgenda as (...x: unknown[]) => Promise<boolean>)(...a),
  unconfirmedWorkdays: () => unconfirmed(),
}));

import { b64uDecode, b64uEncode, sealEnvelope, utf8, x25519PublicKey } from '../utils/relayCrypto';
import { RelayClient } from '../utils/relayClient';
import { loadQueue, loadSyncState, enqueue, saveQueue, signedContent } from '../utils/driveSync';
import { loadRelayState, patchRelayState, relayActive } from '../utils/relayState';
import { BOOTSTRAP, nodeSigner, RELAY_DIR, startRelay, type RunningRelay } from '../test/relayServer';
import {
  configureRelayRuntime, connectRelay, relinkRelay, forgetRelay, relayBackoffMs, relayFlush, relayPull, RELAY_TIMING, setRelaySigner, setTransport,
  testRelayConnection, relayIsConfigured,
} from './relaySync.service';

const workdayOf = (exportId: string) => ({
  export_id: exportId, schema_version: 1, worker: { id: 'w1', name: 'Ana Pérez' }, shift: { opened_at: '2026-12-22T08:00:00-05:00' },
  stores: exportId.startsWith('wd-big')
    ? Array.from({ length: 80 }, (_v, i) => ({ name: `Tienda número ${i}`, total: i }))
    : [{ name: 'Tienda Ñandú', total: 125000 }],
});
const queueWorkday = (exportId: string) => saveQueue(enqueue(loadQueue(), workdayOf(exportId) as never));

const phoneSigner = nodeSigner(new Uint8Array(32).fill(0x11));
const officeSigner = nodeSigner(new Uint8Array(32).fill(0x22));
const officeEncSeed = new Uint8Array(32).fill(0x33);

const memory = new Map<string, string>();
let relay: RunningRelay;  // un relé nuevo (base vacía) por prueba
let office: RelayClient;

beforeEach(() => {
  memory.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args: Record<string, string>) => {
    if (command === 'relay_sign') {
      if (!args.message.startsWith('RELE1\n')) throw new Error('solo peticiones del relé');
      return { public_key: Buffer.from(phoneSigner.publicRaw).toString('hex'), signature: Buffer.from(phoneSigner.sync(args.message)).toString('hex') };
    }
    if (command === 'sign_workday') {
      return {
        format: 'cashflow-signed-workday', format_version: 1, algorithm: 'ed25519',
        public_key: Buffer.from(phoneSigner.publicRaw).toString('hex'),
        signature: Buffer.from(phoneSigner.sync(args.workdayJson)).toString('hex'), payload: args.workdayJson,
      };
    }
    throw new Error(`orden inesperada ${command}`);
  });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  });
  applyInventory.mockClear(); snapshot = undefined;
  saveAgenda.mockClear(); saveBusiness.mockClear(); notify.mockClear(); saveAgendaStatus.mockClear(); saveAdminEmail.mockClear();
  unconfirmed.mockResolvedValue([]);
  setRelaySigner(null);
  configureRelayRuntime(null);
  RELAY_TIMING.coldTimeout = 90_000;
});
afterEach(async () => { configureRelayRuntime(null); if (relay) { await relay.stop(); relay = undefined as unknown as RunningRelay; } });

/** Cliente del PC (oficina) para las pruebas. */
const officeClient = () => new RelayClient({ baseUrl: relay.url, signer: officeSigner });
const newCode = async (ttl = 600) => (await office.request<{ code: string }>('POST', '/v1/enrollment-codes', { body: JSON.stringify({ ttl_seconds: ttl }) })).code;
const registerOffice = () => officeClient().enroll({
  code: BOOTSTRAP, name: 'PC', role: 'office', encPublicKey: b64uEncode(x25519PublicKey(officeEncSeed)),
});
const pending = async () => (await office.request<{ items: Array<{ id: string; export_id: string; kind: string; status: string; encrypted: boolean }> }>('GET', '/v1/pending')).items;
const fetchMessage = (id: string) => office.request<{ body: string; encrypted: boolean; status: string; kind: string }>('GET', `/v1/messages/${id}`);
const ackOffice = (id: string) => office.request('POST', `/v1/messages/${id}/ack`, { body: '{}' });


/** Relé nuevo, PC registrado (con clave de cifrado) y celular vinculado. `plain`: el celular aún no conoce clave del PC. */
async function setup(options: { plain?: boolean } = {}): Promise<string> {
  relay = await startRelay();
  office = officeClient();
  await registerOffice();
  await connectRelay(relay.url, await newCode());
  if (options.plain) patchRelayState({ office: null });
  return loadRelayState().deviceId as string;
}

describe.skipIf(!RELAY_DIR)('relé real: alta', () => {
  it('vincula con el código del PC usando la clave que ya firma las jornadas; no guarda claves en el estado', async () => {
    const phone = await setup();
    expect(relayActive()).toBe(true);
    expect(relayIsConfigured()).toBe(true);
    const state = loadRelayState();
    expect(state.deviceId).toBe(await new RelayClient({ baseUrl: relay.url, signer: phoneSigner }).device());
    expect(state.office?.kid).toMatch(/^[0-9a-f]{32}$/);
    const devices = await office.request<{ items: Array<{ device_id: string; name: string; worker_ref: string; status: string }> }>('GET', '/v1/devices');
    expect(devices.items.find(d => d.device_id === phone)).toMatchObject({ name: 'Ana Pérez', worker_ref: 'w1', status: 'active' });
    expect(memory.get('cashflow.mobile.relayState')).not.toMatch(/seed|private|secret|signature/i);
  });

  it('código usado, inválido o mal escrito: mensajes claros y el estado no cambia; la URL mala no toca la red', async () => {
    await setup();
    const used = await newCode();
    await new RelayClient({ baseUrl: relay.url, signer: nodeSigner(new Uint8Array(32).fill(0x44)) }).enroll({ code: used, name: 'Otro' });
    await expect(connectRelay(relay.url, used)).rejects.toThrow(/ya se usó|vinculado y activo|no es correcto/);
    // Un celular aún no registrado con un código equivocado (con la clave ya registrada el relé responde antes «ya existe»).
    setRelaySigner(nodeSigner(new Uint8Array(32).fill(0x55)));
    await expect(connectRelay(relay.url, 'ZZZZ-ZZZZ')).rejects.toThrow(/no es correcto/);
    setRelaySigner(null);
    await expect(connectRelay(relay.url, 'abc')).rejects.toThrow(/8 letras y números/);
    const calls = vi.fn(async () => new Response('{}'));
    configureRelayRuntime({ fetch: calls as unknown as typeof fetch });
    await expect(connectRelay('http://rele.onrender.com', '7K4M-Q9XD')).rejects.toThrow(/https/);
    await expect(connectRelay('https://rele.onrender.com/v1', '7K4M-Q9XD')).rejects.toThrow(/sin ruta/);
    expect(calls).not.toHaveBeenCalled();
    expect(relayActive()).toBe(true);
  });

  it('un código nunca emitido en un relé nuevo, y uno caducado (simulado), se explican', async () => {
    relay = await startRelay();
    office = officeClient();
    await registerOffice();
    const real = globalThis.fetch;
    configureRelayRuntime({
      fetch: (async (url: string, init?: RequestInit) => String(url).endsWith('/v1/devices') && init?.method === 'POST'
        ? new Response(JSON.stringify({ error: { code: 'code_expired', message: 'x' } }), { status: 403 })
        : real(url, init)) as typeof fetch,
    });
    await expect(connectRelay(relay.url, '7K4M-Q9XD')).rejects.toThrow(/caducó/);
    expect(relayActive()).toBe(false);
  });
});

describe.skipIf(!RELAY_DIR)('relé real: envío', () => {
  it('sin cifrar: el body es EXACTAMENTE el WorkdayExport firmado de hoy', async () => {
    await setup({ plain: true });
    queueWorkday('wd-2026-12-22-ana');
    expect((await relayFlush(true))?.failed).toEqual([]);
    const item = (await pending())[0];
    expect(item).toMatchObject({ kind: 'workday', export_id: 'wd-2026-12-22-ana', encrypted: false });
    const { body } = await fetchMessage(item.id);
    const file = JSON.parse(body);
    expect(file).toMatchObject({ format: 'cashflow-signed-workday', format_version: 1, algorithm: 'ed25519' });
    expect(body).toBe(signedContent(file));
    expect(file.payload).toBe(JSON.stringify(workdayOf('wd-2026-12-22-ana')));
    const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(file.public_key, 'hex')]), format: 'der', type: 'spki' });
    expect(nodeVerify(null, Buffer.from(file.payload), publicKey, Buffer.from(file.signature, 'hex'))).toBe(true);
    expect(loadQueue()[0].relay?.status).toBe('pending');
  });

  it('cifrado: el PC lo abre con node:crypto y obtiene el mismo texto firmado', async () => {
    await setup();
    queueWorkday('wd-enc-1');
    expect((await relayFlush(true))?.failed).toEqual([]);
    const item = (await pending())[0];
    expect(item.encrypted).toBe(true);
    const envelope = JSON.parse((await fetchMessage(item.id)).body);
    const shared = diffieHellman({
      privateKey: createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), officeEncSeed]), format: 'der', type: 'pkcs8' }),
      publicKey: createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), b64uDecode(envelope.epk)]), format: 'der', type: 'spki' }),
    });
    const key = Buffer.from(hkdfSync('sha256', shared, Buffer.concat([b64uDecode(envelope.epk), x25519PublicKey(officeEncSeed)]), 'rele-envelope-v1', 32));
    const ct = Buffer.from(b64uDecode(envelope.ct));
    const decipher = createDecipheriv('chacha20-poly1305', key, b64uDecode(envelope.nonce), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`RELE-ENV1|${envelope.kid}|workday|wd-enc-1`));
    decipher.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]).toString('utf8');
    expect(plain).toBe(signedContent(JSON.parse(plain)));
    expect(JSON.parse(plain).payload).toBe(JSON.stringify(workdayOf('wd-enc-1')));
  });

  it('doble disparo y reenvío tras «app cerrada a mitad»: un solo mensaje en el relé', async () => {
    await setup({ plain: true });
    queueWorkday('wd-dup-1');
    await Promise.all([relayFlush(true), relayFlush(true)]);
    expect(await pending()).toHaveLength(1);
    saveQueue(loadQueue().map(({ relay: _r, ...rest }) => { void _r; return rest; }));
    await relayFlush(true);
    expect(await pending()).toHaveLength(1);
  });

  it('la copia local se conserva hasta ver acked', async () => {
    await setup({ plain: true });
    queueWorkday('wd-ack-1');
    await relayFlush(true);
    const item = (await pending())[0];
    await fetchMessage(item.id);
    await relayFlush(true);
    expect(loadQueue()[0]?.relay?.status).toBe('received_by_office');
    await ackOffice(item.id);
    await relayFlush(true);
    expect(loadQueue()).toEqual([]);
  });

  it('si el relé olvidó el mensaje (404) se reenvía desde la copia local', async () => {
    await setup({ plain: true });
    queueWorkday('wd-forgot-1');
    await relayFlush(true);
    const real = globalThis.fetch;
    let fake404 = 1;
    configureRelayRuntime({
      fetch: (async (url: string, init?: RequestInit) => {
        if (fake404 && String(url).includes('/v1/outbox/wd-forgot-1') && init?.method === 'GET') {
          fake404 -= 1;
          return new Response(JSON.stringify({ error: { code: 'not_found', message: 'no' } }), { status: 404 });
        }
        return real(url, init);
      }) as typeof fetch,
    });
    const result = await relayFlush(true);
    expect(result?.uploaded).toHaveLength(1);
    expect(loadQueue()[0].relay).toBeDefined();
    expect(await pending()).toHaveLength(1);
  });

  it('sin internet: cola con retroceso; al volver la red sale una sola vez', async () => {
    await setup({ plain: true });
    const real = globalThis.fetch;
    let online = false;
    configureRelayRuntime({ fetch: (async (url: string, init?: RequestInit) => { if (!online) throw new TypeError('Failed to fetch'); return real(url, init); }) as typeof fetch });
    queueWorkday('wd-offline-1');
    const first = await relayFlush(true);
    expect(first?.failed).toHaveLength(1);
    const item = loadQueue()[0];
    expect(item.attempts).toBe(1);
    expect(item.nextAttemptAt).toBeGreaterThan(Date.now());
    expect(loadRelayState().lastError).toMatch(/Sin internet/);
    expect((await relayFlush(false))?.skipped).toBe(1);
    online = true;
    await relayFlush(true);
    await relayFlush(true);
    expect(await pending()).toHaveLength(1);
    expect(loadRelayState().lastError).toBeNull();
  });

  it('relé dormido: tras un rato largo despierta con /healthz y espera; si no responde, reintenta luego', async () => {
    await setup({ plain: true });
    const real = globalThis.fetch;
    const urls: string[] = [];
    let asleep = true;
    RELAY_TIMING.coldTimeout = 60;
    patchRelayState({ lastOkAt: Date.now() - 3_600_000 });
    configureRelayRuntime({
      fetch: ((url: string, init?: RequestInit) => {
        urls.push(new URL(url).pathname);
        if (asleep) return new Promise((_ok, fail) => init?.signal?.addEventListener('abort', () => fail(new DOMException('abort', 'AbortError'))));
        return real(url, init);
      }) as typeof fetch,
    });
    queueWorkday('wd-asleep-1');
    const first = await relayFlush(true);
    expect(urls[0]).toBe('/healthz');
    expect(first?.failed[0]?.error).toMatch(/tardó demasiado/);
    asleep = false;
    expect((await relayFlush(true))?.uploaded).toHaveLength(1);
  });

  it('respuesta perdida tras guardar: el reenvío cifrado (otro sobre) se reconoce sin error', async () => {
    await setup();
    const real = globalThis.fetch;
    let lose = true;
    configureRelayRuntime({
      fetch: (async (url: string, init?: RequestInit) => {
        const answer = await real(url, init);
        if (lose && init?.method === 'POST' && String(url).endsWith('/v1/outbox')) { lose = false; throw new TypeError('se cortó la red'); }
        return answer;
      }) as typeof fetch,
    });
    queueWorkday('wd-lost-reply');
    expect((await relayFlush(true))?.failed).toHaveLength(1);
    const second = await relayFlush(true);
    expect(second?.failed).toEqual([]);
    expect(await pending()).toHaveLength(1);
    expect(loadQueue()[0].relay).toBeDefined();
  });

  it('reloj del celular desfasado una hora: se recalibra con server_time y se guarda', async () => {
    await setup({ plain: true });
    configureRelayRuntime({ now: () => Date.now() + 3_600_000 });
    queueWorkday('wd-skew-1');
    expect((await relayFlush(true))?.uploaded).toHaveLength(1);
    expect(Math.abs(loadRelayState().clockOffset + 3600)).toBeLessThan(5);
  });

  it('cambiar de transporte con la cola pendiente: nada se pierde ni se duplica', async () => {
    await setup({ plain: true });
    setTransport('drive');
    expect(relayActive()).toBe(false);
    queueWorkday('wd-switch-1'); queueWorkday('wd-switch-2');
    expect(await relayFlush(true)).toBeNull();
    expect(loadQueue()).toHaveLength(2);
    setTransport('relay');
    await relayFlush(true);
    await relayFlush(true);
    expect(await pending()).toHaveLength(2);
    expect(loadQueue().every(q => q.relay)).toBe(true);
  });

  it('al vincular se encolan las jornadas sin confirmar que ya existían', async () => {
    unconfirmed.mockResolvedValue([workdayOf('wd-old-1')]);
    await setup({ plain: true });
    expect(loadQueue().map(q => q.exportId)).toEqual(['wd-old-1']);
    await relayFlush(true);
    expect((await pending()).map(p => p.export_id)).toEqual(['wd-old-1']);
  });
});

describe.skipIf(!RELAY_DIR)('relé real: bajada', () => {
  it('agenda, configuración y aviso llegan a las mismas rutas que Drive y se confirman', async () => {
    const phone = await setup();
    const agenda = (workerId: string) => JSON.stringify({ version: 1, workerId, role: 'seller', updatedAt: '2026-12-22T10:00:00Z', weeks: { 1: [] } });
    const setup1 = JSON.stringify({ format: 'cashflow-worker-setup', format_version: 1, worker: { id: 'w1', name: 'Ana Pérez' }, admin_email: 'a@b.co', business_name: 'Dulces', business_phone: '300' });
    const put = (kind: string, exportId: string, body: string) => office.request('PUT', `/v1/config/${phone}`, { body: JSON.stringify({ kind, export_id: exportId, encrypted: false, body }) });
    await put('agenda', 'agenda-1', agenda('w1'));
    await put('agenda', 'agenda-otro', agenda('w9'));
    await put('config', 'config-1', setup1);
    await put('notice', 'aviso-1', 'Mañana hay inventario');
    await put('agenda', 'agenda-mala', '{no es json');
    const outcome = await relayPull(true);
    expect(outcome?.applied).toBe(3);
    expect(outcome?.ignored).toBe(1);
    expect(saveAgenda).toHaveBeenCalledTimes(1);
    expect(saveBusiness).toHaveBeenCalledWith({ name: 'Dulces', phone: '300' });
    expect(saveAdminEmail).toHaveBeenCalledWith('a@b.co');
    expect(notify).toHaveBeenCalledWith('Mañana hay inventario');
    expect(saveAgendaStatus).toHaveBeenCalledWith(expect.stringMatching(/JSON/));
    expect(outcome?.errors).toHaveLength(1);
    saveAgenda.mockClear();
    const again = await relayPull(true);
    expect(again?.applied).toBe(0);
    expect(saveAgenda).not.toHaveBeenCalled();
    expect(loadRelayState().inboxSince).toBeGreaterThan(0);
    // En el relé quedaron confirmados (el PC ve que llegaron).
    const rest = await new RelayClient({ baseUrl: relay.url, signer: phoneSigner }).inbox(0, 50);
    expect(rest.items).toEqual([]);
  });

  it('un mensaje cifrado hacia el celular (sin clave propia) se avisa y no bloquea la bandeja', async () => {
    const phone = await setup();
    const fake = JSON.stringify({ v: 1, alg: 'X25519-HKDF-SHA256-CHACHA20POLY1305', kid: 'a'.repeat(32), epk: b64uEncode(new Uint8Array(32).fill(1)), nonce: b64uEncode(new Uint8Array(12)), ct: b64uEncode(new Uint8Array(20)) });
    await office.request('PUT', `/v1/config/${phone}`, { body: JSON.stringify({ kind: 'notice', export_id: 'aviso-cifrado', encrypted: true, body: fake }) });
    await office.request('PUT', `/v1/config/${phone}`, { body: JSON.stringify({ kind: 'notice', export_id: 'aviso-2', encrypted: false, body: 'sigue' }) });
    const outcome = await relayPull(true);
    expect(outcome?.errors.join()).toMatch(/cifrado/);
    expect(notify).toHaveBeenCalledWith('sigue');
  });
});

describe.skipIf(!RELAY_DIR)('relé real: revocación y reinicio', () => {
  it('revocado por el PC: se detiene el envío, hay estado claro y la cola se conserva', async () => {
    const phone = await setup({ plain: true });
    queueWorkday('wd-revoked-1');
    await office.request('POST', `/v1/devices/${phone}/revoke`, { body: '{}' });
    const result = await relayFlush(true);
    expect(result?.uploaded).toEqual([]);
    expect(loadRelayState().revoked).toBe(true);
    expect(loadRelayState().lastError).toMatch(/desactivó/);
    expect(loadQueue()).toHaveLength(1);
    const calls = vi.fn(async () => new Response('{}'));
    configureRelayRuntime({ fetch: calls as unknown as typeof fetch });
    await relayFlush(true);
    await relayPull(true);
    expect(calls).not.toHaveBeenCalled();
    configureRelayRuntime(null);
    expect((await testRelayConnection()).ok).toBe(false);
    expect(loadRelayState().revoked).toBe(true);
  });

  it('relé reiniciado con base vacía: «vincular de nuevo», sin perder la cola; al re-vincular todo sale', async () => {
    await setup({ plain: true });
    queueWorkday('wd-before-restart');
    await relayFlush(true);
    expect(await pending()).toHaveLength(1);
    const port = relay.port;
    await relay.stop();
    relay = await startRelay(port);
    queueWorkday('wd-after-restart');
    const result = await relayFlush(true);
    expect(result?.uploaded).toEqual([]);
    expect(loadRelayState().needsRelink).toBe(true);
    expect(loadRelayState().lastError).toMatch(/ya no reconoce/);
    expect(loadQueue().map(q => q.exportId).sort()).toEqual(['wd-after-restart', 'wd-before-restart']);
    office = officeClient();
    await registerOffice();
    await connectRelay(relay.url, await newCode());
    expect(loadRelayState().needsRelink).toBe(false);
    patchRelayState({ office: null });
    await relayFlush(true);
    expect((await pending()).map(p => p.export_id).sort()).toEqual(['wd-after-restart', 'wd-before-restart']);
  });

  it('otra época del almacén (store_epoch distinto): se verifica lo «entregado» y se reenvía sin duplicar; olvidar el relé conserva la cola', async () => {
    await setup({ plain: true });
    queueWorkday('wd-epoch-1');
    await relayFlush(true);
    const epoch = loadRelayState().storeEpoch;
    expect(epoch).toMatch(/^e_/);
    patchRelayState({ storeEpoch: 'e_viejo000000' });
    await relayFlush(true);
    expect(loadRelayState().storeEpoch).toBe(epoch);
    expect(await pending()).toHaveLength(1);
    forgetRelay();
    expect(relayIsConfigured()).toBe(false);
    expect(loadQueue()).toHaveLength(1);
  });
});


describe.skipIf(!RELAY_DIR)('relé real: contrato 1.1', () => {
  const putDown = (phone: string, kind: string, exportId: string, body: string, encrypted = false) =>
    office.request('PUT', `/v1/config/${phone}`, { body: JSON.stringify({ kind, export_id: exportId, encrypted, body }) });

  it('el celular publica su clave de cifrado en el alta y el PC la ve en GET /v1/devices', async () => {
    const phone = await setup();
    const devices = await office.request<{ items: Array<{ device_id: string; enc_public_key: string | null; kid?: string }> }>('GET', '/v1/devices');
    const mine = devices.items.find(d => d.device_id === phone)!;
    expect(mine.enc_public_key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mine.kid).toBe(loadRelayState().encKid);
  });

  it('un alta anterior sin clave: se publica con PUT /v1/devices/self/enc-key en la siguiente vuelta', async () => {
    await setup({ plain: true });
    const real = globalThis.fetch;
    const puts: string[] = [];
    patchRelayState({ encKid: null });
    configureRelayRuntime({ fetch: (async (url: string, init?: RequestInit) => { if (init?.method === 'PUT') puts.push(new URL(url).pathname); return real(url, init); }) as typeof fetch });
    await relayPull(true);
    expect(puts).toEqual(['/v1/devices/self/enc-key']);
    expect(loadRelayState().encKid).toMatch(/^[0-9a-f]{32}$/);
    await relayPull(true);
    expect(puts).toHaveLength(1);
  });

  it('inventario (kind inventory): llega a la misma ruta que el de Drive, se confirma y no se repite', async () => {
    const phone = await setup();
    const inventory = JSON.stringify({ snapshot_id: 's-1', products: [{ id: 1 }] });
    await putDown(phone, 'inventory', 'Inventario_2026-12-22_10-00', inventory);
    const outcome = await relayPull(true);
    expect(outcome?.applied).toBe(1);
    expect(applyInventory).toHaveBeenCalledWith({ snapshot_id: 's-1', products: [{ id: 1 }] });
    expect(loadSyncState()).toMatchObject({ lastInventoryName: 'Inventario_2026-12-22_10-00', lastInventoryGeneratedOn: '2026-12-22', lastDownloadSnapshotId: 's-1' });
    expect(notify).toHaveBeenCalledWith('Llegó inventario nuevo del PC.');
    expect((await new RelayClient({ baseUrl: relay.url, signer: phoneSigner }).inbox(0, 50)).items).toEqual([]);
  });

  it('mensajes cifrados hacia el celular: se abren con su clave; uno alterado no se confirma', async () => {
    const phone = await setup();
    const devices = await office.request<{ items: Array<{ device_id: string; enc_public_key: string; kid: string }> }>('GET', '/v1/devices');
    const mine = devices.items.find(d => d.device_id === phone)!;
    const seal = (kind: string, exportId: string, plain: string, aadKind = kind) =>
      sealEnvelope({ recipientPublic: b64uDecode(mine.enc_public_key), kid: mine.kid, kind: aadKind, exportId, plaintext: utf8(plain) });
    await putDown(phone, 'inventory', 'inv-enc', await seal('inventory', 'inv-enc', JSON.stringify({ snapshot_id: 's-2' })), true);
    await putDown(phone, 'notice', 'aviso-enc', await seal('notice', 'aviso-enc', 'cifrado ok'), true);
    await putDown(phone, 'notice', 'aviso-malo', await seal('notice', 'aviso-malo', 'no debe verse', 'config'), true);
    const outcome = await relayPull(true);
    expect(outcome?.applied).toBe(2);
    expect(applyInventory).toHaveBeenCalledWith({ snapshot_id: 's-2' });
    expect(notify).toHaveBeenCalledWith('cifrado ok');
    expect(notify).not.toHaveBeenCalledWith('no debe verse');
    expect(outcome?.errors.join()).toMatch(/no pudo abrir/);
    // El alterado quedó sin confirmar en el relé (el PC lo ve pendiente); los demás sí.
    const left = await new RelayClient({ baseUrl: relay.url, signer: phoneSigner }).inbox(0, 50);
    expect(left.items.map(i => i.export_id)).toEqual(['aviso-malo']);
  });

  it('bandeja con más de una página (has_more): se siguen todas', async () => {
    const phone = await setup();
    for (let i = 0; i < 55; i++) await putDown(phone, 'notice', `aviso-${i}`, `n${i}`);
    const outcome = await relayPull(true);
    expect(outcome?.applied).toBe(55);
    expect(notify).toHaveBeenCalledTimes(55);
  });

  it('«Volver a vincular» tras revocar: misma clave, código nuevo, reactivated y lo pendiente sale', async () => {
    const phone = await setup({ plain: true });
    queueWorkday('wd-relink-1');
    await office.request('POST', `/v1/devices/${phone}/revoke`, { body: '{}' });
    await relayFlush(true);
    expect(loadRelayState().revoked).toBe(true);
    expect(loadQueue()).toHaveLength(1);
    await relinkRelay(await newCode());
    expect(loadRelayState()).toMatchObject({ revoked: false, needsRelink: false, active: true, deviceId: phone });
    patchRelayState({ office: null });
    expect((await relayFlush(true))?.uploaded).toHaveLength(1);
    expect((await pending()).map(p => p.export_id)).toEqual(['wd-relink-1']);
  });

  it('cupo diario agotado (503 quota_exhausted) = pausa: sin fallas, cola intacta, no insiste y reanuda', async () => {
    await setup({ plain: true });
    const real = globalThis.fetch;
    let paused = true;
    const calls: string[] = [];
    configureRelayRuntime({
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method} ${new URL(url).pathname}`);
        if (paused && init?.method === 'POST') {
          return new Response(JSON.stringify({ error: { code: 'quota_exhausted', message: 'cupo', retry_after: 7200, resets_at: 0, quota: 'write' } }), { status: 503, headers: { 'Retry-After': '7200' } });
        }
        return real(url, init);
      }) as typeof fetch,
    });
    queueWorkday('wd-quota-1');
    const first = await relayFlush(true);
    expect(first?.failed).toEqual([]);
    const state = loadRelayState();
    expect(state.lastError).toBeNull();
    expect(state.pausedUntil - Date.now()).toBeGreaterThan(7_190_000);
    expect(state.pausedUntil - Date.now()).toBeLessThan(7_300_000);
    expect(loadQueue()[0]).toMatchObject({ attempts: 0 });
    const before = calls.length;
    await relayFlush(true);
    await relayPull(true);
    expect(calls.length).toBe(before); // en pausa no toca la red
    // Pasó la hora de reanudar y el cupo volvió.
    paused = false;
    patchRelayState({ pausedUntil: Date.now() - 1 });
    expect((await relayFlush(true))?.uploaded).toHaveLength(1);
    expect(loadRelayState().pausedUntil).toBe(0);
  });

  it('jornada mayor que limits.max_body_bytes: no se manda, queda guardada y el aviso manda a Drive', async () => {
    await setup({ plain: true });
    await relay.stop();
    relay = await startRelay(undefined, { MAX_BODY_BYTES: '2000' });
    office = officeClient();
    await registerOffice();
    await connectRelay(relay.url, await newCode());
    patchRelayState({ office: null });
    queueWorkday('wd-big-1');
    const result = await relayFlush(true);
    expect(loadRelayState().maxBodyBytes).toBe(2000);
    expect(result?.uploaded).toEqual([]);
    expect(result?.failed[0]?.error).toMatch(/pesa .* KB y el relé acepta hasta 1 KB.*Drive/);
    expect(await pending()).toEqual([]);
    expect(loadQueue()).toHaveLength(1);
  });
});

describe('retroceso', () => {
  it('2 s, 4, 8… con tope de 5 min y un poco de azar', () => {
    const none = () => 0;
    expect([1, 2, 3, 4, 8, 20].map(n => relayBackoffMs(n, none))).toEqual([2000, 4000, 8000, 16000, 256000, 300000]);
    expect(relayBackoffMs(3, () => 1)).toBe(10000);
  });
});
