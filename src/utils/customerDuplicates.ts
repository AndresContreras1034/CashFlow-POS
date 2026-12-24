import type { CustomerBrief, DuplicateGroup, MergeResult } from '../services/customers.service';

export const REASON_LABEL: Record<DuplicateGroup['reasons'][number], string> = {
  phone: 'mismo teléfono',
  name: 'mismo nombre',
};

export const reasonText = (group: DuplicateGroup): string =>
  group.reasons.map(reason => REASON_LABEL[reason]).join(' y ');

/** El que más historia tiene (ventas + fiados) se propone para conservar; si empatan, el más viejo. */
export function suggestKeep(members: readonly CustomerBrief[]): number {
  const best = [...members].sort((a, b) =>
    (b.sales_count + b.fiados_count) - (a.sales_count + a.fiados_count)
    || a.created_at.localeCompare(b.created_at) || a.id - b.id)[0];
  return best.id;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function mergeSummary(result: MergeResult): string {
  const parts = [
    plural(result.moved.sales, 'venta', 'ventas'),
    plural(result.moved.fiados, 'fiado', 'fiados'),
  ];
  if (result.moved.agenda_items > 0) parts.push(plural(result.moved.agenda_items, 'visita de agenda', 'visitas de agenda'));
  return `Fusionado: pasaron ${parts.join(', ')} al cliente que se conservó. El duplicado quedó inactivo.`;
}
