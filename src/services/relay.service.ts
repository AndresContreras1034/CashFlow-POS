import { invoke } from '@tauri-apps/api/core';

/** Transporte de sincronización con los celulares. Drive es el predeterminado. */
export type TransportMode = 'drive' | 'relay' | 'both';

export type RelayAlertLevel = 'critical' | 'warning';

export interface RelayAlert {
  code: string;
  level: RelayAlertLevel;
  message: string;
}

export interface RelayStatus {
  mode: TransportMode;
  url: string | null;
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
  alerts: RelayAlert[];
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
export const clearRelay = (): Promise<RelayStatus> => invoke('relay_clear');

export const TRANSPORT_LABELS: Record<TransportMode, string> = {
  drive: 'Google Drive',
  relay: 'Relé en internet',
  both: 'Drive y relé a la vez',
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

/** Las alertas rojas primero. */
export const sortAlerts = (alerts: RelayAlert[]): RelayAlert[] =>
  [...alerts].sort((a, b) => Number(b.level === 'critical') - Number(a.level === 'critical'));

/** Código `7K4M-Q9XD` → minutos que le quedan. */
export function minutesLeft(code: Pick<IssuedCode, 'expiresAt'>, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((code.expiresAt * 1000 - now.getTime()) / 60_000));
}
