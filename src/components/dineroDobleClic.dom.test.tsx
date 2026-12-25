// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../test/dom';

vi.mock('../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('../utils/confirm', () => ({ askConfirm: vi.fn().mockResolvedValue(true) }));
vi.mock('../utils/preferences', () => ({ actorField: () => ({}) }));
vi.mock('../utils/municipios', () => ({ listaMunicipios: () => [] }));
vi.mock('../services/fiados.service', () => ({
  previewCustomerFiadoPayment: vi.fn(), registerCustomerFiadoPayment: vi.fn(),
}));
vi.mock('../services/customers.service', () => ({
  findDuplicateCustomers: vi.fn(), mergeCustomers: vi.fn(), previewCustomerImport: vi.fn(), applyCustomerImport: vi.fn(),
}));
vi.mock('../services/stocktake.service', () => ({
  applyStocktake: vi.fn(), cancelStocktake: vi.fn(), findStocktakeLineByCode: vi.fn(), getCurrentStocktake: vi.fn(),
  getStocktakeReview: vi.fn(), incrementStocktakeCount: vi.fn(), listStocktakeLines: vi.fn(), setStocktakeCount: vi.fn(),
  startStocktake: vi.fn(),
}));
vi.mock('../services/inventory.service', () => ({ listCategories: vi.fn().mockResolvedValue([]) }));

import { playSound } from '../utils/sound';
import * as fiados from '../services/fiados.service';
import * as customers from '../services/customers.service';
import * as stocktake from '../services/stocktake.service';
import { CustomerPaymentModal } from './fiados/CustomerPaymentModal';
import { CustomerDuplicatesDialog } from './customers/CustomerDuplicatesDialog';
import { CustomerImportDialog } from './customers/CustomerImportDialog';
import { StocktakePanel } from './inventory/StocktakePanel';
import type { CustomerPaymentPlan } from '../types/fiados';

setupDom();

/** Una promesa que la prueba resuelve a mano, para dejar la acción «en vuelo» durante el doble clic. */
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const plan = (applied: boolean): CustomerPaymentPlan => ({
  customer_id: 1, customer_name: 'Ana', total_balance: 100_000, amount: 40_000, applied, balance_after: 60_000,
  allocations: [{ fiado_id: 3, credit_date: '2026-12-01', applied: 40_000, balance_after: 60_000 }],
} as CustomerPaymentPlan);

describe('dinero: un doble clic = una sola llamada (y el error se ve junto al botón)', () => {
  it('Abonar por cliente: doble clic en «Registrar abono» registra UNA vez y muestra el resultado', async () => {
    const u = user();
    vi.mocked(fiados.previewCustomerFiadoPayment).mockResolvedValue(plan(false));
    const pay = deferred<CustomerPaymentPlan>();
    vi.mocked(fiados.registerCustomerFiadoPayment).mockReturnValue(pay.promise);
    const onApplied = vi.fn();
    render(<CustomerPaymentModal customerId={1} customerName="Ana" balance={100_000} decimals={0} onClose={vi.fn()} onApplied={onApplied} />);
    await u.type(screen.getByLabelText('Importe del abono'), '40000');
    await u.click(screen.getByRole('button', { name: 'Ver reparto' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Registrar abono' })).toBeEnabled());
    await u.dblClick(screen.getByRole('button', { name: 'Registrar abono' }));
    expect(fiados.registerCustomerFiadoPayment).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Registrando…' })).toBeDisabled();
    pay.resolve(plan(true));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(fiados.registerCustomerFiadoPayment).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Así quedó repartido/)).toBeInTheDocument();
  });

  it('Abonar por cliente: si falla, el motivo sale junto al botón, suena el error y se puede reintentar', async () => {
    const u = user();
    vi.mocked(fiados.previewCustomerFiadoPayment).mockResolvedValue(plan(false));
    vi.mocked(fiados.registerCustomerFiadoPayment).mockRejectedValueOnce(new Error('Sin conexión')).mockResolvedValueOnce(plan(true));
    render(<CustomerPaymentModal customerId={1} customerName="Ana" balance={100_000} decimals={0} onClose={vi.fn()} onApplied={vi.fn()} />);
    await u.type(screen.getByLabelText('Importe del abono'), '40000');
    await u.click(screen.getByRole('button', { name: 'Ver reparto' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Registrar abono' })).toBeEnabled());
    await u.click(screen.getByRole('button', { name: 'Registrar abono' }));
    expect(await screen.findByText(/No se registró el abono: Sin conexión/)).toBeInTheDocument();
    expect(playSound).toHaveBeenCalledWith('error');
    await u.click(screen.getByRole('button', { name: 'Registrar abono' }));
    await waitFor(() => expect(fiados.registerCustomerFiadoPayment).toHaveBeenCalledTimes(2));
    const [first, retry] = vi.mocked(fiados.registerCustomerFiadoPayment).mock.calls.map(([, dto]) => dto.idempotency_key);
    expect(first).toBeTruthy();
    expect(retry).toBe(first);
  });

  it('Fusionar duplicados: doble clic fusiona UNA vez', async () => {
    const u = user();
    const brief = (id: number, name: string, sales: number) => ({
      id, name, phone: '300', address: null, created_by: 'ana', created_at: '2026-12-01T10:00:00', sales_count: sales, fiados_count: 0, is_active: true,
    });
    vi.mocked(customers.findDuplicateCustomers).mockResolvedValue({
      customers: [brief(1, 'La Esperanza', 9), brief(2, 'Esperanza', 0)],
      groups: [{ members: [1, 2], reasons: ['phone'] }],
    });
    const merge = deferred<Awaited<ReturnType<typeof customers.mergeCustomers>>>();
    vi.mocked(customers.mergeCustomers).mockReturnValue(merge.promise);
    const onMerged = vi.fn();
    render(<CustomerDuplicatesDialog onClose={vi.fn()} onMerged={onMerged} />);
    const button = await screen.findByRole('button', { name: 'Fusionar en el elegido' });
    await u.dblClick(button);
    await waitFor(() => expect(customers.mergeCustomers).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'Fusionando…' })).toBeDisabled();
    merge.resolve({ keep_id: 1, drop_id: 2, filled: [], moved: { sales: 0, fiados: 0, visits: 0, linked_stores: 0, route_assignment: 0, delivery_stops: 0, agenda_items: 0 } });
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
    expect(customers.mergeCustomers).toHaveBeenCalledTimes(1);
    expect(customers.mergeCustomers).toHaveBeenCalledWith(expect.objectContaining({ keep_id: 1, drop_id: 2 }));
  });

  it('Importar tiendas: doble clic en «Aplicar» importa UNA vez', async () => {
    const u = user();
    const preview = {
      rows: [{ line: 2, name: 'Tienda A', address: null, phone: null, status: 'new' as const, error: null }],
      new_customers: 1, existing_customers: 0, duplicate_rows: 0, error_rows: 0, can_apply: true,
    };
    vi.mocked(customers.previewCustomerImport).mockResolvedValue(preview);
    const apply = deferred<Awaited<ReturnType<typeof customers.applyCustomerImport>>>();
    vi.mocked(customers.applyCustomerImport).mockReturnValue(apply.promise);
    const onApplied = vi.fn();
    render(<CustomerImportDialog onClose={vi.fn()} onApplied={onApplied} />);
    fireEvent.change(screen.getByLabelText('Lista de tiendas'), { target: { value: 'nombre\nTienda A' } });
    await u.click(screen.getByRole('button', { name: 'Vista previa' }));
    const applyButton = await screen.findByRole('button', { name: 'Aplicar (1 tiendas)' });
    await waitFor(() => expect(applyButton).toBeEnabled());
    await u.dblClick(applyButton);
    expect(customers.applyCustomerImport).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Importando…' })).toBeDisabled();
    apply.resolve({ applied: true, created: 1, skipped: 0, preview });
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(customers.applyCustomerImport).toHaveBeenCalledTimes(1);
  });

  it('Importar tiendas: si el servidor no aplica nada, el motivo se ve junto al botón', async () => {
    const u = user();
    const preview = {
      rows: [{ line: 2, name: 'Tienda A', address: null, phone: null, status: 'new' as const, error: null }],
      new_customers: 1, existing_customers: 0, duplicate_rows: 0, error_rows: 0, can_apply: true,
    };
    vi.mocked(customers.previewCustomerImport).mockResolvedValue(preview);
    vi.mocked(customers.applyCustomerImport).mockRejectedValueOnce(new Error('BD ocupada'));
    render(<CustomerImportDialog onClose={vi.fn()} onApplied={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Lista de tiendas'), { target: { value: 'nombre\nTienda A' } });
    await u.click(screen.getByRole('button', { name: 'Vista previa' }));
    const applyButton = await screen.findByRole('button', { name: 'Aplicar (1 tiendas)' });
    await waitFor(() => expect(applyButton).toBeEnabled());
    await u.click(applyButton);
    expect(await screen.findByText(/No se importó nada: BD ocupada/)).toBeInTheDocument();
  });

  const openStocktake = () => {
    const open = {
      id: 7, category_id: null, category_name: null, status: 'counting' as const, notes: null, created_by: 'ana',
      created_at: '2026-12-01', applied_at: null, cancelled_at: null, total_lines: 2, counted_lines: 2,
    };
    vi.mocked(stocktake.getCurrentStocktake).mockResolvedValue(open);
    vi.mocked(stocktake.listStocktakeLines).mockResolvedValue({ data: [], total: 0, page: 1, page_size: 8, total_pages: 1 } as never);
    vi.mocked(stocktake.getStocktakeReview).mockResolvedValue({
      stocktake: open, summary: { uncounted: 0, matching: 1, with_difference: 1, surplus_units: 0, shortage_units: 2, moved_during_count: 0 },
      lines: [{
        variant_id: 1, product_name: 'Gaseosa', attributes: {}, sku: null, barcode: null, expected_stock: 10, current_stock: 10,
        counted_stock: 8, difference: -2, moved_during_count: false,
      }],
    });
  };

  it('Aplicar conteo: doble clic ajusta el inventario UNA vez', async () => {
    const u = user();
    openStocktake();
    const apply = deferred<{ adjusted: number; unchanged: number; uncounted: number }>();
    vi.mocked(stocktake.applyStocktake).mockReturnValue(apply.promise);
    const onApplied = vi.fn();
    render(<StocktakePanel onApplied={onApplied} />);
    await u.click(await screen.findByRole('button', { name: 'Revisar diferencias' }));
    const applyButton = await screen.findByRole('button', { name: 'Aplicar ajustes' });
    await waitFor(() => expect(applyButton).toBeEnabled());
    await u.dblClick(applyButton);
    await waitFor(() => expect(stocktake.applyStocktake).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'Aplicando…' })).toBeDisabled();
    vi.mocked(stocktake.getCurrentStocktake).mockResolvedValue(null);
    apply.resolve({ adjusted: 1, unchanged: 1, uncounted: 0 });
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(stocktake.applyStocktake).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Listo: 1 ajustados, 1 sin cambio')).toBeInTheDocument();
  });

  it('Aplicar conteo: si falla, el error sale junto al botón y no se pierde la revisión', async () => {
    const u = user();
    openStocktake();
    vi.mocked(stocktake.applyStocktake).mockRejectedValueOnce(new Error('Stock cambió'));
    render(<StocktakePanel />);
    await u.click(await screen.findByRole('button', { name: 'Revisar diferencias' }));
    const applyButton = await screen.findByRole('button', { name: 'Aplicar ajustes' });
    await waitFor(() => expect(applyButton).toBeEnabled());
    await u.click(applyButton);
    expect(await screen.findByText(/No se aplicó el conteo: Stock cambió/)).toBeInTheDocument();
    expect(playSound).toHaveBeenCalledWith('error');
    expect(screen.getByRole('button', { name: 'Aplicar ajustes' })).toBeEnabled();
  });
});
