// @vitest-environment jsdom
// jsdom NO calcula layout: estas pruebas verifican ESTRUCTURA (orden de botones, portal, clases y CSS sin anchos fijos),
// no que se vea bien en pantalla. La medición a 360 px queda pendiente en dispositivo.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom, user } from '../../test/dom';
import type { Sale, SaleDetail } from '../../types';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }));
vi.mock('../../services/sales.service', () => ({
  listSales: vi.fn(), getSale: vi.fn(), voidSale: vi.fn(), assignSaleCustomer: vi.fn(),
  listSaleReturns: vi.fn(async () => []), listSaleEdits: vi.fn(async () => []),
}));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  sentEditBlock: vi.fn(async () => null), getCapabilities: vi.fn(), undoSaleVerdict: vi.fn(), undoSale: vi.fn(),
}));
vi.mock('../../hooks/useSaleDelivery', () => ({ useSaleDelivery: () => new Map() }));
vi.mock('../../services/billing.service', () => ({ printSaleTicket: vi.fn() }));
vi.mock('../../services/purchases.service', () => ({ savePurchasePdf: vi.fn() }));
vi.mock('../../services/customers.service', () => ({ getCustomer: vi.fn(), getCustomerNames: vi.fn(async () => []) }));
vi.mock('../../services/settings.service', () => ({ getSettings: vi.fn() }));
vi.mock('../../components/customers/CustomerPicker', () => ({ CustomerPicker: () => null }));
vi.mock('../../components/sales/ShareInvoiceWhatsapp', () => ({ ShareInvoiceWhatsapp: () => null }));
vi.mock('../../utils/workerProfile', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/workerProfile')>()),
  getWorkerProfile: () => ({ id: 'w1', name: 'Vendedor Uno', role: 'Vendedor de ruta' }),
}));
vi.mock('../../context/StoreAssignments', () => ({
  useStoreAssignments: () => ({ assignments: {}, setAssignments: () => undefined, stores: [], workers: [], setWorkers: () => undefined, addStore: async () => undefined }),
}));

import { getSale, listSales } from '../../services/sales.service';
import { getCapabilities, undoSaleVerdict } from '../../services/mobileApp.service';
import { ALL_CAPABILITIES } from '../../utils/pcCapabilities';
import SalesHistory from './SalesHistory';

setupDom();

const detail = {
  id: 7, status: 'completed', total: 420000, created_at: new Date().toISOString(), store_id: 'T1', created_by: 'Vendedor Uno',
  customer_id: null, subtotal: 420000, discount: 0, tax: 0, payments: [], revision: 0,
  items: [{ id: 1, variant_id: 3, quantity: 2, unit_price: 210000, discount: 0, subtotal: 420000 }],
  item_names: [{ item_id: 1, product_name: 'Producto con un nombre larguísimo que debe partirse en varias líneas', attributes: {} }],
} as unknown as SaleDetail;

beforeEach(() => {
  actAsAndroid();
  vi.mocked(getCapabilities).mockResolvedValue(ALL_CAPABILITIES);
  vi.mocked(listSales).mockResolvedValue({ data: [detail as unknown as Sale], total: 1, total_pages: 1, page: 1, page_size: 20, total_amount: 420000 });
  vi.mocked(getSale).mockResolvedValue(detail);
  vi.mocked(undoSaleVerdict).mockResolvedValue({ kind: 'can', expiresAt: Date.now() + 200_000 });
});

describe('Historial de ventas en celular: estructura de la ventana de detalle', () => {
  it('va en un portal bajo <body> (no dentro del contenedor con container-type) y trae acciones en orden', async () => {
    const host = document.createElement('div');
    host.className = 'mobile-layout__main';
    document.body.appendChild(host);
    const u = user();
    render(<MemoryRouter><SalesHistory /></MemoryRouter>, { container: host });
    await u.click(await screen.findByText('#7'));
    const modal = document.querySelector('.sales-history-modal') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(host.contains(modal)).toBe(false);
    expect(modal.parentElement?.parentElement).toBe(document.body);
    await screen.findByRole('button', { name: /Deshacer venta/ });
    const names = [...modal.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim());
    const pdf = names.findIndex(n => /Descargar factura PDF/.test(n));
    const edit = names.findIndex(n => /Editar venta/.test(n));
    const undo = names.findIndex(n => /Deshacer venta/.test(n));
    const close = names.indexOf('Cerrar');
    expect(pdf).toBeGreaterThanOrEqual(0);
    expect(edit).toBeGreaterThan(pdf);
    expect(undo).toBeGreaterThan(edit);
    expect(close).toBeGreaterThan(pdf);
    // Las acciones están en un contenedor que se parte en filas.
    expect(modal.querySelector('.sales-history-modal-actions')).not.toBeNull();
    host.remove();
  });

  it('cada línea del detalle lleva data-label (tarjeta apilada en vertical)', async () => {
    const u = user();
    render(<MemoryRouter><SalesHistory /></MemoryRouter>);
    await u.click(await screen.findByText('#7'));
    const cells = [...document.querySelectorAll('.sales-history-items tbody td')].map(td => td.getAttribute('data-label'));
    expect(cells).toEqual(['Variante', 'Cant.', 'Precio unit.', 'Desc.', 'Subtotal']);
  });
});

