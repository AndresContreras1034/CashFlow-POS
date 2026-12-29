import { describe, expect, it } from 'vitest';
import { createOrderKey } from './orderKey';

const make = () => {
  let n = 0;
  return createOrderKey(() => `k${++n}`);
};

describe('H4 · clave de la orden de abono', () => {
  it('reintentar lo mismo repite la clave', () => {
    const order = make();
    expect([order.keyFor(3, 5000, 'cash'), order.keyFor(3, 5000, 'cash')]).toEqual(['k1', 'k1']);
  });

  it('cambiar el importe o el método estrena clave', () => {
    const order = make();
    expect([order.keyFor(3, 5000, 'cash'), order.keyFor(3, 6000, 'cash'), order.keyFor(3, 6000, 'card')]).toEqual(['k1', 'k2', 'k3']);
  });

  it('tras terminar bien, un segundo abono igual es otra orden', () => {
    const order = make();
    const first = order.keyFor(3, 5000, 'cash');
    order.done();
    expect(order.keyFor(3, 5000, 'cash')).not.toBe(first);
  });
});
