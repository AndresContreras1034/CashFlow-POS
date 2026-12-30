// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom, user } from '../../test/dom';
import type { VariantWithProduct } from '../../types';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
vi.mock('../../services/inventory.service', () => ({ searchVariants: vi.fn(), findByBarcode: vi.fn(), getVariant: vi.fn() }));
vi.mock('../../services/sales.service', () => ({ createSale: vi.fn(), listSales: vi.fn(), getSale: vi.fn() }));
vi.mock('../../services/billing.service', () => ({ printSaleTicket: vi.fn() }));
vi.mock('../../services/customers.service', () => ({ getCustomer: vi.fn() }));
vi.mock('../../components/customers/CustomerPicker', () => ({ CustomerPicker: () => null }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  listSales: vi.fn(), listReports: vi.fn(), listCredits: vi.fn(), getCapabilities: vi.fn(), getPcDecimals: vi.fn(),
  undoSaleVerdict: vi.fn(), undoSale: vi.fn(),
}));
vi.mock('../../utils/askConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('../../hooks/useRouteOrder', () => ({ useRouteOrder: () => [] }));
vi.mock('../../utils/notifications', () => ({ notify: vi.fn() }));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()),
  playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));
vi.mock('../../utils/workerProfile', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/workerProfile')>()),
  getWorkerProfile: () => ({ id: 'w1', name: 'Vendedor Uno', role: 'Vendedor de ruta' }),
}));
const assignments = vi.hoisted(() => {
  const stores = [{ id: 'T1', name: 'Tienda Ana', address: 'Calle 1', municipality: 'Cali', coordinates: [0, 0] }];
  return { value: { assignments: { T1: 'w1' }, setAssignments: () => undefined, stores, workers: [], setWorkers: () => undefined, addStore: async () => undefined } };
});
vi.mock('../../context/StoreAssignments', () => ({ useStoreAssignments: () => assignments.value }));

import { searchVariants, getVariant } from '../../services/inventory.service';
import { getCapabilities, getPcDecimals, listCredits, listReports, listSales } from '../../services/mobileApp.service';
import { playFeedback } from '../../utils/actionFeedback';
import { ALL_CAPABILITIES } from '../../utils/pcCapabilities';
import { formatMoney } from '../../utils/format';
import Sales from './Sales';

// Pantalla pesada en jsdom: con la maquina cargada 5 s no alcanzan (fallo por tiempo, no por logica).
vi.setConfig({ testTimeout: 20000 });

setupDom();

const variant = (id: number, name: string, price: number, extra: Record<string, unknown> = {}): VariantWithProduct => ({
  id, product_id: id, attributes: {}, price, cost: 0, stock: 20, stock_milli: 20_000, stock_min: 0, allow_negative: false, is_active: true,
  created_at: '', updated_at: '', product_name: name, category_id: 1, category_name: 'General', ...extra,
} as VariantWithProduct);

const Where = () => <output data-testid="ruta">{useLocation().pathname}</output>;
const big = (n: number) => Array.from({ length: n }, (_, i) => variant(i + 1, i === 1500 ? 'Crema dental Colgate Triple Acción menta extra fresca 150 ml (caja ×12)' : `Producto ${i + 1}`, 150_000 + i));

beforeEach(() => {
  actAsAndroid();
  vi.mocked(getCapabilities).mockResolvedValue(ALL_CAPABILITIES);
  vi.mocked(getPcDecimals).mockResolvedValue(0);
  vi.mocked(listSales).mockResolvedValue({ data: [], total_pages: 1 } as never);
  vi.mocked(listReports).mockResolvedValue([]);
  vi.mocked(listCredits).mockResolvedValue([]);
});

async function open(catalog: VariantWithProduct[], results: VariantWithProduct[] = catalog) {
  vi.mocked(searchVariants).mockImplementation(async q => (q === '' ? catalog : results));
  vi.mocked(getVariant).mockImplementation(async id => catalog.find(v => v.id === id)!);
  const u = user();
  render(<MemoryRouter initialEntries={['/sales']}><Sales /><Where /></MemoryRouter>);
  await u.click(await screen.findByRole('button', { name: /Tienda Ana/ }));
  return u;
}


const rowOf = (name: RegExp) => screen.getByText(name).closest('li')!;

