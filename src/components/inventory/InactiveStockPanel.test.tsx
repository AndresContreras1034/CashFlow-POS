import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/inventory.service', () => ({ listInactiveStock: vi.fn(() => new Promise(() => undefined)) }));

import { InactiveStockPanel } from './InactiveStockPanel';

describe('ADM-15 · inactivos con stock', () => {
  it('muestra «Cargando…» mientras llega el informe', () => {
    expect(renderToString(<InactiveStockPanel />)).toContain('Cargando');
  });
});
