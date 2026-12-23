import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.mock('../../services/suppliers.service', () => ({
  listSuppliers: vi.fn(),
  applySupplierImport: vi.fn(),
  previewSupplierImport: vi.fn(),
}));
vi.mock('../../services/supplierPurchases.service', () => ({
  createSupplierPurchase: vi.fn(),
  listSupplierPurchaseCatalog: vi.fn(),
  searchPurchaseVariants: vi.fn(),
}));

import inventorySource from '../../pages/Inventory/Inventory.tsx?raw';
import flowSource from './SupplierEntryFlow.tsx?raw';
import { SupplierEntryFlow } from './SupplierEntryFlow';
import { SupplierPurchaseDialog } from './SupplierPurchaseDialog';
import { purchaseCreatedNotice } from '../../utils/supplierPurchase';

const money = (n: number) => `$${n}`;
const detail = (over: Record<string, unknown> = {}, qty = [3, 2]) => ({
  already_registered: false,
  purchase: { id: 7, debt_id: null, total: 50000, supplier_name: 'Dulces SA' },
  items: qty.map(quantity => ({ quantity })),
  ...over,
}) as unknown as Parameters<typeof purchaseCreatedNotice>[0];

const noop = () => undefined;

describe('U-01 · Inventario → «Entrada por proveedor»', () => {
  it('renderiza el botón de entrada y no abre nada hasta pulsarlo', () => {
    const html = renderToStaticMarkup(
      <SupplierEntryFlow today="2026-12-23" currencyDecimals={0} notify={noop} onStockChanged={noop} />,
    );
    expect(html).toContain('Entrada por proveedor');
    expect(html).toContain('data-testid="supplier-entry-open"');
    expect(html).not.toContain('supplier-purchase-grid');
  });

  it('el diálogo en modo inventario pide el proveedor primero (paso 1)', () => {
    const html = renderToStaticMarkup(
      <SupplierPurchaseDialog mode="inventory" today="2026-12-23" currencyDecimals={0} onClose={noop} onCreated={noop} />,
    );
    expect(html).toContain('Entrada por proveedor');
    expect(html).toContain('Elige un proveedor');
    expect(html).toContain('Elige un proveedor para ver sus productos.');
  });

  it('es el MISMO diálogo que Proveedores → Nueva compra (solo cambia el modo)', () => {
    const html = renderToStaticMarkup(
      <SupplierPurchaseDialog today="2026-12-23" currencyDecimals={0} onClose={noop} onCreated={noop} />,
    );
    expect(html).toContain('Nueva compra a proveedor');
    expect(html).toContain('supplier-purchase-grid');
  });

  it('con proveedor fijo el selector no se puede cambiar', () => {
    const html = renderToStaticMarkup(
      <SupplierPurchaseDialog mode="inventory" initialSupplierId={4} lockSupplier today="2026-12-23" currencyDecimals={0} onClose={noop} onCreated={noop} />,
    );
    expect(html).toMatch(/<select[^>]*disabled/);
  });

  it('el aviso es el mismo para ambas entradas: unidades, deuda y reintento idempotente', () => {
    expect(purchaseCreatedNotice(detail(), money)).toBe('Compra #7 registrada: 5 unidades sumadas al inventario.');
    expect(purchaseCreatedNotice(detail({}, [1]), money)).toContain('1 unidad sumadas');
    expect(purchaseCreatedNotice(detail({ purchase: { id: 7, debt_id: 9, total: 50000, supplier_name: 'Dulces SA' } }), money))
      .toContain('Deuda de $50000 con Dulces SA.');
    expect(purchaseCreatedNotice(detail({ already_registered: true }), money))
      .toBe('La compra #7 ya estaba registrada; no se sumó stock otra vez');
  });

  it('no hay segundo camino de ingreso de stock: Inventario no llama al servicio de compras', () => {
    for (const src of [inventorySource, flowSource.replace(/\/\*[\s\S]*?\*\//g, '')]) {
      expect(src).not.toMatch(/createSupplierPurchase|create_supplier_purchase|invoke\(/);
    }
    expect(inventorySource).toContain('SupplierEntryFlow');
  });
});
