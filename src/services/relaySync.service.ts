/**
 * Transporte «relé» (segundo camino junto a Drive). Misma cola local que Drive (`loadQueue`), mismas rutas de
 * bajada (agenda, configuración, avisos). Contrato: `rele-render/docs/CONTRATO.md`.
 *
 * Reglas que cumple:
 *  - La jornada va tal cual la firma el celular hoy (el texto de `signedContent`): el relé solo la transporta.
 *  - Idempotente por `export_id`: repetir un envío (app cerrada a medias, doble disparo, respuesta perdida) no duplica.
 *  - La copia local NO se borra hasta ver `acked`; si el relé responde 404 (olvidó), se reenvía (§10).
 *  - Revocado o desconocido: se detiene el envío y la cola se conserva.
 */
import { invoke } from '@tauri-apps/api/core';
import { enqueue, loadQueue, saveQueue, signedContent, type FlushResult, type QueueItem } from '../utils/driveSync';
import { colombiaDay } from '../utils/liveDay';
import { notify } from '../utils/notifications';
import { saveAgendaStatus } from '../utils/agendaStatus';
import { parseAgenda } from '../utils/agenda';
import { signWorkdays } from '../utils/signedWorkday';
import { saveAdminEmail } from '../utils/workdayFile';
import { getWorkerProfile, saveMobileBusiness } from '../utils/workerProfile';
import { parseWorkerSetup } from '../utils/workerSetupFile';
import { b64uDecode, b64uEncode, fromHex, openEnvelope, sealEnvelope, sha256, toHex, utf8, fromUtf8, x25519PublicKey } from '../utils/relayCrypto';
import {
  EXPORT_ID_PATTERN, RelayClient, RelayError, normalizeEnrollmentCode, normalizeRelayUrl, type RelaySigner,
} from '../utils/relayClient';
import {
  clearRelayState, loadRelayState, patchRelayState, relayActive, relayErrorText, type RelayState,
} from '../utils/relayState';
import { contentKey, loadSyncState, patchSyncState } from '../utils/driveSync';
import { applyInventory, currentSnapshotId, getWorkdayExport, saveAgenda, unconfirmedWorkdays } from './mobileApp.service';

// ---------- Ajustes de ejecución (las pruebas cambian `fetch` y el reloj) ----------

interface Runtime { fetch?: typeof fetch; now: () => number }
const runtime: Runtime = { now: () => Date.now() };
/** Solo para pruebas. */
export function configureRelayRuntime(patch: Partial<Runtime> | null): void {
  runtime.fetch = patch?.fetch;
  runtime.now = patch?.now ?? (() => Date.now());
}

/** Tiempos (ms). */
export const RELAY_TIMING = {
  /** Pasado esto sin respuesta buena se despierta el servicio con /healthz (arranque en frío ≈ 1 min). */
  idleWake: 10 * 60_000,
  coldTimeout: 90_000,
  statusEvery: 10 * 60_000,
  officeKeyEvery: 24 * 3_600_000,
  /** Cada cuánto se pregunta por un envío que aún no está `acked`. */
  verifyEvery: 30_000,
  /** Tras un error definitivo (4xx) se vuelve a probar mucho más tarde. */
  definitiveRetry: 30 * 60_000,
};

/** 2 s, 4, 8… hasta 5 min (§3), con un poco de azar para que varios celulares no insistan a la vez. */
export const relayBackoffMs = (attempts: number, random: () => number = Math.random): number => {
  const base = Math.min(2_000 * 2 ** Math.max(0, attempts - 1), 300_000);
  return Math.round(base * (1 + random() * 0.25));
};

// ---------- Firma con la clave que ya firma las jornadas ----------

interface RelaySignature { public_key: string; signature: string }
const invokeSign = (message: string) => invoke<RelaySignature>('relay_sign', { message });

/** La clave Ed25519 vive en Rust (`no_backup`); aquí solo se pide firmar cadenas canónicas del relé. */
export const tauriRelaySigner: RelaySigner = {
  publicKey: async () => fromHex((await invokeSign('RELE1\nPUBLIC-KEY')).public_key),
  sign: async message => fromHex((await invokeSign(message)).signature),
};

let signer: RelaySigner = tauriRelaySigner;
/** Solo para pruebas. */
export const setRelaySigner = (next: RelaySigner | null): void => { signer = next ?? tauriRelaySigner; };

