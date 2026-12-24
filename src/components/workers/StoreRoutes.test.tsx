import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./WorkerStoresMap', () => ({ WorkerStoresMap: () => null }));

import { StoreRoutes } from './StoreRoutes';

const stores = [
  { id: '1', name: 'Tienda Uno', address: 'Calle 1, Girardot', municipality: 'Girardot', coordinates: null, workerId: null },
  { id: '2', name: 'Tienda Dos', address: 'Calle 2, Melgar', municipality: 'Melgar', coordinates: null, workerId: null },
];
const base = { workers: [], workdays: [], stores, phones: [], onAssign: () => undefined, filter: 'all', onFilterChange: () => undefined };

describe('ADM-13 · reasignar tiendas en lote', () => {
  it('con onAssignMany ofrece elegir tiendas; sin él, la lista queda como antes', () => {
    const batch = renderToString(<StoreRoutes {...base} onAssignMany={() => undefined} />);
    expect(batch).toContain('Elegir las 2 que se ven');
    expect(batch).toContain('Elegir Tienda Uno');
    const plain = renderToString(<StoreRoutes {...base} />);
    expect(plain).not.toContain('Elegir las');
    expect(plain).not.toContain('Elegir Tienda Uno');
  });
});
