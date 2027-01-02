import { describe, expect, it } from 'vitest';
import { splitStops } from './deliverySplit';

describe('splitStops', () => {
  it('reparte en bloques parejos y seguidos', () => {
    expect(splitStops([1, 2, 3, 4, 5], [[], []])).toEqual([[1, 2, 3], [4, 5]]);
  });
  it('con un solo día van todas', () => {
    expect(splitStops([1, 2, 3], [[]])).toEqual([[1, 2, 3]]);
  });
  it('no mueve lo que ya estaba y la tienda nueva va donde hay cupo', () => {
    expect(splitStops([1, 2, 3, 4], [[2, 1, 3], []])).toEqual([[2, 1, 3], [4]]);
  });
});
