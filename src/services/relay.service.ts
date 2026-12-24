import { invoke } from '@tauri-apps/api/core';

/** Transporte de sincronización con los celulares. Drive es el predeterminado. */
export type TransportMode = 'drive' | 'relay' | 'both';

/** `info` es una novedad (p. ej. un celular que se vinculó solo), no un problema. */
export type RelayAlertLevel = 'critical' | 'warning' | 'info';

export interface RelayAlert {
  code: string;
  level: RelayAlertLevel;
  /** Corto, para el encabezado. */
  title: string;
  /** Qué pasó y qué hacer. */
  message: string;
}

export interface RelayStatus {
  mode: TransportMode;
  url: string | null;
  /** Dirección que se ofrece ya escrita mientras no haya una guardada. */
  defaultUrl: string;
  /** Este PC ya está registrado en el relé. Las claves nunca llegan a la pantalla. */
  enrolled: boolean;
  deviceId: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  pollsToday: number;
  pollCap: number;
  storeKind: string | null;
  storeEpoch: string | null;
  storeExpiresAt: number | null;
  /** Huella del relé registrado (id del PC · época del almacén): el dueño comprueba que es el suyo. */
  fingerprint?: string | null;
  alerts: RelayAlert[];
  /** Pendiente de backend: aún no lo entrega `relay_status`. Si llega, la pantalla «Estado de sincronización» lo usa. */
  storageUsedRatio?: number | null;
  storageBytes?: number | null;
}

export interface RelayTest {
  reachable: boolean;
  millis: number;
  clockDiffSeconds: number | null;
  enrolled: boolean;
  storeKind: string | null;
  message: string;
}

/** Se muestra una sola vez; no se guarda. */
export interface IssuedCode {
  code: string;
  /** Segundos Unix. */
  expiresAt: number;
  ttlSeconds: number;
}

export interface RelayPhone {
  deviceId: string;
  name: string;
  workerRef: string | null;
  status: string;
  lastSeenAt: number | null;
  encrypted: boolean;
}

/** Código de vinculación de un trabajador: se muestra UNA vez y no se guarda. */
export interface CreatedInvitation {
  id: string | null;
  /** `CFP1.…`: lo que se pega en el celular. */
  linkCode: string;
  /** Código corto, por si se dicta junto a la dirección del relé. */
  code: string;
  workerId: string;
  workerName: string;
  /** Segundos Unix. */
  expiresAt: number;
  /** Sin caducidad (`expiresAt` es solo relleno). */
  noExpiry?: boolean;
  maxUses: number;
}

export interface RelayInvitation {
  id: string;
  workerId: string | null;
  workerName: string | null;
  /** Enmascarado: no sirve para vincular. */
  codeMasked: string | null;
  expiresAt: number;
  noExpiry?: boolean;
  maxUses: number;
  uses: number;
}

/** El relé publicado de este negocio (se puede cambiar en Ajustes). */
export const DEFAULT_RELAY_URL = 'https://rele.toonkirby01.workers.dev';
export const DEFAULT_INVITATION_DAYS = 7;
export const DEFAULT_INVITATION_USES = 3;

export const getRelayStatus = (): Promise<RelayStatus> => invoke('relay_status');
export const saveRelayUrl = (url: string): Promise<RelayStatus> => invoke('relay_save_url', { url });
export const testRelay = (url: string | null): Promise<RelayTest> => invoke('relay_test', { url });
export const enrollRelay = (url: string, bootstrapCode: string): Promise<RelayStatus> =>
  invoke('relay_enroll', { url, bootstrapCode });
export const setTransportMode = (mode: TransportMode): Promise<RelayStatus> => invoke('relay_set_mode', { mode });
export const issueRelayCode = (label: string | null, ttlSeconds: number | null): Promise<IssuedCode> =>
  invoke('relay_issue_code', { label, ttlSeconds });
export const getRelayPhones = (): Promise<RelayPhone[]> => invoke('relay_phones');
export const revokeRelayPhone = (deviceId: string): Promise<RelayPhone[]> => invoke('relay_revoke_phone', { deviceId });
export const rotateRelayKeys = (): Promise<RelayStatus> => invoke('relay_rotate_keys');
export const dismissRelayEpochAlert = (): Promise<RelayStatus> => invoke('relay_dismiss_epoch_alert');
export const createInvitation = (workerId: string, ttlDays: number | null = DEFAULT_INVITATION_DAYS, maxUses: number | null = DEFAULT_INVITATION_USES): Promise<CreatedInvitation> =>
  invoke('relay_create_invitation', { workerId, ttlDays, maxUses });
