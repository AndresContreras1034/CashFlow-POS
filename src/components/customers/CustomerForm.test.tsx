import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/customers.service', () => ({ createCustomer: vi.fn(), updateCustomer: vi.fn() }));
vi.mock('./LocationPicker', () => ({ LocationPicker: () => null }));

import { CustomerForm } from './CustomerForm';
import type { Customer } from '../../types/customers';

const noop = () => undefined;

describe('formulario de tienda: municipio', () => {
  it('tienda nueva: selector con la lista, Bogotá elegido y sin campo obligatorio', () => {
    const html = renderToString(<CustomerForm initial={null} onSaved={noop} onCancel={noop} />);
    expect(html).toContain('id="customer-municipality"');
    for (const n of ['Girardot', 'Melgar', 'Tocaima', 'Apulo', 'La Mesa', 'Tena', 'Mesitas del Colegio', 'San Antonio del Tequendama', 'Anapoima']) {
      expect(html).toContain(`>${n}</option>`);
    }
    expect(html).toContain('>Otro…</option>');
    expect(html).toMatch(/<option value="Bogotá" selected/);
    expect(html).not.toContain('Municipio *');
    expect(html).not.toContain('id="customer-municipality-other"');
  });

  it('tienda existente con «melgar »: muestra Melgar y la calle sin municipio', () => {
    const customer = { id: 1, name: 'Tienda', address: 'Calle 4 #5-6, melgar ', is_active: true } as Customer;
    const html = renderToString(<CustomerForm initial={customer} onSaved={noop} onCancel={noop} />);
    expect(html).toMatch(/<option value="Melgar" selected/);
    expect(html).toContain('value="Calle 4 #5-6"');
  });

  it('municipio desconocido: abre «Otro…» con el texto original', () => {
    const customer = { id: 2, name: 'T', address: 'Calle 4, Fusagasugá', is_active: true } as Customer;
    const html = renderToString(<CustomerForm initial={customer} onSaved={noop} onCancel={noop} />);
    expect(html).toContain('id="customer-municipality-other"');
    expect(html).toContain('value="Fusagasugá"');
  });

  it('sin municipio en la dirección: queda «Sin municipio», no se inventa uno', () => {
    const customer = { id: 3, name: 'T', address: 'Calle 4', is_active: true } as Customer;
    const html = renderToString(<CustomerForm initial={customer} onSaved={noop} onCancel={noop} />);
    expect(html).toMatch(/<option value="" selected[^>]*>Sin municipio/);
  });
});
