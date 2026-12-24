// @vitest-environment jsdom
// QOE-13: el buscador de Fiados encuentra por nombre, teléfono y barrio, sin tildes ni mayúsculas.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import { FiadosView } from './Fiados';
import { buildCreditRows } from '../../utils/credits';
import type { SaleDetail } from '../../types';
import type { RouteStore } from '../../utils/routeStores';
import { storeSearchText } from '../../utils/storePicker';

setupDom();

const sale = (id: number, creditId: string, store: string): SaleDetail => ({
  id, store_id: store, status: 'completed', created_at: '2026-12-20T15:00:00.000Z', items: [], payments: [], item_names: [],
  credit: { id: creditId, amount: 100_000, due_date: null, note: null },
} as unknown as SaleDetail);
const rows = buildCreditRows([sale(1, 'c1', 'T1'), sale(2, 'c2', 'T2'), sale(3, 'c3', 'T3')], [], '2026-12-22');
const base = { coordinates: [0, 0] as [number, number], address: 'Calle 1', municipality: 'Fusa' };
const stores = new Map<string, RouteStore>([
  ['T1', { ...base, id: 'T1', name: 'La Esquina', phone: '300 123 4567', neighborhood: 'Santa Íñez' }],
  ['T2', { ...base, id: 'T2', name: 'El Faro', phone: '311 555 0000', neighborhood: 'Centro' }],
  ['T3', { ...base, id: 'T3', name: 'Don Pepe' }],
]);

const mount = () => render(
  <FiadosView
    rows={rows} storeName={id => (id ? stores.get(id)?.name : undefined) ?? 'Tienda eliminada'}
    storeText={id => { const store = id ? stores.get(id) : undefined; return store ? storeSearchText(store) : 'Tienda eliminada'; }}
    canPay today="2026-12-22" filter="open" onFilter={vi.fn()} openId={null} onOpen={vi.fn()} onPay={vi.fn()}
  />,
);

describe('Fiados: buscador', () => {
  it('por nombre sin tildes ni mayúsculas, por teléfono (con o sin espacios) y por barrio', async () => {
    mount();
    const box = screen.getByRole('searchbox', { name: 'Buscar tienda, teléfono o barrio' });
    const shown = () => ['La Esquina', 'El Faro', 'Don Pepe'].filter(name => screen.queryByRole('heading', { name }));
    expect(shown()).toHaveLength(3);
    await user().type(box, 'ESQUINA');
    expect(shown()).toEqual(['La Esquina']);
    await user().clear(box); await user().type(box, '3115550000');
    expect(shown()).toEqual(['El Faro']);
    await user().clear(box); await user().type(box, 'santa inez');
    expect(shown()).toEqual(['La Esquina']);
    await user().clear(box); await user().type(box, 'zzz');
    expect(shown()).toEqual([]);
    expect(screen.getByText('Ninguna tienda con esa búsqueda')).toBeInTheDocument();
  });
});
