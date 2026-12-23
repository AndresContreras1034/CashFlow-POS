import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MobileInventoryList } from './MobileInventoryList';
import { StockSummaryCards } from './StockSummaryCards';
import { buildInventoryRows, type InventoryRow } from '../../utils/inventoryView';

const list = buildInventoryRows([
  { id: 1, barcode: 'U', name: 'Galleta', price: 150_000, stock: 40 },
  { id: 2, barcode: 'C', name: 'Caja x12 Galleta', price: 1_500_000, stock: 3, units: 12, base_barcode: 'U' },
  { id: 3, barcode: 'P', name: 'Papas', price: 200_000, stock: 0 },
  { id: 4, barcode: 'G', name: 'Gaseosa', price: 300_000, stock: -2 },
  { id: 5, barcode: 'D', name: 'Dulce', price: 50_000, stock: 3 },
], 5);
const view = (rows: InventoryRow[], over: Partial<Parameters<typeof MobileInventoryList>[0]> = {}) => renderToString(
  <MobileInventoryList rows={rows} total={rows.length} filter="" searching={false} expandedId={null}
    onToggle={vi.fn()} onClearFilter={vi.fn()} {...over} />,
);

describe('lista del inventario del vendedor', () => {
  const html = view(list);
  it('una fila por producto con nombre, existencias, precio y etiqueta', () => {
    expect(html.match(/class="mi-row /g)).toHaveLength(5);
    expect(html).toContain('Galleta');
    expect(html).toContain('40 unidades');
    expect(html).toContain('3 cajas + 4 unidades');
    expect(html).toContain('3 cajas');
    expect(html).toContain('Agotado');
    expect(html).toContain('Poco');
    expect(html).toContain('Disponible');
    expect(html).toMatch(/1\.500|1500/);
  });
  it('sin «Variante única», «Mínimo», SKU ni EAN; stock negativo = Agotado sin el número', () => {
    expect(html).not.toMatch(/Variante única|Mínimo|SKU|EAN/);
    expect(html).not.toContain('-2');
    expect(html).toContain('0 unidades');
  });
  it('un producto sin varias variantes no se despliega', () => {
    expect(html).not.toContain('aria-expanded');
  });
  it('varias variantes: se despliega y usa el atributo como título', () => {
    const multi: InventoryRow = {
      ...list[0], id: 9, name: 'Helado', variants: [
        { id: 1, title: 'Sabor: fresa', stock: 0, min: 5, price: 1_000 },
        { id: 2, title: 'Sabor: vainilla', stock: 7, min: 5, price: 1_000 },
      ],
    };
    const closed = view([multi]);
    expect(closed).toContain('Ver 2 opciones');
    expect(closed).not.toContain('Sabor: fresa');
    const open = view([multi], { expandedId: 9 });
    expect(open).toContain('Sabor: fresa');
    expect(open).toContain('Sabor: vainilla');
    expect(open).not.toMatch(/Variante única/);
  });
  it('filtro activo: barra con conteo = filas y «Quitar filtro»', () => {
    const low = list.filter(r => r.name === 'Dulce');
    const filtered = view(low, { filter: 'low', total: low.length });
    expect(filtered).toContain('Stock bajo');
    expect(filtered).toContain('1 producto');
    expect(filtered).toContain('Quitar filtro');
  });
  it('categoría vacía: mensaje claro, no lista vacía', () => {
    const empty = view([], { filter: 'out_of_stock', total: 0 });
    expect(empty).toContain('No hay productos agotados');
    expect(empty).toContain('Quitar filtro');
    expect(empty).not.toContain('<ul');
  });
});

describe('tarjetas pulsables', () => {
  const cards = (over = {}) => renderToString(
    <StockSummaryCards value={null} lowCount={1} outCount={3} showFinancialValues={false} unit="productos"
      onSelect={vi.fn()} active="" {...over} />,
  );
  it('son botones, cuentan productos y no dicen «variantes»', () => {
    const html = cards();
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toContain('1</span><span class="stock-card-sub">producto<');
    expect(html).toContain('3</span><span class="stock-card-sub">productos<');
    expect(html).not.toContain('variantes');
    expect(html).toContain('aria-pressed="false"');
  });
  it('la tarjeta activa se marca', () => {
    const html = cards({ active: 'out_of_stock' });
    expect(html).toContain('stock-card--active');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('Viendo la lista');
  });
  it('sin onSelect (PC) no son botones', () => {
    expect(cards({ onSelect: undefined, unit: 'variantes' })).not.toContain('<button');
  });
});
