// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import type { PendingLine, PurchaseItem, PurchaseList, PurchaseReceipt } from '../../types/purchases';

vi.mock('../../services/purchases.service', () => ({
  getPurchaseReceiving: vi.fn(), receivePurchaseList: vi.fn(), receivePurchasePartial: vi.fn(),
}));

import { getPurchaseReceiving } from '../../services/purchases.service';
import { PurchaseReceiveDialog } from './PurchaseReceiveDialog';

setupDom();

const list = { id: 4, title: 'Pedido', status: 'ordered' } as PurchaseList;
const item = {
  item_id: 1, variant_id: 11, product_id: 2, product_name: 'Gomitas', brand: null, attributes: {}, sku: null, barcode: null,
  category_name: 'Dulces', stock: 5, stock_min: 0, stock_status: 'ok', quantity: 10, cost: 50_000, supplier: null,
} as unknown as PurchaseItem;
const line: PendingLine = { item_id: 1, variant_id: 11, product_name: 'Gomitas', ordered: 10, received: 6, pending: 4 };
const receipt = { id: 1, units: 6 } as PurchaseReceipt;
const mount = () => render(<PurchaseReceiveDialog list={list} items={[item]} currencyDecimals={0} onClose={vi.fn()} onReceived={vi.fn()} />);

describe('Recibir compra: primero se sabe qué ya llegó', () => {
  it('mientras comprueba no deja avanzar; luego parte de lo que falta', async () => {
    let resolve!: (value: [PendingLine[], PurchaseReceipt[]]) => void;
    vi.mocked(getPurchaseReceiving).mockReturnValue(new Promise(done => { resolve = done; }));
    mount();
    expect(screen.getByRole('button', { name: 'Comprobando…' })).toBeDisabled();
    resolve([[line], [receipt]]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revisar' })).toBeEnabled());
    expect(screen.getByLabelText('Cantidad recibida de Gomitas')).toHaveValue(4);
  });

  it('si la comprobación falla, escribir una cantidad no borra el aviso ni desbloquea; reintentar sí', async () => {
    vi.mocked(getPurchaseReceiving).mockRejectedValueOnce(new Error('sin base')).mockResolvedValueOnce([[line], [receipt]]);
    const u = user();
    mount();
    expect(await screen.findByText(/No se pudo comprobar lo que ya recibiste/)).toBeInTheDocument();
    const quantity = screen.getByLabelText('Cantidad recibida de Gomitas');
    await u.clear(quantity);
    await u.type(quantity, '3');
    expect(screen.getByText(/No se pudo comprobar lo que ya recibiste/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revisar' })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revisar' })).toBeEnabled());
    expect(quantity).toHaveValue(4);
  });
});
