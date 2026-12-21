import type { PhoneLink } from '../../services/fieldTeam.service';

/** El celular avisa cada 5 minutos con la app abierta; el margen cubre lo que tarda Drive. */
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

export const phoneStatus = (phone: PhoneLink | undefined): string => {
  if (!phone) return 'Sin celular conectado';
  return Date.now() - phone.last_seen_ms <= ONLINE_MS
    ? `En línea · ${ago(phone.last_seen_ms)}`
    : `Desconectado · última conexión ${ago(phone.last_seen_ms)}`;
};
