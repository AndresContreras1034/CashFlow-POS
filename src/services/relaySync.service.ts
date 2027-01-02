import { saveCartDraft, saveSaleAttempt } from '../utils/cartDraft';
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
import { parseInventorySnapshot } from '../utils/mobileWorkday';
import { isOlderInventory } from '../utils/inventoryBase';
import { mentionsExport, parseNotice, rejectionAdvice, type PcNotice } from '../utils/pcRejections';
import { invoke } from '@tauri-apps/api/core';
import { enqueue, loadQueue, pruneSettled, saveQueue, signedContent, type FlushResult, type QueueItem } from '../utils/driveSync';
import { driveOn } from '../utils/transport';
import { parseLinkCode, type LinkCode } from '../utils/linkCode';
import { colombiaDay } from '../utils/liveDay';
import { notify } from '../utils/notifications';
import { saveAgendaStatus } from '../utils/agendaStatus';
import { parseAgenda } from '../utils/agenda';
import { signWorkdays } from '../utils/signedWorkday';
import { saveAdminEmail } from '../utils/workdayFile';
import { getWorkerProfile, hasWorkerProfile, saveMobileBusiness, saveWorkerProfile } from '../utils/workerProfile';
import { parseWorkerSetup } from '../utils/workerSetupFile';
import { b64uDecode, b64uEncode, fromHex, openEnvelope, sealEnvelope, sha256, toHex, utf8, fromUtf8, x25519PublicKey } from '../utils/relayCrypto';
import {
  EXPORT_ID_PATTERN, RelayClient, RelayError, normalizeEnrollmentCode, normalizeRelayUrl, type RelaySigner,
} from '../utils/relayClient';
import {
  clearRelayState, loadRelayState, patchRelayState, relayActive, relayErrorText, type RelayState, type Transport,
} from '../utils/relayState';
import { contentKey, isStaleSnapshot, loadSyncState, patchSyncState, recordSnapshotSeq, snapshotSeqOf, isOtherBase } from '../utils/driveSync';
import { applyInventory, claimWorkerId, currentSnapshotId, getWorkdayExport, saveAgenda, unconfirmedWorkdays, workerSwitchBlocker } from './mobileApp.service';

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
  /** Con el PC apagado las jornadas se acumulan: a las que llevan rato se les pregunta mucho menos. */
  verifyOldEvery: 10 * 60_000,
  oldAfter: 5 * 60_000,
  /** El PC suele estar apagado: pasada una hora, se pregunta cada media hora. */
  verifyStaleEvery: 30 * 60_000,
  staleAfter: 60 * 60_000,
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

/**
 * El relé confirmó (o no puede llevar) este envío. Si Drive también participa y aún no lo tiene, la copia se queda
 * marcada hasta que Drive termine; si no, se borra.
 */
const settleRelay = (exportId: string): void => {
  const dual = driveOn();
  updateItem(exportId, item => (dual && !item.driveDone
    ? { ...item, relay: undefined, relayDone: true, attempts: 0, lastError: undefined, nextAttemptAt: 0 }
    : null));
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
    const age = runtime.now() - current.relay.sentAt;
    const every = age < RELAY_TIMING.oldAfter ? RELAY_TIMING.verifyEvery
      : age < RELAY_TIMING.staleAfter ? RELAY_TIMING.verifyOldEvery : RELAY_TIMING.verifyStaleEvery;
    if (!force && runtime.now() - current.relay.checkedAt < every) { result.skipped += 1; return; }
    const remote = await client.outbox(item.exportId);
    if (remote?.status === 'acked') { settleRelay(item.exportId); return; }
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
    patchRelayState({ oversized: { exportId: current.exportId, bytes, limit } });
    // Con Drive también activo, Drive la lleva: el relé la da por «no aplicable» y la copia espera a Drive.
    if (driveOn() && !current.driveDone) { settleRelay(current.exportId); return; }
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
  if (sent.status === 'acked') settleRelay(current.exportId);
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
  pruneSettled({ drive: driveOn(), relay: true });
  if (state.oversized && !loadQueue().some(item => item.exportId === state.oversized?.exportId)) patchRelayState({ oversized: null });
  const queue = loadQueue();
  if (state.revoked || state.needsRelink || isPaused(state)) { result.skipped = queue.length; return result; }
  const now = runtime.now();
  const due = queue.filter(item => !item.relayDone && (force || item.nextAttemptAt <= now));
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
  const big = loadRelayState().oversized;
  if (big && !loadQueue().some(item => item.exportId === big.exportId)) patchRelayState({ oversized: null });
  return result;
}

