import { describe, expect, it } from 'vitest';
import { appliedLines } from './appliedProgress';

const workers = [{ id: 'w1', name: 'Andrés' }];

describe('appliedLines', () => {
  it('dice hasta qué venta llegó el inventario y cuántas faltan', () => {
    expect(appliedLines([{ device_id: 'd1', worker_id: 'w1', applied_through: 41, known_max: 45, not_applied: 4 }], workers))
      .toEqual(['Andrés: el inventario incluye hasta la venta 41 de 45 (faltan 4 por incluir).']);
    expect(appliedLines([{ device_id: 'd1', worker_id: 'w1', applied_through: 2, known_max: 3, not_applied: 1 }], workers)[0]).toContain('falta 1 por incluir');
  });
  it('si no falta nada, lo dice; sin ventas no muestra el celular; sin nombre usa el celular', () => {
    expect(appliedLines([{ device_id: 'd1', worker_id: 'w1', applied_through: 7, known_max: 7, not_applied: 0 }], workers)[0]).toContain('incluye todas sus ventas');
    expect(appliedLines([{ device_id: 'd2', worker_id: null, applied_through: 0, known_max: 0, not_applied: 0 }], workers)).toEqual([]);
    expect(appliedLines([{ device_id: 'movil-9', worker_id: null, applied_through: 0, known_max: 2, not_applied: 2 }], workers)[0]).toMatch(/^movil-9:/);
  });
});
