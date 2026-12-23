import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.mock('../../services/suppliers.service', () => ({
  applySupplierImport: vi.fn(),
  previewSupplierImport: vi.fn(),
}));

import { PurchaseLinesTable } from './PurchaseLinesTable';
import { PurchaseRemoveButton } from './PurchaseRemoveButton';
import { SupplierImportDialog } from './SupplierImportDialog';
import { validateDraft, type DraftLine } from '../../utils/supplierPurchase';

const row = (over: Partial<DraftLine>): DraftLine => ({
  key: 'k',
  variantId: 1,
  name: 'Gomitas',
  detail: '',
  stock: 3,
  packs: [],
  presentationId: null,
  quantity: '',
  unitCost: '1000',
  ...over,
});

const render = (rows: DraftLine[], mode: 'purchase' | 'inventory') =>
  renderToStaticMarkup(
    <PurchaseLinesTable
      rows={rows}
      allRows={rows}
      validation={validateDraft(rows, 0, { skipEmpty: mode === 'inventory' })}
      decimals={0}
      disabled={false}
      mode={mode}
      onChange={() => undefined}
      onRemove={() => undefined}
      onAddPresentation={() => undefined}
    />,
  );

describe('F-02 · botón ✕ Quitar en cada fila', () => {
  it('«Entrada por proveedor»: TODAS las filas, también las del catálogo, tienen ✕ Quitar', () => {
    const html = render(
      [
        row({ key: 'a', variantId: 1, name: 'Gomitas', origin: 'catalog' }),
        row({ key: 'b', variantId: 2, name: 'Chocolates', origin: 'catalog' }),
        row({ key: 'c', variantId: 3, name: 'Galletas', origin: 'added', quantity: '2' }),
      ],
      'inventory',
    );
    for (const name of ['Gomitas', 'Chocolates', 'Galletas']) {
      expect(html).toContain(`aria-label="Quitar ${name}"`);
    }
    expect(html.match(/✕/g)).toHaveLength(3);
    expect(html).toContain('Quitar de la compra');
  });

  it('factura normal: también', () => {
    const html = render([row({ key: 'a', quantity: '1', origin: 'added' })], 'purchase');
    expect(html).toContain('aria-label="Quitar Gomitas"');
  });

  it('el botón es type=button (no envía formularios) y se deshabilita mientras se guarda', () => {
    const on = renderToStaticMarkup(
      <PurchaseRemoveButton name="Gomitas" needsConfirm={false} disabled={false} onRemove={() => undefined} />,
    );
    expect(on).toMatch(/<button[^>]*type="button"/);
    expect(on).not.toContain('disabled');
    const off = renderToStaticMarkup(
      <PurchaseRemoveButton name="Gomitas" needsConfirm disabled onRemove={() => undefined} />,
    );
    expect(off).toContain('disabled');
  });

  it('con datos escritos arranca sin preguntar hasta que se pulsa (la pregunta es en la misma fila)', () => {
    const html = renderToStaticMarkup(
      <PurchaseRemoveButton name="Gomitas" needsConfirm disabled={false} onRemove={() => undefined} />,
    );
    expect(html).not.toContain('¿Quitar');
  });
});

describe('U-03 · diálogo «Importar proveedores»', () => {
  it('inicio: explica el formato, ofrece ejemplo y archivo, y no deja aplicar sin vista previa', () => {
    const html = renderToStaticMarkup(<SupplierImportDialog onClose={() => undefined} onApplied={() => undefined} />);
    expect(html).toContain('Importar proveedores');
    expect(html).toContain('proveedor,telefono,producto_codigo');
    expect(html).toContain('Elegir archivo CSV');
    expect(html).toContain('Ver un ejemplo');
    expect(html).toContain('Vista previa');
    expect(html).toMatch(/<button[^>]*disabled[^>]*><span>Aplicar<\/span><\/button>/);
    expect(html).not.toContain('Filas con error');
  });
});
