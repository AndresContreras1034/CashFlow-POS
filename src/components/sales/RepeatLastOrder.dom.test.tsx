// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import type { SaleDetail, VariantWithProduct } from '../../types';

vi.mock('../../services/sales.service', () => ({ listSales: vi.fn(), getSale: vi.fn() }));

import { getSale, listSales } from '../../services/sales.service';
import { RepeatLastOrder } from './RepeatLastOrder';

setupDom();

const variant = (id: number, name: string, price: number, stock: number): VariantWithProduct => ({
  id, product_id: id, attributes: {}, price, cost: 0, stock, stock_min: 0, allow_negative: false, is_active: true,
  created_at: '', updated_at: '', product_name: name, category_id: 1, category_name: 'General',
} as VariantWithProduct);
const item = (id: number, variantId: number, quantity: number, unitPrice: number) => ({ id, variant_id: variantId, quantity, unit_price: unitPrice, discount: 0 });
const lastSale = {
  id: 7, store_id: 'T1', status: 'completed', created_at: '2026-12-18T15:00:00.000Z', total: 3_000_000,
  items: [item(1, 10, 2, 1_000_000), item(2, 11, 1, 1_000_000)], payments: [], item_names: [],
} as unknown as SaleDetail;
const catalog = [variant(10, 'Arroz', 1_000_000, 50), variant(11, 'Leche', 1_000_000, 0)];

beforeEach(() => {
  vi.mocked(listSales).mockResolvedValue({ data: [{ id: 9, store_id: 'OTRA' }, { id: 7, store_id: 'T1' }], total_pages: 1 } as never);
  vi.mocked(getSale).mockResolvedValue(lastSale);
});

const mount = (props: Partial<Parameters<typeof RepeatLastOrder>[0]> = {}) => {
  const onApply = vi.fn();
  render(<RepeatLastOrder storeId="T1" catalog={catalog} cartEmpty refreshKey={null} onApply={onApply} {...props} />);
  return onApply;
};

describe('«Repetir último pedido» (interacción real)', () => {
  it('muestra el botón con la última venta de ESE negocio y, al tocarlo, carga el carrito', async () => {
    const u = user();
    const onApply = mount();
    const button = await screen.findByRole('button', { name: /Repetir último pedido · 18\/12 · 2 productos/ });
    expect(getSale).toHaveBeenCalledWith(7); // no la 9, que es de otro negocio
    await u.click(button);
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    // Leche no tiene stock: solo se carga el arroz, con 2 unidades al precio actual.
    expect(onApply.mock.calls[0][0]).toEqual([expect.objectContaining({ variant_id: 10, quantity: 2, unit_price: 1_000_000, discount: 0 })]);
    // Feedback del botón + aviso de lo que no se pudo repetir.
    expect(await screen.findByText(/Se agregaron 1 producto al carrito|Revisa los avisos/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Avisos del pedido repetido' })).toHaveTextContent('Leche: no hay en inventario');
  });

  it('con el carrito ocupado no se ofrece (no pisa un pedido a medias)', async () => {
    mount({ cartEmpty: false });
    await waitFor(() => expect(getSale).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Repetir último pedido/ })).not.toBeInTheDocument();
  });

  it('si no hay catálogo cargado el botón está deshabilitado', async () => {
    mount({ catalog: [] });
    expect(await screen.findByRole('button', { name: /Repetir último pedido/ })).toBeDisabled();
  });

  it('si ya no hay nada de lo anterior, avisa con error y no agrega nada', async () => {
    const u = user();
    const onApply = mount({ catalog: [variant(11, 'Leche', 1_000_000, 0)] });
    await u.click(await screen.findByRole('button', { name: /Repetir último pedido/ }));
    expect(await screen.findByText('No se pudo agregar nada: ya no hay esos productos.')).toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('negocio sin ventas anteriores: no dibuja nada', async () => {
    vi.mocked(listSales).mockResolvedValue({ data: [{ id: 9, store_id: 'OTRA' }], total_pages: 1 } as never);
    const { container } = render(<RepeatLastOrder storeId="T1" catalog={catalog} cartEmpty refreshKey={null} onApply={vi.fn()} />);
    await waitFor(() => expect(listSales).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('si el servicio falla la venta sigue (sin botón, sin romper)', async () => {
    vi.mocked(listSales).mockRejectedValue(new Error('sin base'));
    const { container } = render(<RepeatLastOrder storeId="T1" catalog={catalog} cartEmpty refreshKey={null} onApply={vi.fn()} />);
    await waitFor(() => expect(listSales).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