/**
 * Clave de cifrado X25519 propia (para que el PC cifre los mensajes que baja). No se guarda: se deriva de la
 * clave que ya firma las jornadas (firma Ed25519 determinista de un texto fijo → SHA-256), así sobrevive a
 * reinstalar igual que ella y nunca sale del celular.
 */
async function encIdentity(): Promise<{ seed: Uint8Array; publicKey: Uint8Array; kid: string }> {
  const seed = await sha256(await signer.sign('RELE1\nENC-KEY-SEED-V1'));
  const publicKey = x25519PublicKey(seed);
  return { seed, publicKey, kid: toHex((await sha256(publicKey)).slice(0, 16)) };
}

const newClient = (baseUrl: string, state: Pick<RelayState, 'clockOffset'>): RelayClient => new RelayClient({
  baseUrl, signer, fetch: runtime.fetch, now: runtime.now, clockOffset: state.clockOffset,
  onClockOffset: clockOffset => { patchRelayState({ clockOffset }); },
});

// ---------- Un solo trabajo a la vez ----------

let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job);
  chain = run.catch(() => undefined);
  return run;
}

// ---------- Cola ----------

const updateItem = (exportId: string, change: (item: QueueItem) => QueueItem | null): void => {
  saveQueue(loadQueue().flatMap(item => {
    if (item.exportId !== exportId) return [item];
    const next = change(item);
    return next ? [next] : [];
  }));
};

const enqueueOne = (queue: QueueItem[], workday: Awaited<ReturnType<typeof unconfirmedWorkdays>>[number]) => enqueue(queue, workday);

/** Lo cerrado y aún sin confirmar vuelve a la cola (repetir es seguro). */
async function enqueueUnconfirmed(): Promise<void> {
  saveQueue((await unconfirmedWorkdays()).reduce(enqueueOne, loadQueue()));
}

// ---------- Estado de fallo ----------

/** Anota el fallo en el estado visible. Revocado / desconocido detienen todo. */
function noteFailure(cause: unknown): RelayError | null {
  const error = cause instanceof RelayError ? cause : null;
  if (error?.paused) {
    // Cupo diario del almacén agotado (1.1): pausa hasta `retry_after` (tope 24 h) con un poco de azar. No es una falla.
    const wait = Math.min(error.retryAfter ?? 3_600, 86_400) * 1000 + Math.round(Math.random() * 60_000);
    patchRelayState({ pausedUntil: runtime.now() + wait, lastError: null });
    return error;
  }
  patchRelayState({
    lastError: relayErrorText(cause),
    ...(error?.revoked ? { revoked: true } : {}),
    ...(error?.needsRelink ? { needsRelink: true } : {}),
  });
  return error;
}

const stopsEverything = (error: RelayError | null): boolean => !!error && (error.revoked || error.needsRelink || error.paused);

const isPaused = (state: RelayState): boolean => state.pausedUntil > runtime.now();

const markOk = (): void => { patchRelayState({ lastOkAt: runtime.now(), lastError: null, pausedUntil: 0 }); };

// ---------- Preparación: despertar, comprobar la vida del relé, clave del PC ----------

