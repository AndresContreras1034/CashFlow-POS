/** Las tiendas de la ruta (`TDA:<id>`) son clientes del PC: de ahí salen celular y dirección. */
import { getCustomer } from '../services/customers.service';
import type { WorkdayInvoice } from './workdayInvoices';

export async function withCustomerData(invoices: WorkdayInvoice[]): Promise<WorkdayInvoice[]> {
  return Promise.all(invoices.map(async invoice => {
    const key = invoice.sale.customer_key;
    const id = key?.startsWith('TDA:') ? Number(key.slice(4)) : NaN;
    if (!key || !Number.isSafeInteger(id)) return invoice;
    const customer = await getCustomer(id).catch(() => null);
    if (!customer) return invoice;
    const registered = {
      key,
      registered_at: customer.created_at,
      name: customer.name,
      document_type: customer.document_type,
      document_number: customer.document_number,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      location: null,
      created_by_worker_id: invoice.workday.worker.id,
    };
    return {
      ...invoice,
      workday: {
        ...invoice.workday,
        customers_registered: [registered, ...invoice.workday.customers_registered.filter(item => item.key !== key)],
      },
    };
  }));
}
