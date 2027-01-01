/**
 * QOE-04: estado REAL de envío de cada venta (sin inventar):
 * - `pending`   : aún no se selló en una jornada (`sent_sales` no la tiene).
 * - `queued`    : sellada, su jornada sigue en la cola de envío (todavía no subió).
 * - `waiting_pc`: la jornada ya subió (salió de la cola) pero el PC no la ha confirmado.
 * - `confirmed` : el PC ya aplicó su jornada (no está entre las jornadas sin confirmar).
 * Solo sale de datos que el celular guarda: `sent_sales`, la cola (`loadQueue`) y las jornadas sin confirmar.
 */
import type { WorkdayExport } from '../types/workforce';

export type SaleDelivery = 'pending' | 'queued' | 'waiting_pc' | 'confirmed';

export const DELIVERY_SHORT: Record<SaleDelivery, string> = {
  pending: 'Sin enviar', queued: 'Sin enviar', waiting_pc: 'Enviada ✓', confirmed: 'Enviada ✓',
};
export const DELIVERY_DETAIL: Record<SaleDelivery, string> = {
  pending: 'Sin enviar: sigue en el celular, aún no se envía.',
  queued: 'Sin enviar: ya está lista y en la cola de envío.',
  waiting_pc: 'Enviada: salió del celular; el PC aún no la confirma.',
  confirmed: 'Enviada: el PC ya la recibió.',
};

/** Id local de la venta dentro de una jornada exportada. */
const localIdOf = (sale: { id: string; local_id?: number }): number | null => {
  if (Number.isInteger(sale.local_id)) return sale.local_id as number;
  const tail = /-(\d+)$/.exec(sale.id);
  return tail ? Number(tail[1]) : null;
};

/**
 * @param saleIds       ventas a clasificar
 * @param sentIds       las que están en `sent_sales`
 * @param unconfirmed   jornadas selladas que el PC aún no confirma
 * @param queuedExports `export_id` que siguen en la cola de envío
 */
export function classifySaleDelivery(
  saleIds: readonly number[],
  sentIds: ReadonlySet<number>,
  unconfirmed: readonly Pick<WorkdayExport, 'export_id' | 'sales'>[],
  queuedExports: ReadonlySet<string>,
): Map<number, SaleDelivery> {
  const exportOf = new Map<number, string>();
  for (const workday of unconfirmed) {
    for (const sale of workday.sales) {
      const local = localIdOf(sale);
      if (local !== null) exportOf.set(local, workday.export_id);
    }
  }
  const result = new Map<number, SaleDelivery>();
  for (const id of saleIds) {
    if (!sentIds.has(id)) { result.set(id, 'pending'); continue; }
    const exportId = exportOf.get(id);
    result.set(id, exportId === undefined ? 'confirmed' : queuedExports.has(exportId) ? 'queued' : 'waiting_pc');
  }
  return result;
}