async function prepare(client: RelayClient, { force, needOfficeKey }: { force: boolean; needOfficeKey: boolean }): Promise<void> {
  const now = runtime.now();
  let state = loadRelayState();
  // El plan gratuito se duerme: el primer intento tras un rato largo espera hasta ~1 min.
  if (state.lastOkAt === null || now - state.lastOkAt > RELAY_TIMING.idleWake) await client.healthz(RELAY_TIMING.coldTimeout);
  if (force || state.statusCheckedAt === null || now - state.statusCheckedAt > RELAY_TIMING.statusEvery) {
    const status = await client.status();
    const epoch = status.store_epoch ?? null;
    const lost = state.storeEpoch !== null && epoch !== null && epoch !== state.storeEpoch;
    patchRelayState({
      statusCheckedAt: now, storeEpoch: epoch ?? state.storeEpoch, storeKind: status.store_kind ?? null,
      maxBodyBytes: typeof status.limits?.max_body_bytes === 'number' && status.limits.max_body_bytes > 0 ? status.limits.max_body_bytes : state.maxBodyBytes,
      ...(lost ? { inboxSince: 0, officeCheckedAt: null } : {}),
    });
    if (lost) {
      // El relé perdió o recreó su base (§10): lo que creíamos entregado hay que verificarlo de nuevo.
      saveQueue(loadQueue().map(item => { const { relay: _gone, ...rest } = item; void _gone; return rest; }));
    }
    state = loadRelayState();
  }
  await ensureEncKey(client);
  state = loadRelayState();
  if (needOfficeKey && (state.officeCheckedAt === null || now - state.officeCheckedAt > RELAY_TIMING.officeKeyEvery)) {
    try {
      const key = await client.officeKey();
      patchRelayState({ office: key ? { kid: key.kid, enc: key.enc_public_key } : null, officeCheckedAt: now });
    } catch (cause) {
      // Nunca se supo si el PC cifra: no se envía en claro «a ciegas». Si ya se sabía, se usa lo guardado.
      if (state.officeCheckedAt === null || (cause instanceof RelayError && (cause.revoked || cause.needsRelink))) throw cause;
    }
  }
}

/** Publica la clave de cifrado propia si el relé aún no la tiene (alta anterior a 1.1 o clave nueva). */
async function ensureEncKey(client: RelayClient): Promise<void> {
  const { publicKey, kid } = await encIdentity();
  if (loadRelayState().encKid === kid) return;
  try {
    const answer = await client.publishEncKey(b64uEncode(publicKey));
    patchRelayState({ encKid: answer.kid ?? kid });
  } catch (cause) {
    // Un relé 1.0 no tiene esta ruta: no se insiste. Red caída, revocado o en pausa sí detienen la vuelta.
    if (!(cause instanceof RelayError) || cause.retryable || cause.revoked || cause.needsRelink || cause.paused) throw cause;
  }
}

// ---------- Envío ----------

const MAX_BODY_BYTES = 1_048_576;

async function buildContent(exportId: string): Promise<string> {
  const file = await signWorkdays([await getWorkdayExport(exportId)]);
  return signedContent(file as Parameters<typeof signedContent>[0]);
}

async function sendItem(client: RelayClient, item: QueueItem, result: FlushResult, force: boolean): Promise<void> {
  let current = item;
  if (current.relay) {
    if (!force && runtime.now() - current.relay.checkedAt < RELAY_TIMING.verifyEvery) { result.skipped += 1; return; }
    const remote = await client.outbox(item.exportId);
    if (remote?.status === 'acked') { updateItem(item.exportId, () => null); return; }
    if (remote) {
      updateItem(item.exportId, queued => ({ ...queued, relay: { id: remote.id, status: remote.status, sentAt: queued.relay?.sentAt ?? runtime.now(), checkedAt: runtime.now() } }));
      return;
    }
    // 404: el relé no lo tiene (lo olvidó). Se conserva la copia local y se reenvía, igual que la primera vez (§10).
    updateItem(item.exportId, queued => { const { relay: _gone, ...rest } = queued; void _gone; return rest; });
    current = { ...item, relay: undefined };
  }
  if (!EXPORT_ID_PATTERN.test(current.exportId)) {
    throw new RelayError(400, 'bad_request', `El identificador de la jornada (${current.exportId.slice(0, 20)}…) no sirve para el relé.`);
  }
  const content = await buildContent(current.exportId);
  const office = loadRelayState().office;
  let body = content;
  let encrypted = false;
  if (office) {
    body = await sealEnvelope({
      recipientPublic: b64uDecode(office.enc), kid: office.kid, kind: 'workday', exportId: current.exportId, plaintext: utf8(content),
    });
    encrypted = true;
  }
  const bytes = utf8(body).length;
  const limit = Math.min(loadRelayState().maxBodyBytes || MAX_BODY_BYTES, MAX_BODY_BYTES);
  if (bytes > limit) {
    throw new RelayError(
      413, 'payload_too_large',
      `Esta jornada pesa ${Math.ceil(bytes / 1024)} KB y el relé acepta hasta ${Math.floor(limit / 1024)} KB. No se envió por el relé; sigue guardada aquí. Usa Drive («Volver a usar Drive») para enviarla.`,
    );
  }
  let sent: { id: string; status: string };
  try {
    sent = await client.postOutbox({ kind: 'workday', exportId: current.exportId, encrypted, body });
  } catch (cause) {
    // Un sobre cifrado nunca sale igual dos veces (clave efímera nueva): si la primera respuesta se perdió, el
    // relé ya lo tiene y el reenvío da conflicto. Se confirma preguntando por él.
    if (!(encrypted && cause instanceof RelayError && cause.code === 'export_id_conflict')) throw cause;
    const remote = await client.outbox(current.exportId);
    if (!remote) throw cause;
    sent = remote;
  }
  const at = runtime.now();
  patchRelayState({ lastSendAt: new Date(at).toISOString(), lastSendExportId: current.exportId });
  result.uploaded.push(current.fileName);
  if (sent.status === 'acked') updateItem(current.exportId, () => null);
  else updateItem(current.exportId, queued => ({ ...queued, attempts: 0, lastError: undefined, nextAttemptAt: 0, relay: { id: sent.id, status: sent.status, sentAt: at, checkedAt: at } }));
}

