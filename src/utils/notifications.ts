import { invoke, isTauri } from '@tauri-apps/api/core';

/** Avisos del celular: quedan guardados en el dispositivo y cada uno hace vibrar. */
export interface PhoneNotification {
  at: number;
  text: string;
  tone: 'ok' | 'warn';
}

const KEY = 'cashflow.mobile.notifications';
const SEEN_KEY = 'cashflow.mobile.notificationsSeen';
const MAX = 40;
export const NOTIFICATIONS_CHANGED = 'cashflow-notifications';

export function listNotifications(storage: Storage = window.localStorage): PhoneNotification[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value as PhoneNotification[] : [];
  } catch {
    return [];
  }
}

export function notify(text: string, tone: PhoneNotification['tone'] = 'ok', now = Date.now()): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify([{ at: now, text, tone }, ...listNotifications()].slice(0, MAX)));
    window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
    navigator.vibrate?.(tone === 'ok' ? 150 : [120, 80, 120]);
    if (isTauri() && /android/i.test(navigator.userAgent)) {
      const title = tone === 'ok' ? 'CashFlow' : 'CashFlow: revisa esto';
      void invoke('sync_folder', { command: 'showNotification', args: { title, text } }).catch(() => undefined);
    }
  } catch {
    // Un aviso nunca debe tumbar una venta.
  }
}

/** Borra un aviso (por posición en la lista) o, sin posición, todos. */
export function removeNotifications(index?: number): void {
  const rest = index === undefined ? [] : listNotifications().filter((_, i) => i !== index);
  window.localStorage.setItem(KEY, JSON.stringify(rest));
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
}

export const lastSeenAt = (): number => Number(window.localStorage.getItem(SEEN_KEY)) || 0;
export const markSeen = (at: number): void => window.localStorage.setItem(SEEN_KEY, String(at));

/** Para comprobar que Android deja ver los avisos. */
export async function testNotification(): Promise<string> {
  try {
    const result = await invoke<{ shown?: boolean }>('sync_folder', {
      command: 'showNotification', args: { title: 'CashFlow', text: 'Así se verán tus avisos.' },
    });
    return result?.shown
      ? 'Enviado: baja la barra de notificaciones.'
      : 'Android lo bloqueó. Acepta el permiso, o actívalo en Ajustes > Apps > CashFlow > Notificaciones.';
  } catch (cause) {
    return `No se pudo: ${String(cause)}`;
  }
}
