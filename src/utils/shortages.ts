import type { ShortageItem, ShortageTrend } from '../types/suppliers';

export const TREND_LABELS: Record<ShortageTrend, string> = {
  growing: 'Creciendo',
  steady: 'Estable',
  stopped: 'Sin ventas esta semana',
};

/** Días enteros desde una fecha ISO hasta `now` (nunca negativo). */
export function daysSince(iso: string | null, now: Date = new Date()): number | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  return Math.max(0, Math.floor((now.getTime() - time) / 86_400_000));
}

export function sinceLabel(days: number | null): string {
  if (days === null) return '—';
  if (days === 0) return 'hoy';
  return days === 1 ? 'hace 1 día' : `hace ${days} días`;
}

/** Líneas del pedido: solo las elegidas y con cantidad válida (entera, 1 a 100.000). */
export function orderLines(
  items: ShortageItem[],
  selected: ReadonlySet<number>,
  quantities: Readonly<Record<number, number>>,
): { variant_id: number; quantity: number }[] {
  return items
    .filter(item => selected.has(item.variant_id))
    .map(item => ({
      variant_id: item.variant_id,
      quantity: Math.trunc(quantities[item.variant_id] ?? item.recommended),
    }))
    .filter(line => line.quantity >= 1 && line.quantity <= 100_000);
}
