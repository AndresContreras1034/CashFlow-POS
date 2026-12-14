import { describe, expect, it } from 'vitest';
import { oversellQuestion } from './oversell';

const line = (quantity: number, stock: number, id = 1) =>
  ({ variant_id: id, product_name: 'Gomitas', quantity, stock });

describe('oversellQuestion', () => {
  it('no pregunta si alcanza', () => {
    expect(oversellQuestion([line(3, 3)])).toBeNull();
  });

  it('dice lo que hay y lo que se va a vender', () => {
    expect(oversellQuestion([line(5, 0)])).toBe('Gomitas: el sistema dice 0, ¿vender 5?');
    expect(oversellQuestion([line(2, 3), line(2, 3), line(1, 9, 2)]))
      .toBe('Gomitas: el sistema dice 3, ¿vender 4?');
  });
});
