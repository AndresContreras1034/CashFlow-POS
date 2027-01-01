import { describe, expect, it } from 'vitest';
import { classifySaleDelivery, DELIVERY_SHORT } from './saleDelivery';

const workday = (exportId: string, ids: number[]) => ({
  export_id: exportId,
  sales: ids.map(id => ({ id: `sale-shift-x-${id}`, local_id: id })),
}) as never;

describe('estado de envío por venta', () => {
  const unconfirmed = [workday('exp-A', [2, 3]), workday('exp-B', [4])];
  const map = classifySaleDelivery([1, 2, 3, 4, 5], new Set([2, 3, 4, 5]), unconfirmed, new Set(['exp-A']));
  it('sin sellar = pendiente', () => expect(map.get(1)).toBe('pending'));
  it('jornada aún en la cola = en cola', () => { expect(map.get(2)).toBe('queued'); expect(map.get(3)).toBe('queued'); });
  it('jornada subida y sin confirmar = esperando al PC', () => expect(map.get(4)).toBe('waiting_pc'));
  it('sellada y ya confirmada por el PC', () => expect(map.get(5)).toBe('confirmed'));
  it('marcas cortas: solo «Sin enviar» o «Enviada ✓»', () => {
    expect([...map.values()].map(state => DELIVERY_SHORT[state])).toEqual(['Sin enviar', 'Sin enviar', 'Sin enviar', 'Enviada ✓', 'Enviada ✓']);
  });
  it('si la jornada no trae local_id, se lee del id de la venta', () => {
    const odd = [{ export_id: 'exp-Z', sales: [{ id: 'sale-shift-1-77' }] }] as never;
    expect(classifySaleDelivery([77], new Set([77]), odd, new Set()).get(77)).toBe('waiting_pc');
  });
});