describe('Editar venta: capa única y encima', () => {
  it('al editar, el detalle se oculta (un solo fondo), el editor va bajo <body>, enfocado, con cerrar; al cerrar vuelve el detalle', async () => {
    vi.mocked(getSale).mockResolvedValue({ ...detail, status: 'completed' } as SaleDetail);
    const u = user();
    render(<MemoryRouter><SalesHistory /></MemoryRouter>);
    await u.click(await screen.findByText('#7'));
    await u.click(await screen.findByRole('button', { name: 'Editar venta' }));
    expect(document.querySelectorAll('.sales-history-modal-backdrop')).toHaveLength(0);
    const backdrops = document.querySelectorAll('.sale-editor-backdrop');
    expect(backdrops).toHaveLength(1);
    expect(backdrops[0].parentElement).toBe(document.body);
    expect(backdrops[0]).toHaveAttribute('aria-modal', 'true');
    const panel = document.querySelector('.sale-editor') as HTMLElement;
    expect(document.activeElement).toBe(panel);
    expect(panel.querySelector('.sale-editor-header button[aria-label="Cerrar"]')).not.toBeNull();
    await u.click(panel.querySelector('.sale-editor-header button') as HTMLElement);
    expect(document.querySelectorAll('.sale-editor-backdrop')).toHaveLength(0);
    expect(document.querySelectorAll('.sales-history-modal-backdrop')).toHaveLength(1);
  });

  it('CSS: el editor tiene mayor z-index que el detalle y usa dvh, sin 94vh fijo como único tope', async () => {
    const fsModule = 'node:fs';
    const fs = await import(/* @vite-ignore */ fsModule) as { readFileSync: (path: string, enc: string) => string };
    const editor = fs.readFileSync('src/pages/SalesHistory/SaleEditor.css', 'utf8');
    const history = fs.readFileSync('src/pages/SalesHistory/SalesHistory.css', 'utf8');
    const z = (text: string, sel: string) => Number(new RegExp(`${sel}[^}]*z-index:\\s*(\\d+)`).exec(text)?.[1]);
    expect(z(editor, '\\.sale-editor-backdrop')).toBeGreaterThan(z(history, '\\.sales-history-modal-backdrop'));
    expect(editor).toMatch(/100dvh/);
  });
});

describe('CSS del Historial para celular', () => {
  let css = '';
  beforeAll(async () => {
    const fsModule = 'node:fs';
    const fs = await import(/* @vite-ignore */ fsModule) as { readFileSync: (path: string, enc: string) => string };
    css = fs.readFileSync('src/pages/SalesHistory/SalesHistory.css', 'utf8');
  });
  it('el bloque móvil no usa @container ni anchos fijos en px que excedan 430 px', () => {
    const block = css.slice(css.indexOf('CELULAR VERTICAL'));
    expect(css.length).toBeGreaterThan(1000);
    expect(block.length).toBeGreaterThan(500);
    expect(block).not.toMatch(/@container/);
    expect(block).not.toMatch(/overflow(-x)?:\s*hidden[^;]*;[^}]*sales-history-card/);
    for (const m of block.matchAll(/(?:^|[;{\s])(?:width|min-width)\s*:\s*(\d+)px/g)) expect(Number(m[1])).toBeLessThanOrEqual(430);
    expect(block).toMatch(/sales-history-modal-actions[^{]*\{[^}]*flex-wrap:\s*wrap/);
    expect(block).toMatch(/sales-history-modal-actions \.btn[^{]*\{[^}]*min-height:\s*2\.75rem/);
  });
});