function failItem(item: QueueItem, cause: unknown, result: FlushResult): void {
  const error = cause instanceof RelayError ? cause : null;
  const text = relayErrorText(cause);
  const attempts = item.attempts + 1;
  const wait = !error || error.retryable
    ? Math.max(relayBackoffMs(attempts), (error?.retryAfter ?? 0) * 1000)
    : RELAY_TIMING.definitiveRetry;
  result.failed.push({ fileName: item.fileName, error: text });
  updateItem(item.exportId, queued => ({ ...queued, attempts, lastError: text, nextAttemptAt: runtime.now() + wait }));
}

async function flushNow(force: boolean): Promise<FlushResult | null> {
  if (!relayActive()) return null;
  const result: FlushResult = { uploaded: [], failed: [], skipped: 0 };
  const state = loadRelayState();
  const queue = loadQueue();
  if (state.revoked || state.needsRelink || isPaused(state)) { result.skipped = queue.length; return result; }
  const now = runtime.now();
  const due = queue.filter(item => force || item.nextAttemptAt <= now);
  result.skipped = queue.length - due.length;
  if (due.length === 0) return result;
  const client = newClient(state.baseUrl as string, state);
  try {
    await prepare(client, { force, needOfficeKey: true });
  } catch (cause) {
    noteFailure(cause);
    if (!stopsEverything(cause instanceof RelayError ? cause : null)) due.forEach(item => failItem(item, cause, result));
    return result;
  }
  let stopped = false;
  for (const item of due) {
    try {
      await sendItem(client, item, result, force);
    } catch (cause) {
      const error = noteFailure(cause);
      if (stopsEverything(error)) { stopped = true; break; }
      failItem(item, cause, result);
    }
  }
  if (result.failed.length === 0 && !stopped) markOk();
  return result;
}

/** Envía lo pendiente y confirma lo ya enviado. Sin internet o con el relé dormido queda en cola y se reintenta. */
export const relayFlush = (force = false): Promise<FlushResult | null> => exclusive(() => flushNow(force));

// ---------- Bajada ----------

export interface RelayPullResult { applied: number; ignored: number; errors: string[] }

async function applyItem(item: { kind: string; export_id: string; body: string; encrypted: boolean }): Promise<'applied' | 'ignored'> {
  const workerId = getWorkerProfile().id;
  switch (item.kind) {
    case 'agenda': {
      const { agenda } = parseAgenda(item.body);
      // Una agenda de otro trabajador no se aplica a este celular.
      if (agenda.workerId !== workerId) return 'ignored';
      await saveAgenda(agenda, colombiaDay(runtime.now()));
      saveAgendaStatus(null);
      return 'applied';
    }
    case 'config': {
      const setup = parseWorkerSetup(item.body);
      if (setup.worker.id !== workerId) return 'ignored';
      saveMobileBusiness({ name: setup.businessName, phone: setup.businessPhone });
      if (setup.adminEmail) saveAdminEmail(setup.adminEmail);
      return 'applied';
    }
    case 'inventory': {
      // La misma ruta que el inventario de Drive: se aplica y se recuerda su huella para no repetirlo.
      const raw: unknown = JSON.parse(item.body);
      const snapshotId = (raw as { snapshot_id?: unknown } | null)?.snapshot_id;
      const key = contentKey(item.export_id, item.body);
      const same = key === loadSyncState().lastInventoryKey
        && (typeof snapshotId !== 'string' || snapshotId === await currentSnapshotId());
      if (same) return 'ignored';
      const { generatedOn } = await applyInventory(raw);
      patchSyncState({
        lastInventoryName: item.export_id, lastInventoryKey: key, lastInventoryAppliedAt: new Date(runtime.now()).toISOString(),
        lastInventoryGeneratedOn: generatedOn ?? null, lastDownloadAt: new Date(runtime.now()).toISOString(), lastDownloadError: null,
        ...(typeof snapshotId === 'string' ? { lastDownloadSnapshotId: snapshotId } : {}),
      });
      notify('Llegó inventario nuevo del PC.');
      return 'applied';
    }
    case 'notice': {
      const text = item.body.trim().slice(0, 300);
      if (text) notify(text);
      return 'applied';
    }
    default:
      return 'ignored';
  }
}

