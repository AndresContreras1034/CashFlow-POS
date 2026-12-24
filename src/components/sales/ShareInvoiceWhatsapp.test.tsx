import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SaleDetail } from '../../types';
import { ShareInvoiceWhatsapp } from './ShareInvoiceWhatsapp';

vi.mock('../../context/StoreAssignments', () => ({ useStoreAssignments: () => ({ stores: [] }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('../../services/customers.service', () => ({ getCustomer: vi.fn() }));
vi.mock('../../services/settings.service', () => ({ getSettings: vi.fn() }));

const sale = (status: string) => ({ id: 1, status, items: [], payments: [], item_names: [] }) as unknown as SaleDetail;

describe('ShareInvoiceWhatsapp', () => {
  it('muestra el botón y lo habilita en ventas completadas', () => {
    const html = renderToString(<ShareInvoiceWhatsapp sale={sale('completed')} />);
    expect(html).toContain('Compartir PDF por WhatsApp');
    expect(html).toContain('Enviar factura por WhatsApp');
    expect(html).not.toContain('disabled');
  });
  it('lo deshabilita en ventas anuladas', () => {
    expect(renderToString(<ShareInvoiceWhatsapp sale={sale('voided')} />)).toContain('disabled');
  });
});
