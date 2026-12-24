import type { CalendarEntry, CalendarKind } from '../services/paymentsCalendar.service';

export const KIND_LABEL: Record<CalendarKind, string> = {
  payroll: 'Nómina',
  debt: 'Por pagar',
  fiado: 'Por cobrar',
};

/** Días entre dos fechas AAAA-MM-DD (negativo = ya pasó). */
export const daysFrom = (today: string, date: string): number =>
  Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

export const whenText = (today: string, entry: CalendarEntry): string => {
  const days = daysFrom(today, entry.date);
  if (entry.overdue) return days === 0 ? 'Vencido' : `Vencido hace ${Math.abs(days)} ${Math.abs(days) === 1 ? 'día' : 'días'}`;
  if (days === 0) return 'Hoy';
  if (days === 1) return 'Mañana';
  return `En ${days} días`;
};

/** Agrupa por fecha conservando el orden recibido (el servidor ya ordena). */
export const groupByDate = (entries: readonly CalendarEntry[]): Array<{ date: string; items: CalendarEntry[] }> => {
  const groups: Array<{ date: string; items: CalendarEntry[] }> = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (last && last.date === entry.date) last.items.push(entry);
    else groups.push({ date: entry.date, items: [entry] });
  }
  return groups;
};