async function pullNow(force: boolean): Promise<RelayPullResult | null> {
  if (!relayActive()) return null;
  const outcome: RelayPullResult = { applied: 0, ignored: 0, errors: [] };
  const state = loadRelayState();
  if (state.revoked || state.needsRelink || isPaused(state)) return outcome;
  const client = newClient(state.baseUrl as string, state);
  try {
    await prepare(client, { force, needOfficeKey: false });
    for (;;) {
      const since = loadRelayState().inboxSince;
      const page = await client.inbox(since, 50);
      for (const item of page.items) {
        let readable = item;
        if (item.encrypted) {
          try {
            // Sobre cifrado a la clave X25519 de este celular (derivada de la que firma las jornadas).
            const mine = await encIdentity();
            const text = fromUtf8(await openEnvelope(item.body, mine.seed, { kid: mine.kid, kind: item.kind, exportId: item.export_id }));
            readable = { ...item, body: text, encrypted: false };
          } catch {
            // No se pudo abrir (clave distinta o sobre dañado): se avisa y NO se confirma, para que el PC lo vea pendiente.
            outcome.errors.push(`Mensaje cifrado (${item.kind}) que este celular no pudo abrir.`);
            patchRelayState({ inboxSince: Math.max(item.seq, loadRelayState().inboxSince) });
            continue;
          }
        }
        try {
          outcome[await applyItem(readable) === 'applied' ? 'applied' : 'ignored'] += 1;
        } catch (cause) {
          // Una agenda o configuración dañada no bloquea la bandeja: se avisa, se confirma y la anterior sigue vigente.
          const text = cause instanceof Error ? cause.message : String(cause);
          outcome.errors.push(`${item.kind}: ${text}`);
          if (item.kind === 'agenda') saveAgendaStatus(text);
        }
        // Solo se confirma (y se avanza) cuando ya se aplicó o se descartó con motivo; si el ack falla, se repite.
        await client.ack(item.id);
        patchRelayState({ inboxSince: Math.max(item.seq, loadRelayState().inboxSince) });
      }
      if (!page.has_more || page.items.length === 0) {
        patchRelayState({ inboxSince: Math.max(page.next_since ?? 0, loadRelayState().inboxSince) });
        break;
      }
    }
    patchRelayState({ lastPullAt: new Date(runtime.now()).toISOString() });
    markOk();
  } catch (cause) {
    noteFailure(cause);
    outcome.errors.push(relayErrorText(cause));
  }
  return outcome;
}

export const relayPull = (force = false): Promise<RelayPullResult | null> => exclusive(() => pullNow(force));

/** Una vuelta: baja agenda/configuración/avisos y envía lo pendiente. */
export async function relayCycle(force = false): Promise<{ upload: FlushResult | null; pull: RelayPullResult | null }> {
  const pull = await relayPull(force);
  const upload = await relayFlush(force);
  return { upload, pull };
}

// ---------- Vincular, probar, cambiar de transporte ----------

