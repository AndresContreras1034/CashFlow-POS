import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SaleEdit } from '../../types/saleEdits';
import { SaleEditsView } from './SaleEditsPanel';

const edit = (over: Partial<SaleEdit> = {}): SaleEdit => ({
  id: 1, device_id: 'movil-w1', edit_id: 'e1', export_id: 'exp-2', worker_id: 'w1', worker_name: 'Ana Pérez',
  source_local_id: 118, sale_id: 7, sale_invoice: 'W1-118', store_name: 'La Esquina', sale_total: 1_000_000,
  revision: 1, edited_at: '2026-12-23T13:15:00Z', reason_code: 'error', note: 'Eran 4', status: 'en_revision',
  status_note: 'El período del vendedor ya está liquidado: el administrador decide si aplicarla', folded: false,
  period_closed: false, before_json: null, after_json: null,
  changes_json: {
    items: [{ barcode: 'A', name: 'Gomitas 80 g', kind: 'changed',
      before: { quantity: 10, unit_price: 100_000, discount: 0 }, after: { quantity: 4, unit_price: 100_000, discount: 0 } }],
    fields: { total: { before: 1_000_000, after: 400_000 } }, summary: ['Gomitas 80 g: 10 → 4 uds'],
  },
  stock_delta: [{ variant_id: 1, barcode: 'A', name: 'Gomitas 80 g', delta: -6 }],
  base_delta: -600_000, estimated_commission_delta: -9_000, decided_by: null, decided_at: null,
  received_at: '2026-12-23T13:20:00Z', ...over,
});

describe('bandeja «Ediciones de ventas»', () => {
  it('muestra qué cambió (antes → ahora), el motivo y las dos decisiones', () => {
    const html = renderToString(
      <SaleEditsView edits={[edit()]} filter="open" onFilter={() => undefined} onDecide={async () => 'ok'} />,
    );
    expect(html).toContain('W1-118');
    expect(html).toContain('Gomitas 80 g');
    expect(html).toContain('10 → 4 uds');
    expect(html).toContain('Antes → ahora');
    expect(html).toContain('Eran 4');
    expect(html).toContain('liquidado');
    expect(html).toContain('Espera tu decisión');
    expect(html).toContain('Aplicar');
    expect(html).toContain('Rechazar');
  });

  it('una edición decidida muestra quién decidió y no ofrece botones', () => {
    const html = renderToString(
      <SaleEditsView
        edits={[edit({ status: 'applied', decided_by: 'Andrés', decided_at: '2026-12-23T15:00:00Z', period_closed: true })]}
        filter="all" onFilter={() => undefined} onDecide={async () => 'ok'}
      />,
    );
    expect(html).toContain('Decidió Andrés');
    expect(html).toContain('Aplicada');
    expect(html).not.toContain('Rechazar');
  });

  it('sin ediciones lo dice', () => {
    const html = renderToString(<SaleEditsView edits={[]} filter="open" onFilter={() => undefined} />);
    expect(html).toContain('Nada esperando decisión');
  });
});

describe('ediciones: selección para el lote', () => {
  it('solo las «en revisión» traen casilla; las huérfanas y las decididas no', () => {
    const html = renderToString(
      <SaleEditsView
        edits={[edit({ id: 1 }), edit({ id: 2, status: 'orphan' }), edit({ id: 3, status: 'applied' })]}
        filter="open" onFilter={() => undefined} onToggle={() => undefined} selectedIds={new Set([1])}
      />,
    );
    expect(html.match(/Elegir para el lote/g)).toHaveLength(1);
    expect(html).toContain('checked');
  });
  it('sin onToggle no hay casillas (vistas que no son de lote)', () => {
    const html = renderToString(<SaleEditsView edits={[edit()]} filter="all" onFilter={() => undefined} />);
    expect(html).not.toContain('Elegir para el lote');
  });
});