export const listInvitations = (): Promise<RelayInvitation[]> => invoke('relay_list_invitations');
export const revokeInvitation = (id: string): Promise<RelayInvitation[]> => invoke('relay_revoke_invitation', { id });
export const dismissJoinedPhones = (): Promise<RelayStatus> => invoke('relay_dismiss_joined');
export const clearRelay = (): Promise<RelayStatus> => invoke('relay_clear');

export const TRANSPORT_LABELS: Record<TransportMode, string> = {
  drive: 'Google Drive',
  relay: 'Relé en internet',
  both: 'Ambos (Drive y relé)',
};

/** Solo HTTPS (el relé recibe firmas de este PC). Sin barra final ni espacios. */
export function validateRelayUrl(raw: string): string | null {
  const url = raw.trim();
  if (url === '') return 'Escribe la dirección del relé.';
  if (!url.startsWith('https://')) return 'La dirección del relé debe empezar por https://';
  if (/\s/.test(url)) return 'La dirección no puede llevar espacios.';
  if (url.endsWith('/')) return 'Quita la barra (/) del final de la dirección.';
  try {
    const parsed = new URL(url);
    if (parsed.username !== '' || parsed.password !== '') return 'La dirección no debe llevar usuario ni clave.';
    if (!parsed.hostname.includes('.')) return 'La dirección no parece un servidor de internet.';
  } catch {
    return 'La dirección no es válida.';
  }
  return null;
}

/** «Llevas 2016 de 2880 sondeos hoy (70 %)». */
export function describeQuota(status: Pick<RelayStatus, 'pollsToday' | 'pollCap'>): string {
  const percent = status.pollCap > 0 ? Math.floor((status.pollsToday * 100) / status.pollCap) : 0;
  return `${status.pollsToday} de ${status.pollCap} sondeos hoy (${percent} %)`;
}

/** Fecha en que caduca la base del relé, o null si no caduca. */
export function describeExpiry(status: Pick<RelayStatus, 'storeExpiresAt'>, now: Date = new Date()): string | null {
  if (status.storeExpiresAt == null) return null;
  const days = Math.floor((status.storeExpiresAt * 1000 - now.getTime()) / 86_400_000);
  const date = new Date(status.storeExpiresAt * 1000).toLocaleDateString('es-CO', { dateStyle: 'medium' });
  return days < 0 ? `Caducó el ${date}` : `Caduca el ${date} (en ${days} día(s))`;
}

const LEVEL_ORDER: Record<RelayAlertLevel, number> = { critical: 0, warning: 1, info: 2 };

/** Las alertas rojas primero, las novedades al final (el orden entre iguales se conserva). */
export const sortAlerts = (alerts: RelayAlert[]): RelayAlert[] =>
  [...alerts].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);

/** La alerta más importante que no es una simple novedad (la que pinta el encabezado). */
export const topProblem = (alerts: RelayAlert[]): RelayAlert | null =>
  sortAlerts(alerts).find(alert => alert.level !== 'info') ?? null;

/** Código `7K4M-Q9XD` → minutos que le quedan. */
export function minutesLeft(code: Pick<IssuedCode, 'expiresAt'>, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((code.expiresAt * 1000 - now.getTime()) / 60_000));
}

/** «Caduca en 6 d 4 h», «caduca en 3 h», «caducó». */
export function describeInvitationExpiry(expiresAt: number, now: Date = new Date(), noExpiry = false): string {
  // 9999-12-31: el relé usa esa fecha de relleno cuando no caduca.
  if (noExpiry || expiresAt >= 253_402_300_799) return 'No caduca (se puede revocar)';
  const seconds = expiresAt - Math.floor(now.getTime() / 1000);
  if (seconds <= 0) return 'Caducó';
  const hours = Math.floor(seconds / 3600);
  if (hours >= 24) return `Caduca en ${Math.floor(hours / 24)} d ${hours % 24} h`;
  if (hours >= 1) return `Caduca en ${hours} h`;
  return `Caduca en ${Math.max(1, Math.ceil(seconds / 60))} min`;
}

/** ¿El texto pegado parece un código de vinculación? (`CFP1.` + base64url). */
export const looksLikeLinkCode = (text: string): boolean => /^CFP1\.[A-Za-z0-9_-]{16,}$/.test(text.trim());
