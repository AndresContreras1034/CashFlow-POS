import { describe, expect, it } from 'vitest';
import { hasRole } from './auth';

describe('hasRole', () => {
  it('cada rol incluye los permisos de los anteriores', () => {
    expect(hasRole('admin', 'supervisor')).toBe(true);
    expect(hasRole('supervisor', 'cashier')).toBe(true);
    expect(hasRole('cashier', 'cashier')).toBe(true);
    expect(hasRole('cashier', 'supervisor')).toBe(false);
    expect(hasRole('supervisor', 'admin')).toBe(false);
  });

  it('sin usuario no hay permisos', () => {
    expect(hasRole(null, 'cashier')).toBe(false);
    expect(hasRole(undefined, 'cashier')).toBe(false);
  });
});
