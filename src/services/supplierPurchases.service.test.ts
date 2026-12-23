import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { searchPurchaseVariants } from './supplierPurchases.service';

describe('búsqueda de productos de la compra (U-02)', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue([]);
  });

  it('manda el proveedor para que el servidor filtre solo sus productos vinculados', async () => {
    await searchPurchaseVariants('gomitas', 15, 4);
    expect(invoke).toHaveBeenCalledWith('search_purchase_variants', {
      dto: { query: 'gomitas', limit: 15, supplier_id: 4 },
    });
  });

  it('sin proveedor manda null (compatibilidad: todo el inventario)', async () => {
    await searchPurchaseVariants('gomitas');
    expect(invoke).toHaveBeenCalledWith('search_purchase_variants', {
      dto: { query: 'gomitas', limit: 15, supplier_id: null },
    });
  });
});
