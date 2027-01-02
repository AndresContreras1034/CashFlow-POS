// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import type { SaleDetail } from '../../types';

const openUrl = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
const updateStore = vi.hoisted(() => vi.fn(async () => undefined));
const sharePdf = vi.hoisted(() => vi.fn(async (_name: string, _pdf: Blob, _phone: string, _subject: string) => undefined));
const ctx = vi.hoisted(() => ({
  stores: [
    { id: 'T1', name: 'Tienda Ana', address: 'Calle 1', municipality: 'Cali', coordinates: [0, 0], phone: '+57 314 280 2480' },
    { id: 'T2', name: 'Tienda Sin Número', address: 'Calle 2', municipality: 'Cali', coordinates: [0, 0] },
    { id: 'T3', name: 'Tienda Mala', address: 'Calle 3', municipality: 'Cali', coordinates: [0, 0], phone: '123' },
  ],
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }));
vi.mock('../../utils/sharePdf', () => ({ sharePdfToWhatsapp: sharePdf }));
vi.mock('../../context/StoreAssignments', () => ({ useStoreAssignments: () => ({ stores: ctx.stores, updateStore }) }));
vi.mock('../../services/customers.service', () => ({ getCustomer: vi.fn() }));
vi.mock('../../services/settings.service', () => ({ getSettings: vi.fn(async () => ({ business_name: 'Mundo de Sabores' })) }));
vi.mock('../../utils/workerProfile', () => ({ getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }) }));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()), playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));

import { ShareInvoiceWhatsapp } from './ShareInvoiceWhatsapp';

setupDom();
beforeEach(() => { openUrl.mockClear(); updateStore.mockClear(); });

const sale = (storeId: string) => ({
  id: 9, store_id: storeId, customer_id: null, subtotal: 1000, tax: 0, discount: 100, total: 900, status: 'completed',
  created_by: 'Ana', created_at: '2026-12-23T19:30:00.000Z', paid_amount: 400, credit: { id: 'c', amount: 500 },
  items: [{ id: 1, sale_id: 9, variant_id: 7, quantity: 2, unit_price: 500, unit_cost: 0, discount: 100, tax: 0, subtotal: 900 }],
  payments: [{ id: 1, sale_id: 9, method: 'cash', amount: 400 }],
  item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
}) as unknown as SaleDetail;

const send = () => screen.getByRole('button', { name: 'Enviar como texto' });

describe('Enviar factura por WhatsApp', () => {
  it('el botón principal adjunta el PDF al chat del número de la tienda', async () => {
    render(<ShareInvoiceWhatsapp sale={sale('T1')} />);
    await user().click(screen.getByRole('button', { name: 'Enviar factura por WhatsApp' }));
    await waitFor(() => expect(sharePdf).toHaveBeenCalledTimes(1), { timeout: 5000 });
    const [name, pdf, phone] = sharePdf.mock.calls[0];
    expect(name).toBe('Factura-9-2026-12-23.pdf');
    expect(pdf.size).toBeGreaterThan(0);
    expect(phone).toBe('573142802480');
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('con teléfono en la tienda abre DIRECTO el chat con la factura (descuento y fiado)', async () => {
    render(<ShareInvoiceWhatsapp sale={sale('T1')} />);
    await user().click(send());
    await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
    const url = openUrl.mock.calls[0][0];
    expect(url.startsWith('https://wa.me/573142802480?text=')).toBe(true);
    const text = decodeURIComponent(url.split('?text=')[1]);
    expect(text).toContain('Factura #9');
    expect(text).toContain('Tienda: Tienda Ana');
    expect(text).toContain('Gomitas: 2 ×');
    expect(text).toMatch(/Descuento: -/);
    expect(text).toMatch(/TOTAL: /);
    expect(text).toMatch(/Fiado: /);
    expect(text).toMatch(/Saldo pendiente: /);
    expect(updateStore).not.toHaveBeenCalled();
  });

  it('doble toque abre un solo chat', async () => {
    render(<ShareInvoiceWhatsapp sale={sale('T1')} />);
    const u = user();
    await Promise.all([u.click(send()), u.click(send())]);
    await waitFor(() => expect(openUrl).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  it('sin teléfono pide el número, rechaza uno inválido y no abre nada', async () => {
    render(<ShareInvoiceWhatsapp sale={sale('T2')} />);
    const u = user();
    await u.click(send());
    expect(await screen.findByLabelText('Teléfono de WhatsApp del cliente')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(openUrl).not.toHaveBeenCalled();
    await u.type(screen.getByLabelText('Teléfono de WhatsApp del cliente'), '12345');
    await waitFor(() => expect(send()).toBeEnabled());
    await u.click(send());
    await waitFor(() => expect(screen.getAllByText(/El número no es válido/).length).toBeGreaterThan(0));
    expect(openUrl).not.toHaveBeenCalled();
    expect(updateStore).not.toHaveBeenCalled();
  });

  it('con un número nuevo válido abre el chat y lo guarda en la tienda', async () => {
    render(<ShareInvoiceWhatsapp sale={sale('T2')} />);
    const u = user();
    await u.click(send());
    const input = await screen.findByLabelText('Teléfono de WhatsApp del cliente');
    await waitFor(() => expect(send()).toBeEnabled());
    await u.type(input, '(314) 280-2480');
    await u.click(send());
    await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
    expect(openUrl.mock.calls[0][0].startsWith('https://wa.me/573142802480?text=')).toBe(true);
    await waitFor(() => expect(updateStore).toHaveBeenCalledWith(expect.objectContaining({ id: 'T2', phone: '+573142802480' }), 'w1'));
  });

  it('sin marcar «guardar» no toca la tienda', async () => {
    render(<ShareInvoiceWhatsapp sale={sale('T2')} />);
    const u = user();
    await u.click(send());
    const input = await screen.findByLabelText('Teléfono de WhatsApp del cliente');
    await u.click(screen.getByLabelText(/Guardar este número/));
    await waitFor(() => expect(send()).toBeEnabled());
    await u.type(input, '3142802480');
    await u.click(send());
    await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
    expect(updateStore).not.toHaveBeenCalled();
  });

  it('un teléfono guardado inválido se rechaza con mensaje claro', async () => {
    render(<ShareInvoiceWhatsapp sale={sale('T3')} />);
    await user().click(send());
    await waitFor(() => expect(screen.getAllByText(/El número no es válido/).length).toBeGreaterThan(0));
    expect(openUrl).not.toHaveBeenCalled();
  });
});