describe('Búsqueda → Agregar → Ver carrito (celular, 2.000 productos)', () => {
  it('cada resultado tiene «Agregar» con sonido; tocar la fila NO cambia la ruta; el carrito muestra la línea', async () => {
    const catalog = big(2000);
    const u = await open(catalog, [catalog[1500], catalog[3]]);
    expect(screen.getByTestId('ruta')).toHaveTextContent('/sales');
    // 2.000 productos: solo se dibuja la primera tanda.
    expect(within(screen.getByRole('list', { name: 'Productos' })).getAllByRole('listitem').length).toBeLessThan(100);
    await u.type(screen.getByLabelText('Buscar producto'), 'colgate');
    const results = await screen.findByRole('list', { name: 'Opciones de productos' });
    const items = within(results).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    for (const item of items) expect(within(item).getByRole('button', { name: /^Agregar / })).toBeEnabled();
    await u.click(within(results).getByText(/Colgate Triple/)); // la fila
    expect(screen.getByTestId('ruta')).toHaveTextContent('/sales');
    expect(screen.queryByRole('button', { name: /Ver carrito/ })).toBeNull();
    await u.click(within(rowOf(/Colgate Triple/)).getByRole('button', { name: /^Agregar / }));
    await waitFor(() => expect(playFeedback).toHaveBeenCalledWith('success'));
    const bar = await screen.findByRole('button', { name: /Ver carrito · 1/ });
    expect(bar.textContent?.replace(/\s/g, ' ')).toContain(formatMoney(150_000 + 1500).replace(/\s/g, ' ')); // total en la barra fija
    expect(screen.getByRole('list', { name: 'Opciones de productos' })).toBeInTheDocument(); // la lista sigue
    await u.click(bar);
    const cart = screen.getByText('Seguir vendiendo').closest('.sales-mobile-cart')!;
    expect(within(cart as HTMLElement).getByText(/Colgate Triple/)).toBeInTheDocument();
    expect(document.querySelector('.sales-page')).toHaveClass('sales-page--cart-open');
    expect(screen.getByTestId('ruta')).toHaveTextContent('/sales');
  });

  it('doble toque en «Agregar» suma UNA vez; otro toque después suma otra (cada toque = 1)', async () => {
    const catalog = big(50);
    const u = await open(catalog, [catalog[2]]);
    await u.type(screen.getByLabelText('Buscar producto'), 'producto');
    const add = await screen.findByRole('button', { name: 'Agregar Producto 3' });
    await u.dblClick(add);
    expect(await screen.findByRole('button', { name: /Ver carrito · 1/ })).toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: /Ver carrito/ }));
    expect(screen.getByDisplayValue('1')).toBeInTheDocument();
  });

  it('el pedido sigue ahí al salir de la pantalla y volver (botón Atrás)', async () => {
    const u = await open(big(5));
    await u.click(await screen.findByRole('button', { name: /Producto 2/ }));
    cleanup();
    render(<MemoryRouter initialEntries={['/sales']}><Sales /><Where /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: /Ver carrito · 1/ })).toBeInTheDocument();
  });

  it('desde el catálogo cada toque suma 1 como siempre', async () => {
    const u = await open(big(5));
    const row = await screen.findByRole('button', { name: /Producto 2/ });
    await u.click(row);
    await u.click(row);
    await u.click(await screen.findByRole('button', { name: /Ver carrito/ }));
    expect(screen.getByDisplayValue('2')).toBeInTheDocument();
  });

  it('productos raros (sin nombre, sin precio, NaN, milésimas, desactivados) no dejan la pantalla en blanco', async () => {
    const raros = [
      variant(1, null as never, 1000), variant(2, 'Sin precio', null as never), variant(3, 'NaN', NaN),
      variant(4, 'Caja ×12', 3333, { fractional: true, stock_milli: 2_500 }), variant(5, 'Desactivado', 100, { is_active: false, stock: 0, stock_milli: 0 }),
      variant(6, 'Con attrs', 100, { attributes: null }),
    ];
    const u = await open(raros);
    for (const li of within(screen.getByRole('list', { name: 'Productos' })).getAllByRole('listitem')) await u.click(within(li).getByRole('button'));
    await u.click(await screen.findByRole('button', { name: /Ver carrito/ }));
    expect(screen.getByText('Seguir vendiendo')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('ErrorBoundary del carrito', () => {
  it('si algo falla al dibujar muestra el motivo y «Reintentar» en vez de quedar en blanco', async () => {
    const { ErrorBoundary } = await import('../../components/ui/ErrorBoundary');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let boom = true;
    const Bomb = () => { if (boom) throw new Error('línea corrupta'); return <p>Carrito sano</p>; };
    const u = user();
    render(<ErrorBoundary label="el carrito"><Bomb /></ErrorBoundary>);
    expect(screen.getByRole('alert')).toHaveTextContent(/No se pudo mostrar el carrito.*línea corrupta/);
    boom = false;
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(screen.getByText('Carrito sano')).toBeInTheDocument();
    spy.mockRestore();
  });
});
