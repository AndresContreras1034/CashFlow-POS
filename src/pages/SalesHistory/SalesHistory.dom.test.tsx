// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('../../utils/askConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()),
  playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));
vi.mock('../../utils/workerProfile', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/workerProfile')>()),
  getWorkerProfile: () => ({ id: 'w1', name: 'Vendedor Uno', role: 'Vendedor de ruta' }),
}));
const assignments = vi.hoisted(() => {
  const stores = [
    { id: 'T1', name: 'Tienda Ana', address: 'Calle 1', municipality: 'Cali', coordinates: [0, 0] },
    { id: 'T2', name: 'Panadería José María', address: 'Calle 2', municipality: 'Palmira', coordinates: [0, 0] },
  ];
  return { value: { assignments: {}, setAssignments: () => undefined, stores, workers: [], setWorkers: () => undefined, addStore: async () => undefined } };
});
vi.mock('../../context/StoreAssignments', () => ({ useStoreAssignments: () => assignments.value }));

import { getSale, listSales } from '../../services/sales.service';
import { getCapabilities, undoSale, undoSaleVerdict } from '../../services/mobileApp.service';
import { playFeedback } from '../../utils/actionFeedback';
import { ALL_CAPABILITIES } from '../../utils/pcCapabilities';
import { UNDO_REASON } from '../../utils/undoSale';
import SalesHistory from './SalesHistory';

setupDom();

const sale = (id: number, store: string, patch: Partial<SaleDetail> = {}) => ({
  id, status: 'completed', total: 420000, created_at: new Date().toISOString(), store_id: store, created_by: 'Vendedor Uno',
  customer_id: null, subtotal: 420000, discount: 0, tax: 0, items: [], payments: [], item_names: [], revision: 0, ...patch,
}) as unknown as SaleDetail;

beforeEach(() => {
  actAsAndroid();
  vi.mocked(getCapabilities).mockResolvedValue(ALL_CAPABILITIES);
  vi.mocked(listSales).mockResolvedValue({ data: [sale(7, 'T1') as unknown as Sale], total: 1, total_pages: 1, page: 1, page_size: 20, total_amount: 420000 });
  vi.mocked(getSale).mockResolvedValue(sale(7, 'T1'));
  vi.mocked(undoSaleVerdict).mockResolvedValue({ kind: 'can', expiresAt: Date.now() + 200_000 });
  vi.mocked(undoSale).mockResolvedValue(sale(7, 'T1', { status: 'cancelled', void_reason: UNDO_REASON }));
});

const open = async () => {
  const u = user();
  render(<MemoryRouter><SalesHistory /></MemoryRouter>);
  await u.click(await screen.findByText('#7'));
  return u;
};

describe('Historial de ventas: «Deshacer venta» (interacción real)', () => {
  it('en el detalle de una venta reciente: Deshacer → la anula una vez, recarga la lista y muestra el aviso', async () => {
    const u = await open();
    await u.click(await screen.findByRole('button', { name: /Deshacer venta \(quedan \d min\)/ }));
    await waitFor(() => expect(undoSale).toHaveBeenCalledTimes(1));
    expect(undoSale).toHaveBeenCalledWith(7);
    expect(await screen.findByTestId('undo-done')).toHaveTextContent('Venta #7 deshecha');
    expect(playFeedback).toHaveBeenCalledWith('success');
    await waitFor(() => expect(vi.mocked(listSales).mock.calls.length).toBeGreaterThan(1)); // la lista se recarga
    expect(screen.queryByRole('button', { name: /Deshacer venta/ })).not.toBeInTheDocument();
  });

  it('venta vieja o ya enviada: no hay botón Deshacer, se explica y «Editar venta» sigue disponible', async () => {
    vi.mocked(undoSaleVerdict).mockResolvedValue({ kind: 'sent' });
    await open();
    expect(await screen.findByTestId('undo-blocked')).toHaveTextContent(/ya viajó al administrador.*Editar venta/);
    expect(screen.queryByRole('button', { name: /Deshacer venta/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar venta' })).toBeInTheDocument();
  });
});

describe('Historial de ventas: buscador por tienda (QOE-13)', () => {
  const filterBy = async (u: ReturnType<typeof user>, text: string) => {
    await u.click(screen.getByRole('button', { name: /Filtros/ }));
    await u.type(screen.getByLabelText('Tienda'), text);
    await u.click(screen.getByRole('button', { name: 'Filtrar' }));
  };
  const lastFilter = () => vi.mocked(listSales).mock.calls[vi.mocked(listSales).mock.calls.length - 1][0] as { store_ids?: string[]; page?: number };

  it('sin tildes, sin mayúsculas y con todas las palabras: «jose panaderia» encuentra «Panadería José María»', async () => {
    const u = user();
    render(<MemoryRouter><SalesHistory /></MemoryRouter>);
    await screen.findByText('#7');
    expect(lastFilter().store_ids).toBeUndefined();
    await filterBy(u, 'JOSE panaderia');
    await waitFor(() => expect(lastFilter().store_ids).toEqual(['T2']));
    expect(lastFilter().page).toBe(1);
  });

  it('una palabra que no está en ninguna tienda manda lista vacía (no «todas»)', async () => {
    const u = user();
    render(<MemoryRouter><SalesHistory /></MemoryRouter>);
    await screen.findByText('#7');
    await filterBy(u, 'jose cali');
    await waitFor(() => expect(lastFilter().store_ids).toEqual([]));
  });

  it('«Limpiar» quita el buscador y vuelve a pedir todas las tiendas', async () => {
    const u = user();
    render(<MemoryRouter><SalesHistory /></MemoryRouter>);
    await screen.findByText('#7');
    await filterBy(u, 'tienda ana');
    await waitFor(() => expect(lastFilter().store_ids).toEqual(['T1']));
    await u.click(screen.getByRole('button', { name: 'Limpiar' }));
    await waitFor(() => expect(lastFilter().store_ids).toBeUndefined());
    expect(screen.getByLabelText('Tienda')).toHaveValue('');
    expect(within(document.body).getByText('#7')).toBeInTheDocument();
  });
});
