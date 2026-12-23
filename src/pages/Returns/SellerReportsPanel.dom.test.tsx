// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import type { SellerReport } from '../../types/sellerReports';

vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('./NewReturnModal', () => ({ NewReturnModal: () => null }));
vi.mock('../../services/sellerReports.service', () => ({
  listSellerReturnReports: vi.fn(),
  listRejectedSellerReturnReports: vi.fn().mockResolvedValue([]),
  validateSellerReturnReport: vi.fn(),
  resolveSellerReturnReport: vi.fn(),
  returnMoneyForSellerReport: vi.fn(),
  unlinkSellerReturnReport: vi.fn(),
  linkSellerReturnReport: vi.fn(),
  searchSalesForReturnReport: vi.fn(),
}));

import * as service from '../../services/sellerReports.service';
import { SellerReportsPanel } from './SellerReportsPanel';

setupDom();
beforeEach(() => {
  for (const fn of [service.validateSellerReturnReport, service.returnMoneyForSellerReport, service.unlinkSellerReturnReport,
    service.linkSellerReturnReport, service.searchSalesForReturnReport, service.resolveSellerReturnReport]) vi.mocked(fn).mockReset();
});

const base: SellerReport = {
  id: 7, report_id: 'r7', worker_id: 'w1', worker_name: 'Ana', store_id: 's1', store_name: 'Tienda Sol',
  customer_id: null, report_date: '2026-12-20', reported_at: '2026-12-20T10:00:00Z', reason_code: 'regret' as never,
  note: null, status: 'pendiente', sale_return_id: null, handled_by: null, handled_at: null, handled_note: null,
  validation_status: 'por_validar', validated_by: null, validated_at: null, validation_note: null,
  stock_applied: false, kind: 'return', sale_id: null, sale_number: null, sale_local_id: null, sale_invoice: null,
  sale_created_at: null, sale_total: null, sale_link: 'none', linked_by: null, linked_at: null, money_returned: false,
  items: [{ id: 1, product_id: 'p1', name: 'Gomitas', quantity: 3, variant_id: 11, variant_name: 'Gomitas x1' }],
};

const mount = async (report: SellerReport) => {
  vi.mocked(service.listSellerReturnReports).mockResolvedValue({
    data: [report], total: 1, page: 1, total_pages: 1, pending_total: 1, workers: [],
  });
  const u = user();
  render(<SellerReportsPanel onPendingChange={() => undefined} onReturnCreated={() => undefined} />);
  await u.click(await screen.findByText('Tienda Sol'));
  return { u, dialog: await screen.findByRole('dialog') };
};

describe('SellerReportsPanel: modal con progreso, error visible dentro y sin doble acción', () => {
  it('aceptar: doble clic llama UNA vez, muestra «Aceptando…» y al terminar cierra el modal', async () => {
    let finish!: () => void;
    vi.mocked(service.validateSellerReturnReport).mockImplementation(() => new Promise(resolve => { finish = () => resolve(base); }));
    const { u, dialog } = await mount(base);
    await u.dblClick(within(dialog).getByRole('button', { name: 'Aceptar y reponer 3 unidades' }));
    expect(service.validateSellerReturnReport).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole('button', { name: /Aceptando…/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Rechazar' })).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(/Devolución aceptada: 3 unidades/)).toBeInTheDocument();
  });

  it('aceptar con error: el aviso sale DENTRO del modal (role=alert) y se puede reintentar', async () => {
    vi.mocked(service.validateSellerReturnReport).mockRejectedValueOnce(new Error('Sin conexión con la base'));
    const { u, dialog } = await mount(base);
    await u.click(within(dialog).getByRole('button', { name: 'Aceptar y reponer 3 unidades' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Sin conexión con la base');
    expect(within(dialog).getByRole('button', { name: 'Aceptar y reponer 3 unidades' })).toBeEnabled();
    vi.mocked(service.validateSellerReturnReport).mockResolvedValueOnce(base);
    await u.click(within(dialog).getByRole('button', { name: 'Aceptar y reponer 3 unidades' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(service.validateSellerReturnReport).toHaveBeenCalledTimes(2);
  });

  it('rechazar con error: «Rechazando…» y alerta dentro del modal', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(service.validateSellerReturnReport).mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const { u, dialog } = await mount(base);
    await u.type(within(dialog).getByLabelText(/Nota/), 'mal estado');
    await u.dblClick(within(dialog).getByRole('button', { name: 'Rechazar' }));
    expect(within(dialog).getByRole('button', { name: /Rechazando…/ })).toBeDisabled();
    fail(new Error('No se pudo rechazar'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No se pudo rechazar');
    expect(service.validateSellerReturnReport).toHaveBeenCalledTimes(1);
    expect(service.validateSellerReturnReport).toHaveBeenCalledWith(7, expect.objectContaining({ decision: 'rejected', note: 'mal estado' }));
  });

  it('registrar devolución de dinero: doble clic una sola vez; con error se ve dentro del modal', async () => {
    const accepted: SellerReport = {
      ...base, validation_status: 'accepted', sale_link: 'linked', sale_id: 5,
      items: [{ ...base.items[0], accepted_qty: 3 }],
    };
    let fail!: (e: Error) => void;
    vi.mocked(service.returnMoneyForSellerReport).mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const { u, dialog } = await mount(accepted);
    await u.dblClick(within(dialog).getByRole('button', { name: 'Registrar devolución de dinero' }));
    expect(service.returnMoneyForSellerReport).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole('button', { name: /Registrando…/ })).toBeDisabled();
    fail(new Error('La venta ya tiene otra devolución'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('La venta ya tiene otra devolución');
    expect(within(dialog).getByRole('button', { name: 'Registrar devolución de dinero' })).toBeEnabled();
  });

  it('dejar sin venta: error visible dentro del modal', async () => {
    vi.mocked(service.unlinkSellerReturnReport).mockRejectedValueOnce(new Error('No se pudo desvincular'));
    const { u, dialog } = await mount({ ...base, sale_link: 'pending', sale_local_id: 9 });
    await u.click(within(dialog).getByRole('button', { name: 'Dejar sin venta' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No se pudo desvincular');
  });

  it('vincular: doble clic una vez («Vinculando…») y el error sale en el modal de vincular', async () => {
    vi.mocked(service.searchSalesForReturnReport).mockResolvedValue([
      { id: 40, invoice: 'F-40', local_id: 1, created_at: '2026-12-19T09:00:00Z', total: 12000, customer_id: null, customer_name: 'Tienda Sol', same_customer: true },
    ]);
    let fail!: (e: Error) => void;
    vi.mocked(service.linkSellerReturnReport).mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const { u } = await mount(base);
    await u.click(screen.getByRole('button', { name: 'Vincular a venta…' }));
    const linkDialog = (await screen.findAllByRole('dialog')).find(d => within(d).queryByText('Vincular a una venta'))!;
    await u.dblClick(await within(linkDialog).findByRole('button', { name: 'Vincular' }));
    expect(service.linkSellerReturnReport).toHaveBeenCalledTimes(1);
    expect(within(linkDialog).getByRole('button', { name: /Vinculando…/ })).toBeDisabled();
    fail(new Error('La venta no es del mismo vendedor'));
    expect(await within(linkDialog).findByRole('alert')).toHaveTextContent('La venta no es del mismo vendedor');
    expect(within(linkDialog).getByRole('button', { name: 'Vincular' })).toBeEnabled();
  });
});
