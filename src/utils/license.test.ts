import { describe, expect, it } from 'vitest';
import { daysUntilExpiry, expiryWarning } from './license';

describe('aviso de vencimiento de licencia', () => {
  const now = new Date(2026, 11, 9, 15, 0);

  it('cuenta días de calendario', () => {
    expect(daysUntilExpiry(new Date(2026, 11, 9, 23, 59).toISOString(), now)).toBe(0);
    expect(daysUntilExpiry(new Date(2026, 11, 10, 1, 0).toISOString(), now)).toBe(1);
    expect(daysUntilExpiry(new Date(2026, 11, 19, 23, 59).toISOString(), now)).toBe(10);
  });

  it('no aplica a licencias perpetuas o fechas ilegibles', () => {
    expect(daysUntilExpiry(null, now)).toBeNull();
    expect(daysUntilExpiry('sin fecha', now)).toBeNull();
  });

  it('solo avisa cuando falta poco', () => {
    expect(expiryWarning(null)).toBeNull();
    expect(expiryWarning(11)).toBeNull();
    expect(expiryWarning(10)).toBe('Tu licencia vence en 10 días');
    expect(expiryWarning(1)).toBe('Tu licencia vence mañana');
    expect(expiryWarning(0)).toBe('Tu licencia vence hoy');
  });
});
