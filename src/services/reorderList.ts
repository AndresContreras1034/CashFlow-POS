import type { SupplierOrder } from './receivables.service';
import { addPurchaseItems, createPurchaseList, getPurchaseList, updatePurchaseItem } from './purchases.service';

/** Crea una lista de compra (borrador) con lo sugerido para un proveedor y devuelve su id. */
export async function createListFromOrder(order: SupplierOrder, today: string): Promise<number> {
  const list = await createPurchaseList({ title: `Pedido sugerido ${order.supplier_name} ${today}`, notes: 'Creada desde Reportes › Qué comprar' });
  await addPurchaseItems(list.id, { variant_ids: order.lines.map(line => line.variant_id) });
  const detail = await getPurchaseList(list.id);
  const wanted = new Map(order.lines.map(line => [line.variant_id, line.suggested_qty]));
  for (const item of detail.items) {
    const quantity = wanted.get(item.variant_id);
    if (quantity === undefined) continue;
    await updatePurchaseItem(item.item_id, {
      quantity: Math.min(Math.max(quantity, 1), 100_000),
      supplier_id: order.supplier_id,
      note: null,
    });
  }
  return list.id;
}
