import type { SaleMarkFilter, SaleMarks } from '../types';

export type MarkTone = 'info' | 'warn' | 'neutral';
export interface SaleBadge { key: string; label: string; tone: MarkTone; title: string }

export const MARK_FILTER_OPTIONS: { value: '' | SaleMarkFilter; label: string }[] = [
  { value: '', label: 'Todas' },
  { value: 'edited', label: 'Editadas' },
  { value: 'returns', label: 'Con devolución' },
  { value: 'regret', label: 'Con arrepentimiento' },
];

/** Etiquetas de una venta en el listado: «Editada», «Devolución», «Arrepentimiento». Sin marcas → ninguna. */
export function saleBadges(marks: SaleMarks | undefined): SaleBadge[] {
  if (!marks) return [];
  const badges: SaleBadge[] = [];
  if (marks.revision > 0) {
    badges.push({ key: 'edited', label: 'Editada', tone: 'info', title: `El vendedor la editó en el celular (revisión ${marks.revision})` });
  }
  if (marks.edits_pending > 0) {
    badges.push({
      key: 'edit-pending',
      label: marks.edits_pending === 1 ? 'Edición por decidir' : `${marks.edits_pending} ediciones por decidir`,
      tone: 'warn',
      title: 'Hay ediciones del celular esperando la decisión del administrador',
    });
  }
  if (marks.return_reports + marks.money_returns > 0) {
    badges.push({ key: 'return', label: 'Devolución', tone: 'warn', title: 'Tiene devoluciones (informadas por el vendedor o de dinero)' });
  }
  if (marks.regret_reports > 0) {
    badges.push({ key: 'regret', label: 'Arrepentimiento', tone: 'warn', title: 'El comprador se arrepintió: informe del vendedor vinculado' });
  }
  return badges;
}

export const marksBySale = (marks: SaleMarks[] | undefined): Map<number, SaleMarks> =>
  new Map((marks ?? []).map(item => [item.sale_id, item]));

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Cantidad en unidades base y, cuando la presentación es una caja (unidades por caja ≥ 2),
 * su equivalente: «24 uds (2 cajas de 12)» o «25 uds (2 cajas de 12 + 1 ud)». Sin presentación: «5 uds».
 */
export function unitsWithBoxes(quantity: number, unitsPer: number | null | undefined): string {
  const base = plural(quantity, 'ud', 'uds');
  if (!unitsPer || !Number.isInteger(unitsPer) || unitsPer < 2 || !Number.isInteger(quantity) || quantity < unitsPer) return base;
  const boxes = Math.floor(quantity / unitsPer);
  const rest = quantity % unitsPer;
  return `${base} (${plural(boxes, 'caja', 'cajas')} de ${unitsPer}${rest > 0 ? ` + ${plural(rest, 'ud', 'uds')}` : ''})`;
}
