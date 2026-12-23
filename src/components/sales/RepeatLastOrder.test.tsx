import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RepeatLastOrderView, repeatLabel } from './RepeatLastOrder';
import type { SaleDetail } from '../../types';

const sale = { created_at: '2026-12-18T15:00:00.000Z', total: 9_650_000, items: [{ variant_id: 1 }, { variant_id: 2 }, { variant_id: 1 }] } as unknown as SaleDetail;

describe('Repetir último pedido (pantalla)', () => {
  it('el botón dice fecha, productos distintos y total', () => {
    expect(repeatLabel(sale)).toBe(`Repetir último pedido · 18/12 · 2 productos · ${new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(96_500)}`);
  });
  it('usa el botón con feedback y muestra los avisos', () => {
    const html = renderToString(<RepeatLastOrderView sale={sale} disabled={false} onRepeat={vi.fn()} report={['Leche: no hay en inventario, no se agregó.']} />);
    expect(html).toContain('action-btn');
    expect(html).toContain('Leche: no hay en inventario');
  });
});