/** Vincula este celular con el relé usando el código de un solo uso del PC. No cambia de transporte hasta lograrlo. */
export async function connectRelay(rawUrl: string, rawCode: string): Promise<{ deviceId: string }> {
  const baseUrl = normalizeRelayUrl(rawUrl);
  const code = normalizeEnrollmentCode(rawCode);
  if (!code) throw new Error('El código de alta tiene 8 letras y números (por ejemplo 7K4M-Q9XD).');
  const previous = loadRelayState();
  const client = newClient(baseUrl, { clockOffset: previous.baseUrl === baseUrl ? previous.clockOffset : 0 });
  let enrolled;
  let mine: Awaited<ReturnType<typeof encIdentity>>;
  try {
    await client.healthz(RELAY_TIMING.coldTimeout);
    const profile = getWorkerProfile();
    mine = await encIdentity();
    enrolled = await client.enroll({ code, name: profile.name?.trim().slice(0, 80) || 'Celular', workerRef: profile.id?.slice(0, 80) || undefined, encPublicKey: b64uEncode(mine.publicKey) });
  } catch (cause) {
    throw new Error(relayErrorText(cause));
  }
  if (enrolled.device_id !== await client.device()) throw new Error('El relé devolvió un identificador distinto al de este celular.');
  if (previous.baseUrl !== baseUrl || previous.deviceId !== enrolled.device_id) {
    // Otro relé: lo «enviado» al anterior no cuenta aquí.
    saveQueue(loadQueue().map(item => { const { relay: _gone, ...rest } = item; void _gone; return rest; }));
  }
  const at = runtime.now();
  clearRelayState();
  patchRelayState({
    active: true, baseUrl, deviceId: enrolled.device_id, clockOffset: client.clockOffset, storeEpoch: enrolled.store_epoch ?? null,
    office: enrolled.office ? { kid: enrolled.office.kid, enc: enrolled.office.enc_public_key } : null,
    officeCheckedAt: at, statusCheckedAt: at, lastOkAt: at, encKid: mine.kid,
  });
  // Lo cerrado antes de vincular (o perdido) también debe salir.
  await enqueueUnconfirmed();
  return { deviceId: enrolled.device_id };
}

/** «Volver a vincular» tras una revocación o un relé que olvidó el celular: misma clave, código nuevo del PC (contrato 1.1). */
export async function relinkRelay(rawCode: string): Promise<{ deviceId: string }> {
  const { baseUrl } = loadRelayState();
  if (!baseUrl) throw new Error('Primero vincula este celular con un relé.');
  return connectRelay(baseUrl, rawCode);
}

/** «Probar conexión»: despierta el relé y hace una petición firmada (comprueba URL, hora y registro del celular). */
export async function testRelayConnection(): Promise<{ ok: boolean; message: string }> {
  const state = loadRelayState();
  if (!state.baseUrl || !state.deviceId) return { ok: false, message: 'Este celular todavía no está vinculado con un relé.' };
  const client = newClient(state.baseUrl, state);
  const started = runtime.now();
  try {
    await client.healthz(RELAY_TIMING.coldTimeout);
    const status = await client.status();
    const epoch = status.store_epoch ?? null;
    patchRelayState({
      lastOkAt: runtime.now(), lastError: null, revoked: false, needsRelink: false, statusCheckedAt: runtime.now(),
      storeKind: status.store_kind ?? null, ...(epoch && state.storeEpoch === null ? { storeEpoch: epoch } : {}),
    });
    const memory = status.store_kind === 'memory' ? ' Aviso: el relé guarda en memoria y olvida todo al reiniciar.' : '';
    return { ok: true, message: `Conexión correcta (${Math.max(1, Math.round((runtime.now() - started) / 100) / 10)} s).${memory}` };
  } catch (cause) {
    noteFailure(cause);
    return { ok: false, message: relayErrorText(cause) };
  }
}

/** Usar el relé (ya vinculado) o volver a Drive. La cola no se toca: nada se pierde ni se borra al cambiar. */
export function setTransport(transport: 'relay' | 'drive'): void {
  if (transport === 'relay') {
    const state = loadRelayState();
    if (!state.baseUrl || !state.deviceId) throw new Error('Primero vincula este celular con el relé.');
    patchRelayState({ active: true });
    void enqueueUnconfirmed().catch(() => undefined);
  } else {
    patchRelayState({ active: false });
  }
}

/** Olvida el relé en este celular (la cola de envío se conserva). */
export function forgetRelay(): void {
  clearRelayState();
}

export const relayIsConfigured = (): boolean => {
  const state = loadRelayState();
  return state.baseUrl !== null && state.deviceId !== null;
};

export { relayActive };
