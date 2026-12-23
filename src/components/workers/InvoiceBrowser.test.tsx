import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkdayInvoice } from '../../utils/workdayInvoices';
import { InvoiceBrowserView } from './InvoiceBrowser';

const many = (n: number): WorkdayInvoice[] => Array.from({ length: n }, (_, i) => ({
  workday: { worker: { id: 'w1', name: 'Ana' }, shift: { id: 's1' }, visits: [{ id: `v${i}`, customer_name: `Tienda ${i}` }], customers_registered: [] },
  sale: { id: i, invoice: `W1-${String(i).padStart(3, '0')}`, visit_id: `v${i}`, customer_key: 'k', created_at: '2026-12-22T10:15:00', total: 5000 },
} as unknown as WorkdayInvoice));

const view = (props: Partial<Parameters<typeof InvoiceBrowserView>[0]>) => renderToString(
  <InvoiceBrowserView invoices={many(60)} query="" page={1} showWorker={false} onQuery={() => undefined} onPage={() => undefined} {...props} />,
).replace(/<!-- -->/g, '');

describe('facturas del día: buscador y páginas', () => {
  it('muestra solo 25 de 60 y la paginación', () => {
    const html = view({});
    expect(html.match(/<tr>/g)).toHaveLength(26); // encabezado + 25
    expect(html).toContain('60 facturas.');
    expect(html).toContain('Mostrando 1–25 de 60 · página 1 de 3');
    expect(html).toContain('Buscar factura');
  });
  it('la última página trae el resto', () => {
    const html = view({ page: 3 });
    expect(html.match(/<tr>/g)).toHaveLength(11);
    expect(html).toContain('Mostrando 51–60 de 60');
  });
  it('con búsqueda dice cuántas coinciden', () => {
    const html = view({ query: 'w1-005' });
    expect(html).toContain('1 de 60 facturas coinciden.');
    expect(html).not.toContain('Páginas de facturas');
  });
  it('sin coincidencias lo dice y no pinta tabla', () => {
    const html = view({ query: 'zzzz' });
    expect(html).toContain('Ninguna factura coincide');
    expect(html).not.toContain('<table');
  });
  it('la columna del vendedor solo con todo el equipo', () => {
    expect(view({ showWorker: true })).toContain('<th>Vendedor</th>');
    expect(view({ showWorker: false })).not.toContain('<th>Vendedor</th>');
  });
});
