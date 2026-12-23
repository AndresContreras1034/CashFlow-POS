import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ReturnDetail } from '../../types/returns';
import type { SaleEdit } from '../../types/saleEdits';
import type { SellerReport } from '../../types/sellerReports';
import { SaleChangesView } from './SaleChangesCard';
import { SaleReturnsView } from './SaleReturnsSection';

/** El render a texto deja marcas `<!-- -->` entre fragmentos: se quitan para comparar frases. */
const plain = (html: string) => html.replace(/<!-- -->/g, '');

const edit = (over: Partial<SaleEdit> = {}): SaleEdit => ({
  id: 1, device_id: 'movil-w1', edit_id: 'e1', export_id: 'exp-2', worker_id: 'w1', worker_name: 'Ana Pérez',
  source_local_id: 118, sale_id: 7, sale_invoice: 'W1-118', store_name: 'La Esquina', sale_total: 400_000,
  revision: 1, edited_at: '2026-12-23T13:15:00Z', reason_code: 'error', note: 'Eran 4', status: 'applied',
  status_note: 'Aplicada por el administrador', folded: false, period_closed: true, before_json: null, after_json: null,
  changes_json: {
    items: [{ barcode: 'A', name: 'Gomitas 80 g', kind: 'changed',
      before: { quantity: 10, unit_price: 100_000, discount: 0 }, after: { quantity: 4, unit_price: 100_000, discount: 0 } }],
    fields: { total: { before: 1_000_000, after: 400_000 } }, summary: ['Gomitas 80 g: 10 → 4 uds'],
  },
  stock_delta: null, base_delta: -600_000, estimated_commission_delta: -9_000, decided_by: 'Andrés',
  decided_at: '2026-12-23T15:00:00Z', received_at: '2026-12-23T13:20:00Z', ...over,
});

const report = (over: Partial<SellerReport> = {}): SellerReport => ({
  id: 5, report_id: 'r-5', worker_id: 'w1', worker_name: 'Ana Pérez', store_id: null, store_name: 'La Esquina',
  customer_id: null, report_date: '2026-12-24', reported_at: '2026-12-24T14:00:00Z', reason_code: 'damaged', note: 'Cajas mojadas',
  status: 'atendido', sale_return_id: null, handled_by: null, handled_at: null, handled_note: null,
  validation_status: 'accepted', validated_by: 'Andrés', validated_at: '2026-12-24T16:00:00Z', validation_note: null,
  stock_applied: true, kind: 'return', sale_id: 7, sale_number: 'T-000007', sale_local_id: 118, sale_invoice: 'W1-118',
  sale_created_at: null, sale_total: 1_000_000, sale_link: 'linked', linked_by: null, linked_at: null, money_returned: false,
  items: [{ id: 1, product_id: 'A', name: 'Gomitas 80 g', quantity: 24, accepted_qty: 12, units_per: 12 }],
  ...over,
});

const money = (over: Partial<ReturnDetail> = {}): ReturnDetail => ({
  id: 3, sale_id: 7, customer_id: null, customer_name: null, route_id: null, deliverer_id: null, deliverer_name: null,
  return_date: '2026-12-25', reason_code: 'damaged', reason_note: null, status: 'confirmed', total_value: 120_000,
  total_tax: 0, total_units: 1, created_by: 'Andrés', created_at: '2026-12-25T10:00:00Z', voided_at: null,
  void_reason: null, voided_by: null,
  items: [{ id: 9, sale_item_id: 1, variant_id: 1, quantity: 1, destination: 'restock', value: 120_000, tax: 0,
    product_name: 'Gomitas 80 g', sku: null, attributes: {} }],
  ...over,
});

describe('tarjeta «Cambios» del detalle de la venta', () => {
  it('muestra antes → ahora, quién decidió y cuándo', () => {
    const html = plain(renderToString(<SaleChangesView edits={[edit()]} />));
    expect(html).toContain('Cambios');
    expect(html).toContain('10 → 4 uds');
    expect(html).toContain('Antes → ahora');
    expect(html).toContain('Decidió Andrés');
    expect(html).toContain('ajuste por edición');
  });

  it('cuenta lo que espera decisión y lo rechazado; ignora lo reemplazado', () => {
    const html = plain(renderToString(
      <SaleChangesView edits={[
        edit({ id: 1 }), edit({ id: 2, status: 'en_revision', decided_by: null, decided_at: null }),
        edit({ id: 3, status: 'rejected' }), edit({ id: 4, status: 'superseded' }),
      ]} />,
    ));
    expect(html).toContain('3 ediciones del vendedor');
    expect(html).toContain('1 por decidir');
    expect(html).toContain('1 rechazada');
  });

  it('sin ediciones no pinta nada', () => {
    expect(renderToString(<SaleChangesView edits={[]} />)).toBe('');
    expect(renderToString(<SaleChangesView edits={[edit({ status: 'superseded' })]} />)).toBe('');
  });
});

describe('sección «Devoluciones y arrepentimientos»', () => {
  it('informes con unidades base y cajas, y devoluciones de dinero', () => {
    const html = plain(renderToString(<SaleReturnsView reports={[report(), report({ id: 6, kind: 'regret', reason_code: 'regret' })]} returns={[money()]} />));
    expect(html).toContain('Devoluciones y arrepentimientos');
    expect(html).toContain('24 uds (2 cajas de 12)');
    expect(html).toContain('12 uds (1 caja de 12)');
    expect(html).toContain('Arrepentimiento');
    expect(html).toContain('Se arrepintió');
    expect(html).toContain('Cajas mojadas');
    expect(html).toContain('Devolución #3');
    expect(html).toContain('Vuelve al stock');
    expect(html).toContain('El stock ya volvió al inventario');
  });

  it('un informe sin validar muestra «—» como aceptado y una devolución anulada lo dice', () => {
    const html = plain(renderToString(
      <SaleReturnsView
        reports={[report({ validation_status: 'por_validar', validated_at: null, stock_applied: false, items: [{ id: 1, product_id: 'A', name: 'Chicles', quantity: 3, accepted_qty: null }] })]}
        returns={[money({ status: 'voided', voided_by: 'Luis', void_reason: 'Duplicada' })]}
      />,
    ));
    expect(html).toContain('Por validar');
    expect(html).toContain('3 uds');
    expect(html).toContain('El stock aún no se ha repuesto');
    expect(html).toContain('anulada por Luis: Duplicada');
  });

  it('sin informes ni devoluciones no pinta nada', () => {
    expect(renderToString(<SaleReturnsView reports={[]} returns={[]} />)).toBe('');
  });
});
