import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { WorkdayInvoice } from '../../utils/workdayInvoices';
import { InvoiceBrowserView } from './InvoiceBrowser';

const many = (n: number): WorkdayInvoice[] => Array.from({ length: n }, (_, i) => ({
  workday: { worker: { id: 'w1', name: 'Ana' }, shift: { id: 's1' }, visits: [{ id: `v${i}`, customer_name: `Tienda ${i}` }], customers_registered: [] },
  sale: { id: i, invoice: `W1-${String(i).padStart(3, '0')}`, visit_id: `v${i}`, customer_key: 'k', created_at: '2026-12-22T10:15:00', total: 5000 },
} as unknown as WorkdayInvoice));

const view = (props: Partial<Parameters<typeof InvoiceBrowserView>[0]>) => renderToString(
  <InvoiceBrowserView invoices={many(60)} query="" limit={25} showWorker={false} onQuery={() => undefined} onMore={() => undefined} {...props} />,
).replace(/<!-- -->/g, '');

describe('facturas del día: buscador y páginas', () => {
  it('muestra solo 25 de 60 y el botón «Mostrar más»', () => {
    const html = view({});
    expect(html.match(/<tr>/g)).toHaveLength(26); // encabezado + 25
    expect(html).toContain('60 facturas.');
    expect(html).toContain('Mostrando 25 de 60');
    expect(html).toContain('Mostrar 25 más');
    expect(html).toContain('Buscar factura');
  });
  it('con un límite mayor trae el resto y el último «más» es solo lo que falta', () => {
    expect(view({ limit: 50 })).toContain('Mostrar 10 más');
    const all = view({ limit: 75 });
    expect(all.match(/<tr>/g)).toHaveLength(61);
    expect(all).not.toContain('Más facturas');
  });
  it('con búsqueda dice cuántas coinciden', () => {
    const html = view({ query: 'w1-005' });
    expect(html).toContain('1 de 60 facturas coinciden.');
    expect(html).not.toContain('Más facturas');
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

describe('filtro de cobro/fiado (ADM-08)', () => {
  const mixed = (): WorkdayInvoice[] => {
    const list = many(4);
    (list[0].sale as any).payments = [{ method: 'cash', amount: 5000 }];
    (list[1].sale as any).payments = [{ method: 'transfer', amount: 2000 }];
    (list[2].sale as any).payments = [{ method: 'card', amount: 5000 }];
    (list[3].sale as any).payments = [{ method: 'cash', amount: 1000 }];
    (list[1].workday as any).creditSales = [{ id: "c1", saleId: "1", amount: 3000 }];
    // el id es numérico en el doble; la comparación es por texto exacto
    (list[1].sale as any).id = '1';
    (list[1].workday as any).creditSales[0].saleId = '1';
    return list;
  };
  it('«Con fiado» deja solo la factura con fiado y muestra su monto', () => {
    const html = view({ invoices: mixed(), filter: 'credit' });
    expect(html.match(/<tr>/g)).toHaveLength(2);
    expect(html).toContain('1 de 4 facturas coinciden.');
    expect(html).toMatch(/sales-muted">\$\s30</);
  });
  it('«Sin fiado» y por método', () => {
    expect(view({ invoices: mixed(), filter: 'paid' }).match(/<tr>/g)).toHaveLength(4);
    expect(view({ invoices: mixed(), filter: 'cash' }).match(/<tr>/g)).toHaveLength(3);
    expect(view({ invoices: mixed(), filter: 'card' }).match(/<tr>/g)).toHaveLength(2);
  });
});
