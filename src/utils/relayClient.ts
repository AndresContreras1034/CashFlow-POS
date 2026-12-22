/**
 * Cliente HTTP del relé (CONTRATO.md). Sin estado propio ni dependencias de la app: la firma, el reloj y el
 * `fetch` se inyectan, así las pruebas lo usan igual contra el servidor real y con los vectores del contrato.
 */
import { b64uDecode, b64uEncode, fromUtf8, randomBytes, sha256, sha256Hex, toHex, utf8 } from './relayCrypto';

export interface RelaySigner {
  /** Clave pública Ed25519 cruda (32 bytes) de este celular: la misma que firma las jornadas. */
  publicKey(): Promise<Uint8Array>;
  /** Firma Ed25519 pura (64 bytes) de los bytes UTF-8 del texto. */
  sign(message: string): Promise<Uint8Array>;
}

/** Códigos de error del contrato más los del lado del cliente (`network`, `timeout`, `bad_response`). */
export class RelayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly serverTime?: number;
  /** Segundos que pidió esperar el servidor (`Retry-After` o `retry_after`). */
  readonly retryAfter?: number;
  constructor(status: number, code: string, message: string, extra: { serverTime?: number; retryAfter?: number } = {}) {
    super(message);
    this.name = 'RelayError';
    this.status = status;
    this.code = code;
    this.serverTime = extra.serverTime;
    this.retryAfter = extra.retryAfter;
  }
  /** 5xx, 429, red y tiempo agotado se reintentan con retroceso; el resto de 4xx es definitivo (§3). */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
  /** Cupo diario del almacén agotado (1.1): es una pausa, no una falla. */
  get paused(): boolean { return this.code === 'quota_exhausted'; }
  /** El PC revocó este celular: se detiene el envío y la cola se conserva. */
  get revoked(): boolean { return this.code === 'device_revoked'; }
  /** El relé perdió el registro del celular: hay que volver a vincular con un código nuevo. */
  get needsRelink(): boolean { return this.code === 'unknown_device'; }
}

// ---------- URL del relé ----------

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Solo `https://` (producción) o `http://` hacia la propia máquina (pruebas). Devuelve la URL sin barra final.
 * Rechaza usuario/contraseña, ruta, parámetros y otros esquemas: la URL se teclea a mano y no debe filtrar ni redirigir.
 */
export function normalizeRelayUrl(raw: string): string {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('La dirección del relé no es válida. Debe verse como https://tu-rele.onrender.com');
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('La dirección del relé debe empezar por https://');
  }
  if (url.username || url.password) throw new Error('La dirección del relé no debe llevar usuario ni contraseña.');
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error('Escribe solo la dirección del relé, sin ruta ni parámetros (por ejemplo https://tu-rele.onrender.com).');
  }
  if (!local && !url.hostname.includes('.')) throw new Error('La dirección del relé no es válida.');
  return url.origin;
}

// ---------- Cadena canónica (§2.1) ----------