/** Envía lo pendiente y confirma lo ya enviado. Sin internet o con el relé dormido queda en cola y se reintenta. */
export const relayFlush = (force = false): Promise<FlushResult | null> => exclusive(() => flushNow(force));

// ---------- Bajada ----------

export interface RelayPullResult { applied: number; ignored: number; errors: string[] }

const INVENTORY_ATTEMPTS = 3;
const inventoryFailures = new Map<string, number>();
const countFailure = (id: string): number => {
  const next = (inventoryFailures.get(id) ?? 0) + 1;
  inventoryFailures.set(id, next);
  return next;
};
function isReadableInventory(body: string): boolean {
  try {
    parseInventorySnapshot(JSON.parse(body));
    return true;
  } catch {
    return false;
  }
}

/**
 * El PC rechazó una jornada: se le muestra al vendedor, queda en la lista de rechazos (no como entregada) y sale
 * de la cola (el relé descarta un reenvío con el mismo identificador).
 */
async function noteRejection(body: string, notice: PcNotice): Promise<void> {
  const hits = (await unconfirmedWorkdays()).filter(workday => notice.exportIds.includes(workday.export_id)
    || mentionsExport(body, workday.export_id));
  if (hits.length === 0) {
    notify(`El PC rechazó una jornada: ${notice.reason}`, 'warn');
    return;
  }
  const ids = new Set(hits.map(workday => workday.export_id));
  const state = loadSyncState();
  const times = { ...state.rejectionTimes };
  for (const id of ids) times[id] = (times[id] ?? 0) + 1;
  patchSyncState({
    rejections: [
      ...state.rejections.filter(entry => !ids.has(entry.exportId)),
      ...hits.map(workday => ({
        exportId: workday.export_id, day: workday.shift.opened_at.slice(0, 10), reason: notice.reason,
        advice: rejectionAdvice(notice.reason), source: 'relay' as const,
      })),
    ],
    rejectionTimes: times,
  });
  saveQueue(loadQueue().filter(queued => !ids.has(queued.exportId)));
  notify(`El PC rechazó tu jornada del ${hits[0].shift.opened_at.slice(0, 10)}: no quedó registrada. Motivo: ${notice.reason}`, 'warn');
}

