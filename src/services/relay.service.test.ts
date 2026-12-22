import { describe, expect, it } from 'vitest';
import {
  describeExpiry, describeQuota, minutesLeft, sortAlerts, validateRelayUrl,
  type RelayAlert,
} from './relay.service';

describe('relay.service', () => {
  it('solo acepta direcciones https limpias', () => {
    expect(validateRelayUrl('https://mi-rele.onrender.com')).toBeNull();
    expect(validateRelayUrl('  https://mi-rele.onrender.com  ')).toBeNull();
    expect(validateRelayUrl('')).toMatch(/Escribe/);
    expect(validateRelayUrl('http://mi-rele.onrender.com')).toMatch(/https/);
    expect(validateRelayUrl('http://localhost:3000')).toMatch(/https/);
    expect(validateRelayUrl('ftp://x.com')).toMatch(/https/);
    expect(validateRelayUrl('https://mi-rele.onrender.com/')).toMatch(/barra/);
    expect(validateRelayUrl('https://usuario:clave@mi-rele.onrender.com')).toMatch(/usuario/);
    expect(validateRelayUrl('https://mi rele.com')).toMatch(/espacios/);
    expect(validateRelayUrl('https://localhost')).toMatch(/servidor de internet/);
  });

  it('describe la cuota diaria con su porcentaje', () => {
    expect(describeQuota({ pollsToday: 2016, pollCap: 2880 })).toBe('2016 de 2880 sondeos hoy (70 %)');
    expect(describeQuota({ pollsToday: 0, pollCap: 2880 })).toContain('(0 %)');
    expect(describeQuota({ pollsToday: 5, pollCap: 0 })).toContain('(0 %)');
  });

  it('avisa los días que le quedan a la base del relé', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const at = (days: number) => Math.floor(now.getTime() / 1000) + days * 86_400 + 60;
    expect(describeExpiry({ storeExpiresAt: null }, now)).toBeNull();
    expect(describeExpiry({ storeExpiresAt: at(5) }, now)).toMatch(/en 5 día/);
    expect(describeExpiry({ storeExpiresAt: at(-3) }, now)).toMatch(/^Caducó el/);
  });

  it('ordena las alertas rojas primero', () => {
    const alerts: RelayAlert[] = [
      { code: 'quota_70', level: 'warning', message: 'a' },
      { code: 'store_memory', level: 'critical', message: 'b' },
      { code: 'unreachable', level: 'warning', message: 'c' },
    ];
    expect(sortAlerts(alerts).map(a => a.code)).toEqual(['store_memory', 'quota_70', 'unreachable']);
    expect(alerts[0].code).toBe('quota_70');
  });

  it('cuenta los minutos que le quedan a un código de alta', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const expiresAt = Math.floor(now.getTime() / 1000) + 600;
    expect(minutesLeft({ expiresAt }, now)).toBe(10);
    expect(minutesLeft({ expiresAt }, new Date(now.getTime() + 11 * 60_000))).toBe(0);
  });
});
