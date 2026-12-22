import type { PhoneLink } from '../../services/fieldTeam.service';

/** El celular sincroniza cada 60 s con la app abierta; el margen de 12 min cubre lo que tarda Drive. */
const ONLINE_MS = 12 * 60_000;

export const ago = (ms: number): string => {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
};

/** Tras un día entero sin señal ya conviene llamar al vendedor. */
const LOST_MS = 24 * 60 * 60_000;

export const toneOf = (phone: PhoneLink | undefined): string => {
  if (!phone) return 'none';
  const silent = Date.now() - phone.last_seen_ms;
  return silent <= ONLINE_MS ? 'on' : silent <= LOST_MS ? 'off' : 'lost';
};

const timeOf = (ms: number): string =>
  new Date(ms).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });

/** «a las 6:53 p. m.» si fue hoy; con el día si fue antes. */
export const lastSeenAt = (ms: number, now = new Date()): string => {
  const seen = new Date(ms);
  if (seen.toDateString() === now.toDateString()) return `a las ${timeOf(ms)}`;
  const day = seen.toLocaleDateString('es-CO', { day: 'numeric', month: 'numeric' });
  return `el ${day} a las ${timeOf(ms)}`;
};

export const phoneStatus = (phone: PhoneLink | undefined): string => {
  if (!phone) return 'Sin celular conectado';
  return Date.now() - phone.last_seen_ms <= ONLINE_MS
    ? `En línea · ${ago(phone.last_seen_ms)}`
    : `Última vez ${lastSeenAt(phone.last_seen_ms)}`;
};
