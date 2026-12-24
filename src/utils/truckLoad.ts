/**
 * Carga del camión (QOE-10): se calcula en el celular con los renglones de las entregas del día y los resultados
 * locales; no viaja nada. Todo en milésimas enteras (sin decimales flotantes).
 *  - `total`: lo que salió a repartir hoy.   - `delivered`: lo ya entregado.   - `onTruck` = total − entregado:
 *    lo que sigue en el camión (pendiente, no entregado o el faltante de una entrega parcial).
 */
import type { AgendaItem } from './agenda';
import { deliveredMilliOf, orderedMilli } from './deliveryDetail';
import { resultForEntry, type DeliveryResultRecord } from './deliveryResults';

export interface TruckLoadLine { key: string; name: string; total: number; delivered: number; onTruck: number }

export interface TruckLoad {
  lines: TruckLoadLine[];
  /** Entregas del día contadas / sin detalle (esas no suman: la carga queda incompleta). */
  orders: number;
  withoutDetail: number;
  /** Entregas con renglones que el celular no pudo leer o recortadas por el PC. */
  partialDetail: number;
}

const keyOf = (line: { productId?: string; name: string }): string =>
  line.productId ? `p:${line.productId}` : `n:${line.name.trim().toLocaleLowerCase('es')}`;

export function computeTruckLoad(items: readonly AgendaItem[], results: readonly DeliveryResultRecord[]): TruckLoad {
  const byKey = new Map<string, TruckLoadLine>();
  let orders = 0;
  let withoutDetail = 0;
  let partialDetail = 0;
  for (const { entry, day } of items) {
    if (entry.kind !== 'delivery') continue;
    orders += 1;
    if (!entry.items || entry.items.length === 0) { withoutDetail += 1; continue; }
    if (entry.itemsTruncated || entry.itemsInvalid) partialDetail += 1;
    const result = resultForEntry(entry.saleId, day, results);
    const doneByLine = new Map((result?.status === 'delivered' && result.partial ? result.items ?? [] : []).map(item => [item.lineId, deliveredMilliOf(item)]));
    for (const line of entry.items) {
      const key = keyOf(line);
      const row = byKey.get(key) ?? { key, name: line.name, total: 0, delivered: 0, onTruck: 0 };
      const ordered = orderedMilli(line);
      // Entregada completa = todo; parcial = lo anotado por renglón (nunca más de lo pedido); el resto no se ha entregado.
      const done = result?.status === 'delivered' ? (result.partial ? Math.min(ordered, doneByLine.get(line.lineId) ?? 0) : ordered) : 0;
      row.total += ordered;
      row.delivered += done;
      row.onTruck += ordered - done;
      byKey.set(key, row);
    }
  }
  const lines = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return { lines, orders, withoutDetail, partialDetail };
}
