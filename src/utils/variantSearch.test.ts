import { describe, expect, it } from 'vitest';
import { getVariantSearchQuery } from './variantSearch';

describe('getVariantSearchQuery', () => {
  it('waits for three non-whitespace characters', () => {
    expect(getVariantSearchQuery('  ab ')).toBeNull();
    expect(getVariantSearchQuery('  abc ')).toBe('abc');
  });
});
