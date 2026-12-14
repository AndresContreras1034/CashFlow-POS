export type SaleDatePreset = 'today' | 'yesterday' | 'week';

export function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function presetRange(
  preset: SaleDatePreset,
  now: Date
): { from: string; to: string } {
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const from = new Date(to);
  if (preset === 'yesterday') {
    from.setDate(from.getDate() - 1);
    to.setDate(to.getDate() - 1);
  } else if (preset === 'week') {
    from.setDate(from.getDate() - 6);
  }
  return { from: localDate(from), to: localDate(to) };
}

export function parseSaleNumber(text: string): number | null {
  const match = /^(?:#|T-)?(\d+)$/i.exec(text.trim());
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}


/** Qué botón rápido corresponde al rango aplicado; null si es un rango a mano o está vacío. */
export function detectPreset(
  from: string,
  to: string,
  now: Date,
): SaleDatePreset | null {
  if (!from || !to) return null;
  for (const preset of ['today', 'yesterday', 'week'] as const) {
    const range = presetRange(preset, now);
    if (range.from === from && range.to === to) return preset;
  }
  return null;
}

export interface SalesDayGroup<T> {
  /** AAAA-MM-DD en la hora local. */
  day: string;
  sales: T[];
  /** Suma de las ventas completadas del día. */
  total: number;
  completed: number;
}

/** Agrupa por día manteniendo el orden recibido (la lista llega de la más nueva a la más vieja). */
export function groupSalesByDay<T extends { created_at: string; status: string; total: number }>(
  sales: T[],
): SalesDayGroup<T>[] {
  const groups: SalesDayGroup<T>[] = [];
  const byDay = new Map<string, SalesDayGroup<T>>();
  for (const sale of sales) {
    const parsed = new Date(sale.created_at);
    const day = Number.isNaN(parsed.getTime()) ? sale.created_at.slice(0, 10) : localDate(parsed);
    let group = byDay.get(day);
    if (!group) {
      group = { day, sales: [], total: 0, completed: 0 };
      byDay.set(day, group);
      groups.push(group);
    }
    group.sales.push(sale);
    if (sale.status === 'completed') {
      group.total += sale.total;
      group.completed += 1;
    }
  }
  return groups;
}

/** "Hoy", "Ayer" o "lunes 7 de diciembre". */
export function dayLabel(day: string, now: Date): string {
  const today = presetRange('today', now).from;
  const yesterday = presetRange('yesterday', now).from;
  if (day === today) return 'Hoy';
  if (day === yesterday) return 'Ayer';
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return day;
  return new Date(year, month - 1, date).toLocaleDateString('es-CO', {
    weekday: 'long', day: 'numeric', month: 'long',
  });
}