async function applyItem(item: { kind: string; export_id: string; body: string; encrypted: boolean }): Promise<'applied' | 'ignored'> {
  const workerId = getWorkerProfile().id;
  switch (item.kind) {
    case 'agenda': {
      const { agenda, skipped, trimmed } = parseAgenda(item.body);
      // Una agenda de otro trabajador no se aplica a este celular.
      if (agenda.workerId !== workerId) return 'ignored';
      await saveAgenda(agenda, colombiaDay(runtime.now()), { skipped, trimmed });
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
      // H-08: el PC numera los inventarios; uno menor o igual al ya aplicado (por el relé o por Drive) no pisa al nuevo.
      const seq = snapshotSeqOf(raw);
      if (!isOtherBase(raw, loadSyncState().lastBaseId)
        && isStaleSnapshot(seq, loadSyncState().lastSnapshotSeq) && await currentSnapshotId() !== undefined) return 'ignored';
      const same = key === loadSyncState().lastInventoryKey
        && (typeof snapshotId !== 'string' || snapshotId === await currentSnapshotId());
      if (same) return 'ignored';
      let applied: Awaited<ReturnType<typeof applyInventory>>;
      try {
        applied = await applyInventory(raw);
      } catch (cause) {
        if (isOlderInventory(cause)) return 'ignored';
        throw cause;
      }
      const { generatedOn, received, updated } = applied;
      recordSnapshotSeq('relay', raw);
      patchSyncState({
        lastInventoryName: item.export_id, lastInventoryKey: key, lastInventoryAppliedAt: new Date(runtime.now()).toISOString(),
        lastInventoryGeneratedOn: generatedOn ?? null, lastInventoryProducts: received ?? updated ?? null, lastDownloadAt: new Date(runtime.now()).toISOString(), lastDownloadError: null,
        ...(typeof snapshotId === 'string' ? { lastDownloadSnapshotId: snapshotId } : {}),
      });
      notify('Llegó inventario nuevo del PC.');
      return 'applied';
    }
    case 'notice': {
      const notice = parseNotice(item.body);
      if (!notice) return 'applied';
      if (notice.rejection) await noteRejection(item.body, notice);
      else notify(notice.text);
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
          // Un inventario bueno que no se pudo guardar (base ocupada, app a medias) no se confirma: se vuelve a
          // pedir. Tras varios intentos se confirma para no bloquear la bandeja; uno dañado se confirma ya.
          if (item.kind === 'inventory' && isReadableInventory(readable.body) && countFailure(item.id) < INVENTORY_ATTEMPTS) return outcome;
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

type Enrolled = Awaited<ReturnType<RelayClient['enroll']>>;
type EncIdentity = Awaited<ReturnType<typeof encIdentity>>;

/** Guarda el alta: estado nuevo del relé y todo lo cerrado antes de vincular vuelve a la cola. */
async function persistLink(
  client: RelayClient, baseUrl: string, enrolled: Enrolled, mine: EncIdentity, previous: RelayState,
  extra: Partial<RelayState> = {},
): Promise<void> {
  if (previous.baseUrl !== baseUrl || previous.deviceId !== enrolled.device_id) {
    // Otro relé: lo «enviado» al anterior no cuenta aquí.
    saveQueue(loadQueue().map(item => { const { relay: _gone, relayDone: _done, ...rest } = item; void _gone; void _done; return rest; }));
  }
  const at = runtime.now();
  const transport: Transport = previous.baseUrl === baseUrl ? previous.transport : 'both';
  clearRelayState();
  patchRelayState({
    transport, baseUrl, deviceId: enrolled.device_id, clockOffset: client.clockOffset, storeEpoch: enrolled.store_epoch ?? null,
    office: enrolled.office ? { kid: enrolled.office.kid, enc: enrolled.office.enc_public_key } : null,
    officeCheckedAt: at, statusCheckedAt: at, lastOkAt: at, encKid: mine.kid, ...extra,
  });
  // Lo cerrado antes de vincular (o perdido) también debe salir.
  await enqueueUnconfirmed();
}

/** Vincula este celular con el relé usando el código de un solo uso del PC. Queda en el transporte «ambos» (Drive + relé). */
export async function connectRelay(rawUrl: string, rawCode: string): Promise<{ deviceId: string }> {
  const baseUrl = normalizeRelayUrl(rawUrl);
  const code = normalizeEnrollmentCode(rawCode);
  if (!code) throw new Error('El código de alta tiene 8 letras y números (por ejemplo 7K4M-Q9XD).');
  const previous = loadRelayState();
  const client = newClient(baseUrl, { clockOffset: previous.baseUrl === baseUrl ? previous.clockOffset : 0 });
  let enrolled: Enrolled;
  let mine: EncIdentity;
  try {
    await client.healthz(RELAY_TIMING.coldTimeout);
    const profile = getWorkerProfile();
    mine = await encIdentity();
    enrolled = await client.enroll({ code, name: profile.name?.trim().slice(0, 80) || 'Celular', workerRef: profile.id?.slice(0, 80) || undefined, encPublicKey: b64uEncode(mine.publicKey) });
  } catch (cause) {
    throw new Error(relayErrorText(cause));
  }
  if (enrolled.device_id !== await client.device()) throw new Error('El relé devolvió un identificador distinto al de este celular.');
  await persistLink(client, baseUrl, enrolled, mine, previous);
  return { deviceId: enrolled.device_id };
}

// ---------- Vincular con el código de vinculación (contrato 1.2) ----------

/** Falta una confirmación del usuario antes de vincular (otro relé o otro trabajador en este celular). */
export class LinkNeedsConfirmation extends Error {
  readonly kind: 'other_relay' | 'other_worker';
  constructor(kind: 'other_relay' | 'other_worker', message: string) {
    super(message);
    this.name = 'LinkNeedsConfirmation';
    this.kind = kind;
  }
}

export interface LinkResult {
  deviceId: string;
  /** El relé dejó el celular activo al instante (invitación con aprobación automática). */
  autoApproved: boolean;
  /** Trabajador asignado a este celular (el que fijó el código); null si el código no lo trae. */
  workerRef: string | null;
  workerName: string | null;
}

const sameName = (value: string): string =>
  value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-CO').trim().replace(/\s+/g, ' ');

/** Mensajes al vincular: aquí no se reintenta solo, así que dicen qué hacer. */
function linkErrorText(cause: unknown): string {
  if (cause instanceof RelayError) {
    if (cause.code === 'network') return 'Sin internet o el relé no responde. Revisa tu señal y toca «Vincular» otra vez; tu código se conserva.';
    if (cause.code === 'timeout' || cause.status >= 500) return 'El relé tardó demasiado: puede estar despertando (hasta 1 minuto). Espera un momento y toca «Vincular» otra vez.';
  }
  return relayErrorText(cause);
}

const hostOf = (url: string): string => url.replace(/^https?:\/\//, '');

/** El trabajador que fijó el código pasa a ser el dueño del celular (login automático). */
async function assignWorker(ref: string, name: string): Promise<void> {
  const current = getWorkerProfile();
  if (hasWorkerProfile() && current.id === ref) {
    if (name && current.name !== name) saveWorkerProfile(ref, name);
    return;
  }
  await claimWorkerId(ref);
  saveWorkerProfile(ref, name || current.name || ref);
  // El pedido a medias era del trabajador anterior.
  saveCartDraft({ cart: [], customer: null });
  saveSaleAttempt(null);
}

async function linkNow(raw: string, options: { confirmOtherRelay?: boolean; confirmOtherWorker?: boolean }): Promise<LinkResult> {
  const link: LinkCode = parseLinkCode(raw);
  const previous = loadRelayState();
  const linkedBefore = previous.baseUrl !== null && previous.deviceId !== null;
  if (linkedBefore && previous.baseUrl !== link.url && !options.confirmOtherRelay) {
    throw new LinkNeedsConfirmation(
      'other_relay',
      `Este código es de otro relé (${hostOf(link.url)}); hoy este celular usa ${hostOf(previous.baseUrl as string)}. Si cambias, lo ya enviado al anterior se vuelve a verificar y lo pendiente se conserva. ¿Quieres cambiar?`,
    );
  }
  const profile = getWorkerProfile();
  if (hasWorkerProfile() && link.workerName && sameName(profile.name) !== sameName(link.workerName)) {
    if (!options.confirmOtherWorker) {
      throw new LinkNeedsConfirmation(
        'other_worker',
        `Este celular está asignado a ${profile.name}, y el código es de ${link.workerName}. ¿Quieres asignarlo a ${link.workerName}?`,
      );
    }
    // Las colas no se mezclan: con ventas sin enviar del trabajador actual, no se cambia.
    const blocker = await workerSwitchBlocker();
    if (blocker) {
      throw new Error(`Este celular tiene ventas sin enviar de ${profile.name}. Envíalas primero (con su propio código de vinculación) y luego cambia de trabajador.`);
    }
  }
  const client = newClient(link.url, { clockOffset: previous.baseUrl === link.url ? previous.clockOffset : 0 });
  let enrolled: Enrolled;
  let mine: EncIdentity;
  try {
    await client.healthz(RELAY_TIMING.coldTimeout);
    mine = await encIdentity();
    // El trabajador lo fija el código: no se manda `worker_ref` (si no coincidiera, el relé responde `worker_ref_mismatch`).
    enrolled = await client.enroll({ code: link.code, name: link.workerName || profile.name?.trim().slice(0, 80) || 'Celular', encPublicKey: b64uEncode(mine.publicKey) });
  } catch (cause) {
    throw new Error(linkErrorText(cause));
  }
  if (enrolled.device_id !== await client.device()) throw new Error('El relé devolvió un identificador distinto al de este celular.');
  const workerRef = typeof enrolled.worker_ref === 'string' && enrolled.worker_ref ? enrolled.worker_ref : null;
  const workerName = (typeof enrolled.worker_name === 'string' && enrolled.worker_name ? enrolled.worker_name : link.workerName) || null;
  await persistLink(client, link.url, enrolled, mine, previous, { workerRef, workerName });
  const autoApproved = enrolled.auto_approved === true;
  if (workerRef) {
    try {
      await assignWorker(workerRef, workerName ?? '');
    } catch (cause) {
      throw new Error(`El celular quedó vinculado al relé, pero no se pudo asignar al trabajador: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  } else if (!hasWorkerProfile()) {
    throw new Error('El celular quedó vinculado, pero este código no dice qué trabajador eres. Pide al administrador una invitación (con tu nombre) y pégala aquí.');
  }
  return { deviceId: enrolled.device_id, autoApproved, workerRef, workerName };
}

let linking: Promise<LinkResult> | null = null;

/**
 * Vincular pegando el código de vinculación. Un doble toque no lanza dos altas: el segundo recibe el mismo resultado.
 * Repetir con el mismo celular y el mismo código es idempotente en el relé (reinstalación, respuesta perdida).
 */
export function linkFromCode(raw: string, options: { confirmOtherRelay?: boolean; confirmOtherWorker?: boolean } = {}): Promise<LinkResult> {
  if (linking) return linking;
  const run = exclusive(() => linkNow(raw, options)).finally(() => { if (linking === run) linking = null; });
  linking = run;
  return run;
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

/** Elegir por dónde viaja la información. La cola no se toca: nada se pierde ni se borra al cambiar. */
export function setTransport(transport: Transport): void {
  if (transport !== 'drive') {
    const state = loadRelayState();
    if (!state.baseUrl || !state.deviceId) throw new Error('Primero vincula este celular con el relé.');
    patchRelayState({ transport });
    void enqueueUnconfirmed().catch(() => undefined);
  } else {
    patchRelayState({ transport: 'drive' });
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
