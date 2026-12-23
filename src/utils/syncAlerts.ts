/**
 * Alertas del relé para el vendedor (texto claro, en español). Puras: reciben el estado y devuelven qué mostrar.
 * Una venta nunca se bloquea por estar sin vincular: estas alertas solo avisan que sigue guardada en el celular.
 */
import { colombiaClock, type RelayState } from './relayState';

export type AlertAction = 'link' | 'relink' | 'sync' | null;

export interface SyncAlert {
  id: 'unlinked' | 'revoked' | 'relink' | 'paused' | 'silent' | 'oversized' | 'pending' | 'offline';
  tone: 'bad' | 'warn';
  text: string;
  action: AlertAction;
}

export interface AlertInput {
  relay: RelayState;
  /** Hay conexión con Drive (carpeta/enlace guardado). */
  driveConnected: boolean;
  /** El celular tiene alta en un relé. */
  relayLinked: boolean;
  /** Ventas guardadas que el PC aún no confirmó. */
  unsent: number;
  online: boolean;
  now: number;
}

/** Cuánto sin respuesta del relé antes de avisar. */
export const RELAY_SILENCE_MS = 30 * 60_000;

export const sinceText = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} días`;
};

const salesText = (unsent: number): string => (unsent === 1 ? '1 venta guardada' : `${unsent} ventas guardadas`);

export function relayAlerts(input: AlertInput): SyncAlert[] {
  const { relay, driveConnected, relayLinked, unsent, online, now } = input;
  const alerts: SyncAlert[] = [];
  const hasUnsent = unsent > 0;

  // ¿Hay por dónde enviar? Relé vinculado (y no «solo Drive») o Drive conectado (y no «solo relé»).
  const viaRelay = relayLinked && relay.transport !== 'drive';
  const viaDrive = driveConnected && !(relayLinked && relay.transport === 'relay');
  if (!viaRelay && !viaDrive) {
    alerts.push({
      id: 'unlinked', tone: 'bad', action: 'link',
      text: hasUnsent
        ? `Tus ventas están guardadas en el celular (${unsent}), pero aún no se envían: falta vincular. Pega tu código de vinculación.`
        : 'Este celular aún no está vinculado: lo que vendas queda guardado, pero no llegará al administrador. Pega tu código de vinculación.',
    });
    return alerts;
  }
  if (!relayLinked) return alerts; // solo Drive: se comporta como siempre

  const held = hasUnsent ? ` Tus ${salesText(unsent)} no se pierden.` : '';
  if (relay.revoked) {
    alerts.push({
      id: 'revoked', tone: 'bad', action: 'relink',
      text: `El administrador desactivó este celular en el relé.${held} Pega un código de vinculación nuevo para volver a enviar.`,
    });
  } else if (relay.needsRelink) {
    alerts.push({
      id: 'relink', tone: 'bad', action: 'relink',
      text: `El relé ya no reconoce este celular.${held} Pega un código de vinculación nuevo.`,
    });
  }
  if (relay.pausedUntil > now) {
    alerts.push({
      id: 'paused', tone: 'warn', action: null,
      text: `El relé está en pausa por su cupo diario; se reanuda solo a las ${colombiaClock(relay.pausedUntil)} (hora de Colombia).${held}`,
    });
  }
  const stopped = relay.revoked || relay.needsRelink || relay.pausedUntil > now;
  if (!stopped && relay.transport !== 'drive' && (relay.lastError || relay.lastOkAt === null) && online) {
    const quiet = relay.lastOkAt === null ? null : now - relay.lastOkAt;
    if (quiet === null || quiet > RELAY_SILENCE_MS) {
      alerts.push({
        id: 'silent', tone: 'warn', action: 'sync',
        text: `${quiet === null ? 'El relé aún no ha respondido.' : `El relé no responde desde hace ${sinceText(quiet)}.`}${held} Se reintenta solo; si el servicio estaba dormido, tarda hasta 1 minuto en despertar.`,
      });
    }
  }
  if (relay.oversized) {
    alerts.push({
      id: 'oversized', tone: 'warn', action: null,
      text: `Una jornada pesa ${Math.ceil(relay.oversized.bytes / 1024)} KB y el relé acepta hasta ${Math.floor(relay.oversized.limit / 1024)} KB. ${driveConnected ? 'Sale por Drive.' : 'No sale por el relé: avisa al administrador o conecta Drive.'}`,
    });
  }
  if (hasUnsent && !stopped && alerts.every(alert => alert.id === 'oversized')) {
    if (!online) {
      alerts.push({ id: 'offline', tone: 'warn', action: null, text: `Sin internet. ${salesText(unsent)} en tu celular, aunque se apague; se enviarán solas cuando vuelva la señal.` });
    } else if (relay.transport !== 'drive' && (relay.lastError || relay.lastOkAt === null || now - relay.lastOkAt > 15 * 60_000)) {
      alerts.push({ id: 'pending', tone: 'warn', action: 'sync', text: `${salesText(unsent)} por enviar. Toca «Enviar ahora».` });
    }
  }
  return alerts;
}