const encodeRfc3986 = (text: string): string =>
  Array.from(utf8(text), byte => (/[A-Za-z0-9\-._~]/.test(String.fromCharCode(byte))
    ? String.fromCharCode(byte)
    : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`)).join('');

/** `%HH` → bytes UTF-8; el `+` se deja literal (§2.1). */
const decodePercent = (text: string): string => {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '%' && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(...utf8(text[i]));
    }
  }
  return fromUtf8(Uint8Array.from(bytes));
};

/** Ruta + query canónica: pares decodificados, recodificados, ordenados por clave y valor, unidos con `&`. */
export function canonicalTarget(path: string, rawQuery = ''): string {
  if (!rawQuery) return path;
  const pairs = rawQuery.split('&').filter(part => part !== '').map(part => {
    const at = part.indexOf('=');
    const key = at < 0 ? part : part.slice(0, at);
    const value = at < 0 ? '' : part.slice(at + 1);
    return [encodeRfc3986(decodePercent(key)), encodeRfc3986(decodePercent(value))] as const;
  });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return pairs.length ? `${path}?${pairs.map(([key, value]) => `${key}=${value}`).join('&')}` : path;
}

export const canonicalString = (p: { method: string; target: string; bodySha256: string; ts: string; nonce: string; device: string }): string =>
  ['RELE1', p.method.toUpperCase(), p.target, p.bodySha256, p.ts, p.nonce, p.device].join('\n');

/** id del dispositivo: 16 primeros bytes del SHA-256 de la clave pública cruda, en hex (§2). */
export const deviceIdOf = async (publicKey: Uint8Array): Promise<string> => toHex((await sha256(publicKey)).slice(0, 16));

/** Un código de alta: sin guiones ni espacios, mayúsculas, O→0 e I,L→1 (§7.3). null si no tiene 8 caracteres válidos. */
export function normalizeEnrollmentCode(raw: string): string | null {
  const code = raw.replace(/[-\s]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(code) ? code : null;
}

/** Los ids del contrato son ASCII sin escapes (`^[A-Za-z0-9._:-]{1,100}$`): van tal cual en la ruta que se firma. */
export const EXPORT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const safeSegment = (id: string): string => {
  if (!EXPORT_ID_PATTERN.test(id)) throw new RelayError(400, 'bad_request', 'El identificador no es válido para el relé.');
  return id;
};

// ---------- Cliente ----------

export interface RelayClientOptions {
  baseUrl: string;
  signer: RelaySigner;
  fetch?: typeof fetch;
  /** Hora local en ms (se inyecta en pruebas). */
  now?: () => number;
  /** Diferencia (segundos) entre el reloj del servidor y el local, ya conocida. */
  clockOffset?: number;
  onClockOffset?: (offsetSeconds: number) => void;
  /** Tiempo máximo por petición. Por omisión 30 s (el primer intento tras reposo usa 90 s: `wake`). */
  timeoutMs?: number;
}

export interface RequestOptions {
  query?: Record<string, string | number>;
  /** Cuerpo ya serializado: se firman y se envían exactamente estos bytes. */
  body?: string;
  timeoutMs?: number;
  /** Para `/healthz`. */
  auth?: boolean;
}

export interface OutboxResponse { id: string; seq: number; status: string; duplicate: boolean; created_at: number }
export interface OutboxStatus { id: string; export_id: string; kind: string; status: string; created_at?: number; received_at?: number | null; acked_at?: number | null }
export interface InboxItem { id: string; seq: number; kind: string; export_id: string; encrypted: boolean; body: string; size?: number; sha256?: string; status?: string; created_at?: number }
export interface InboxPage { items: InboxItem[]; next_since: number; has_more: boolean }
export interface RelayStatus { server_time: number; api: string; contract?: string; limits?: { max_body_bytes?: number }; store_kind?: string; store_epoch?: string; store_expires_at?: number | null; device?: { device_id: string; role: string; status: string } }
export interface OfficeKey { device_id: string; enc_public_key: string; kid: string }
export interface EnrollResult { reactivated?: boolean; device_id: string; role: string; status: string; office: OfficeKey | null; store_epoch?: string; server_time?: number;
  /** Contrato 1.2: la invitación dejó el celular activo al instante, con el trabajador que fijó el código. */
  auto_approved?: boolean; worker_ref?: string; worker_name?: string }

export class RelayClient {
  readonly baseUrl: string;
  private readonly signer: RelaySigner;
  private readonly doFetch: typeof fetch;
  private readonly now: () => number;
  private offset: number;
  private readonly onClockOffset?: (offsetSeconds: number) => void;
  private readonly timeoutMs: number;
  private deviceId: string | null = null;

  constructor(options: RelayClientOptions) {
    this.baseUrl = normalizeRelayUrl(options.baseUrl);
    this.signer = options.signer;
    this.doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? Date.now;
    this.offset = options.clockOffset ?? 0;
    this.onClockOffset = options.onClockOffset;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  get clockOffset(): number { return this.offset; }

  async device(): Promise<string> {
    this.deviceId ??= await deviceIdOf(await this.signer.publicKey());
    return this.deviceId;
  }

  /** Hora del servidor según nuestra calibración (segundos). */
  private ts(): number { return Math.floor(this.now() / 1000) + this.offset; }

  /** Una petición firmada. Recalibra el reloj y repite UNA vez ante `clock_skew`; igual ante `nonce_replay`. */
  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    let calibrated = false;
    let replayed = false;
    for (;;) {
      try {
        return await this.once<T>(method, path, options);
      } catch (cause) {
        if (cause instanceof RelayError) {
          if (cause.code === 'clock_skew' && cause.serverTime !== undefined && !calibrated) {
            calibrated = true;
            this.setOffset(cause.serverTime - Math.floor(this.now() / 1000));
            continue;
          }
          if (cause.code === 'nonce_replay' && !replayed) {
            replayed = true;
            continue;
          }
        }
        throw cause;
      }
    }
  }

  private setOffset(offset: number): void {
    this.offset = offset;
    this.onClockOffset?.(offset);
  }

  /** Cada intento usa nonce y hora nuevos (§2.2). */
  private async once<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    const query = options.query
      ? Object.entries(options.query).map(([key, value]) => `${encodeRfc3986(key)}=${encodeRfc3986(String(value))}`).join('&')
      : '';
    const target = canonicalTarget(path, query);
    const headers: Record<string, string> = {};
    const body = options.body;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.auth !== false) {
      const device = await this.device();
      const ts = String(this.ts());
      const nonce = b64uEncode(randomBytes(16));
      const bodySha256 = await sha256Hex(utf8(body ?? ''));
      const signature = await this.signer.sign(canonicalString({ method, target, bodySha256, ts, nonce, device }));
      Object.assign(headers, { 'X-Device': device, 'X-Ts': ts, 'X-Nonce': nonce, 'X-Sig': b64uEncode(signature) });
    }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.doFetch(this.baseUrl + target, { method, headers, body, signal: abort.signal });
      text = await response.text();
    } catch (cause) {
      if (abort.signal.aborted) throw new RelayError(0, 'timeout', 'El relé tardó demasiado en responder.');
      throw new RelayError(0, 'network', `Sin conexión con el relé${cause instanceof Error && cause.message ? ` (${cause.message})` : ''}.`);
    } finally {
      clearTimeout(timer);
    }
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* respuesta que no es JSON: se trata abajo */ }
    if (response.ok) {
      if (json === null || typeof json !== 'object') throw new RelayError(response.status, 'bad_response', 'El relé respondió algo inesperado.');
      return json as T;
    }
    const error = (json as { error?: { code?: unknown; message?: unknown; server_time?: unknown; retry_after?: unknown } } | null)?.error;
    const retryAfter = Number(response.headers?.get?.('Retry-After') ?? error?.retry_after);
    throw new RelayError(
      response.status,
      typeof error?.code === 'string' ? error.code : 'bad_response',
      typeof error?.message === 'string' ? error.message : `El relé respondió ${response.status}.`,
      {
        serverTime: typeof error?.server_time === 'number' ? error.server_time : undefined,
        retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
      },
    );
  }

  // ---- Rutas del contrato ----

  /** Despierta el servicio dormido (§3) y lee su hora. Sin firma. */
  async healthz(timeoutMs = 90_000): Promise<{ ok: boolean; api: string; server_time: number }> {
    const answer = await this.request<{ ok: boolean; api: string; server_time: number }>('GET', '/healthz', { auth: false, timeoutMs });
    if (typeof answer.server_time === 'number') {
      const offset = answer.server_time - Math.floor(this.now() / 1000);
      // Más de la tolerancia (120 s): se calibra ya, sin esperar el primer 401.
      if (Math.abs(offset - this.offset) > 30) this.setOffset(offset);
    }
    return answer;
  }

  status(): Promise<RelayStatus> { return this.request('GET', '/v1/status'); }

  async officeKey(): Promise<OfficeKey | null> {
    try {
      return await this.request<OfficeKey>('GET', '/v1/office-key');
    } catch (cause) {
      if (cause instanceof RelayError && cause.status === 404) return null;
      throw cause;
    }
  }

  /** Alta (§7.4): se firma igual con la clave nueva. Repetirla con el mismo código es seguro. */
  async enroll(input: { code: string; name: string; workerRef?: string; role?: 'mobile' | 'office'; encPublicKey?: string }): Promise<EnrollResult> {
    const publicKey = await this.signer.publicKey();
    const body = JSON.stringify({
      code: input.code, role: input.role ?? 'mobile', name: input.name,
      ...(input.workerRef ? { worker_ref: input.workerRef } : {}),
      public_key: b64uEncode(publicKey),
      ...(input.encPublicKey ? { enc_public_key: input.encPublicKey } : {}),
    });
    return this.request('POST', '/v1/devices', { body, timeoutMs: 90_000 });
  }

  /** Publica o rota la clave de cifrado X25519 de este celular (contrato 1.1, §7.17). */
  publishEncKey(encPublicKey: string): Promise<{ kid: string }> {
    return this.request('PUT', '/v1/devices/self/enc-key', { body: JSON.stringify({ enc_public_key: encPublicKey }) });
  }

  postOutbox(message: { kind: string; exportId: string; encrypted: boolean; body: string }): Promise<OutboxResponse> {
    return this.request('POST', '/v1/outbox', {
      body: JSON.stringify({ kind: message.kind, export_id: message.exportId, encrypted: message.encrypted, body: message.body }),
    });
  }

  /** null = el relé no lo tiene (§7.8): hay que reenviarlo. */
  async outbox(exportId: string): Promise<OutboxStatus | null> {
    try {
      return await this.request<OutboxStatus>('GET', `/v1/outbox/${safeSegment(exportId)}`);
    } catch (cause) {
      if (cause instanceof RelayError && cause.status === 404) return null;
      throw cause;
    }
  }

  inbox(since: number, limit = 50): Promise<InboxPage> {
    return this.request('GET', '/v1/inbox', { query: { since, limit } });
  }

  ack(id: string): Promise<{ id: string; status: string }> {
    return this.request('POST', `/v1/messages/${safeSegment(id)}/ack`, { body: '{}' });
  }
}

export { b64uDecode };
