/** Con cuántos días de anticipación se avisa que el alquiler va a vencer. */
export const EXPIRY_WARNING_DAYS = 10;

/** Días de calendario que faltan; 0 es hoy. `null` si la licencia no vence. */
export function daysUntilExpiry(expiresAt: string | null | undefined, now: Date): number | null {
  if (!expiresAt) return null;
  const end = new Date(expiresAt);
  if (Number.isNaN(end.getTime())) return null;
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((day(end) - day(now)) / 86_400_000);
}

export function expiryWarning(days: number | null): string | null {
  if (days === null || days > EXPIRY_WARNING_DAYS) return null;
  if (days <= 0) return 'Tu licencia vence hoy';
  if (days === 1) return 'Tu licencia vence mañana';
  return `Tu licencia vence en ${days} días`;
}
