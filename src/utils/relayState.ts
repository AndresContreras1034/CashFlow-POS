/**
 * Estado del transporte «relé» en este celular. Aparte del de Drive (`cashflow.mobile.syncState`): Drive sigue
 * siendo el predeterminado y no se toca. No guarda claves: la privada vive en Rust (`no_backup`).
 */
import { readStored, removeStored, writeStored } from './mobileStorage';
import { RelayError } from './relayClient';

export const RELAY_STATE_KEY = 'cashflow.mobile.relayState';
export const RELAY_STATE_CHANGED = 'cashflow:relaystate';

/** Por dónde viaja la información: «both» (predeterminado) = Drive y relé a la vez. */
export type Transport = 'both' | 'drive' | 'relay';

export interface RelayState {
  /** Transporte elegido. Con «both» se envía y se recibe por los dos (idempotente por export_id). */
  transport: Transport;
  baseUrl: string | null;
  /** Id del celular en el relé; null mientras no haya alta. */
  deviceId: string | null;
  /** El PC revocó este celular: no se envía nada, la cola se conserva. */
  revoked: boolean;
  /** El relé olvidó este celular (`unknown_device`): hay que vincular de nuevo con un código nuevo. */
  needsRelink: boolean;
  /** Segundos: hora del servidor − hora local. */
  clockOffset: number;
  storeEpoch: string | null;
  storeKind: string | null;
  /** Hasta qué `seq` de la bandeja de entrada ya se aplicó y confirmó. */
  inboxSince: number;
  /** Clave de cifrado del PC, si la publicó (§7.5). `enc` en base64url. */
  office: { kid: string; enc: string } | null;
  officeCheckedAt: number | null;
  statusCheckedAt: number | null;
  /** Última respuesta buena del relé (ms). Si pasó mucho, el servicio pudo dormirse. */
  lastOkAt: number | null;
  lastSendAt: string | null;
  lastSendExportId: string | null;
  lastPullAt: string | null;
  lastError: string | null;
  /** Hora (ms) hasta la que el relé está en pausa por cupo diario (1.1); 0 = sin pausa. */
  pausedUntil: number;
  /** Tope de `body` que informa el relé (`limits.max_body_bytes`). */
  maxBodyBytes: number;
  /** `kid` de la clave de cifrado de este celular ya publicada en el relé. */
  encKid: string | null;
  /** Trabajador que fijó el código de vinculación (contrato 1.2); null si el alta fue con un código sencillo. */
  workerRef: string | null;
  workerName: string | null;
  /** Una jornada pesa más que el tope del relé: no sale por él (queda por Drive o en el celular). */
  oversized: { exportId: string; bytes: number; limit: number } | null;
}

const EMPTY: RelayState = {
  transport: 'both', baseUrl: null, deviceId: null, revoked: false, needsRelink: false, clockOffset: 0,
  storeEpoch: null, storeKind: null, inboxSince: 0, office: null, officeCheckedAt: null, statusCheckedAt: null,
  lastOkAt: null, lastSendAt: null, lastSendExportId: null, lastPullAt: null, lastError: null, pausedUntil: 0, maxBodyBytes: 1_048_576, encKid: null,
  workerRef: null, workerName: null, oversized: null,
};

export const loadRelayState = (): RelayState => {
  const stored = readStored<Partial<RelayState> & { active?: boolean }>(RELAY_STATE_KEY) ?? {};
  const { active, ...rest } = stored;
  // Estados guardados antes de 1.2 solo conocían «active»: true = solo relé; el resto pasa al valor predeterminado (ambos).
  const transport: Transport = rest.transport ?? (active === true ? 'relay' : 'both');
  return { ...EMPTY, ...rest, transport };
};

export const patchRelayState = (patch: Partial<RelayState>): RelayState => {
  const state = { ...loadRelayState(), ...patch };
  writeStored(RELAY_STATE_KEY, state);
  globalThis.dispatchEvent?.(new Event(RELAY_STATE_CHANGED));
  return state;
};

export const clearRelayState = (): void => {
  removeStored(RELAY_STATE_KEY);
  globalThis.dispatchEvent?.(new Event(RELAY_STATE_CHANGED));
};

/** Este celular ya tiene alta en un relé (sin importar qué transporte se use). */
export const relayLinked = (): boolean => {
  const state = loadRelayState();
  return state.baseUrl !== null && state.deviceId !== null;
};

