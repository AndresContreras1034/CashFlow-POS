import { describe, expect, it } from 'vitest';
import type { CustomerBrief } from '../services/customers.service';
import { mergeSummary, reasonText, suggestKeep } from './customerDuplicates';

const brief = (id: number, sales: number, fiados: number, created: string): CustomerBrief => ({
  id, name: `C${id}`, phone: null, address: null, created_by: 't', created_at: created, sales_count: sales, fiados_count: fiados, is_active: true,
});

describe('duplicados de clientes', () => {
  it('propone conservar al de más historia y, si empatan, al más viejo', () => {
    expect(suggestKeep([brief(1, 0, 0, '2026-12-20'), brief(2, 5, 1, '2026-12-22')])).toBe(2);
    expect(suggestKeep([brief(3, 1, 0, '2026-12-22'), brief(4, 1, 0, '2026-12-20')])).toBe(4);
  });

  it('explica por qué se agruparon y qué pasó al fusionar', () => {
    expect(reasonText({ members: [1, 2], reasons: ['name', 'phone'] })).toBe('mismo nombre y mismo teléfono');
    const moved = { sales: 1, fiados: 2, visits: 0, linked_stores: 0, route_assignment: 0, delivery_stops: 0, agenda_items: 1 };
    expect(mergeSummary({ keep_id: 1, drop_id: 2, moved, filled: [] }))
      .toBe('Fusionado: pasaron 1 venta, 2 fiados, 1 visita de agenda al cliente que se conservó. El duplicado quedó inactivo.');
  });
});
