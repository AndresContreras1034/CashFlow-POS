import { bogotaIso } from './mobileWorkday';
import type { CustomerOverview, SaleDetail } from '../types';
import type { WorkdayExport } from '../types/workforce';
import type { WorkdayInvoice } from './workdayInvoicePdf';
import type { RouteStore } from './routeStores';

/** La tienda de la ruta, con los datos que pide la factura. */
export const storeAsCustomer = (store: RouteStore): CustomerOverview => ({
  id: store.id,
  name: store.name,
  document_type: null,
  document_number: null,
  phone: store.phone ?? null,
  email: null,
  address: [store.address, store.municipality].filter(Boolean).join(', '),
  created_at: '',
  created_by: '',
} as unknown as CustomerOverview);

export function createSalesHistoryInvoice(
  sale: SaleDetail,
  customer: CustomerOverview | null,
  sellerName?: string,
): WorkdayInvoice {
  // En hora de Colombia: una venta de las 8 p. m. no es «de mañana».
  const at = bogotaIso(sale.created_at);
  const customerKey = customer ? `customer:${customer.id}` : null;
  const visitId = `sales-history-visit-${sale.id}`;
  const registeredCustomer = customer
    ? [{
        key: `customer:${customer.id}`,
        registered_at: customer.created_at,
        name: customer.name,
        document_type: customer.document_type,
        document_number: customer.document_number,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        location: null,
        created_by_worker_id: customer.created_by,
      }]
    : [];
  const items = sale.items.map(item => {
    const itemName = sale.item_names.find(name => name.item_id === item.id);
    const attributes = Object.entries(itemName?.attributes ?? {})
      .map(([key, value]) => `${key}: ${String(value)}`)
      .join(', ');
    const name = itemName?.product_name ?? `Producto ${item.variant_id}`;

    return {
      barcode: itemName?.sku || String(item.variant_id),
      name: attributes ? `${name} · ${attributes}` : name,
      quantity: item.quantity,
      ...(item.qty_milli !== undefined && item.qty_milli !== null ? { quantity_milli: item.qty_milli } : {}),
      unit_price: item.unit_price,
      discount: item.discount,
      tax: item.tax,
      subtotal: item.subtotal,
    };
  });

  const workday: WorkdayExport = {
    schema_version: 1,
    export_id: `sales-history-${sale.id}`,
    exported_at: at,
    source: { application: 'Mundo de Sabores', device_id: 'sales-history' },
    worker: { id: sale.created_by, name: sellerName || sale.created_by },
    route: null,
    shift: {
      id: `sales-history-shift-${sale.id}`,
      opened_at: at,
      closed_at: at,
      timezone: 'America/Bogota',
      start_location: null,
      end_location: null,
      breaks: [],
    },
    cash: null,
    customers_registered: registeredCustomer,
    visits: [{
      id: visitId,
      sequence: 1,
      planned_stop: null,
      customer_key: customerKey,
      customer_name: customer?.name ?? null,
      arrived_at: at,
      departed_at: at,
      checkin_method: 'manual',
      location: null,
      outcome: 'invoiced',
      no_sale_reason: null,
      notes: null,
    }],
    sales: [{
      id: String(sale.id),
      invoice: String(sale.id),
      visit_id: visitId,
      customer_key: customerKey,
      created_at: at,
      observations: sale.notes,
      status: sale.status,
      subtotal: sale.subtotal,
      discount: sale.discount,
      tax: sale.tax,
      total: sale.total,
      items,
      payments: sale.payments.map(payment => ({
        method: payment.method,
        amount: payment.amount,
      })),
    }],
  };

  return { workday, sale: workday.sales[0] };
}