/** El relé participa: vinculado y el transporte no es «solo Drive». El envío y la bajada van también por él. */
export const relayActive = (): boolean => relayLinked() && loadRelayState().transport !== 'drive';

/** Texto en español para el vendedor; nunca incluye datos de venta ni claves. */
export function relayErrorText(cause: unknown): string {
  if (!(cause instanceof RelayError)) return cause instanceof Error ? cause.message : String(cause);
  switch (cause.code) {
    case 'network': return 'Sin internet o el relé no responde. Se reintentará solo.';
    case 'timeout': return 'El relé tardó demasiado (puede estar despertando). Se reintentará solo.';
    case 'code_invalid': return 'El código de vinculación no es correcto. Pide uno nuevo al administrador.';
    case 'code_used': return 'Ese código ya se usó el máximo de veces (agotado). Pide uno nuevo al administrador.';
    case 'code_revoked': return 'El administrador anuló ese código de vinculación. Pide uno nuevo.';
    case 'code_expired': return 'El código caducó. Pide uno nuevo al administrador.';
    case 'device_limit': return 'Ese trabajador ya tiene el máximo de celulares vinculados (3). Pide al administrador que desactive uno que ya no uses.';
    case 'worker_ref_mismatch': return 'Este celular ya está vinculado a otro trabajador. Pide al administrador que lo desactive antes de usar este código.';
    case 'enrollment_locked': return 'Demasiados intentos fallidos. Espera unos minutos y pide un código nuevo.';
    case 'device_exists': return 'Este celular ya está vinculado y activo en el relé; no hace falta otro código.';
    case 'device_revoked': return 'El administrador desactivó este celular en el relé. Lo pendiente sigue guardado aquí.';
    case 'unknown_device': return 'El relé ya no reconoce este celular. Vincúlalo de nuevo con un código nuevo; lo pendiente se conserva.';
    case 'rate_limited': case 'daily_quota': return 'El relé pidió esperar un momento (límite de envíos). Se reintentará solo.';
    case 'payload_too_large': return cause.message || 'El envío es demasiado grande para el relé.';
    case 'quota_exhausted': return 'El relé está en pausa por su cupo diario; se reanuda solo.';
    case 'store_unavailable': case 'internal': return 'El relé tiene un problema temporal. Se reintentará solo.';
    case 'clock_skew': return 'La hora de este celular no coincide con la del relé. Revisa fecha y hora automáticas.';
    case 'bad_signature': return 'El relé no aceptó la firma de este celular.';
    case 'export_id_conflict': return 'El relé ya tiene un envío con ese identificador y contenido distinto. Avisa al administrador.';
    default: return cause.message || `El relé respondió ${cause.status}.`;
  }
}

/** «19:00» hora de Colombia para el aviso de pausa. */
export const colombiaClock = (ms: number): string =>
  new Date(ms - 5 * 3_600_000).toISOString().slice(11, 16);

export type RelayTone = 'ok' | 'warn' | 'bad' | 'busy';

/** Un renglón para el punto de sincronización. */
export function relayStatusLine(
  state: RelayState, { online, busy, pending, now = Date.now() }: { online: boolean; busy: boolean; pending: number; now?: number },
): { tone: RelayTone; text: string } {
  const queued = pending > 0 ? ` · ${pending} por enviar` : '';
  if (state.pausedUntil > now) return { tone: 'warn', text: `Relé en pausa por cupo diario${queued}` };
  if (state.revoked) return { tone: 'bad', text: `Celular desactivado en el relé${queued}` };
  if (state.needsRelink) return { tone: 'bad', text: `Hay que vincular con el relé de nuevo${queued}` };
  if (!online) return { tone: 'bad', text: `Sin internet${queued}` };
  if (busy) return { tone: 'busy', text: 'Sincronizando…' };
  if (state.lastError) return { tone: 'bad', text: `Relé: sin sincronizar${queued}` };
  if (!state.lastOkAt) return { tone: 'warn', text: `Relé: sin probar${queued}` };
  if (pending > 0) return { tone: 'warn', text: `Relé · sincronizado${queued}` };
  return { tone: now - state.lastOkAt > 15 * 60_000 ? 'warn' : 'ok', text: 'Relé · sincronizado' };
}
