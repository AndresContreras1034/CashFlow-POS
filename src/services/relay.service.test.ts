import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RELAY_URL, describeExpiry, describeInvitationExpiry, describeQuota, looksLikeLinkCode, minutesLeft, sortAlerts,
  topProblem, validateRelayUrl,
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
      { code: 'phone_joined', level: 'info', title: 'Celular vinculado', message: 'z' },
      { code: 'quota_70', level: 'warning', title: 't', message: 'a' },
      { code: 'store_memory', level: 'critical', title: 't', message: 'b' },
      { code: 'unreachable', level: 'warning', title: 't', message: 'c' },
    ];
    expect(sortAlerts(alerts).map(a => a.code)).toEqual(['store_memory', 'quota_70', 'unreachable', 'phone_joined']);
    expect(alerts[0].code).toBe('phone_joined');
    // Una novedad no es un problema: no pinta el encabezado.
    expect(topProblem(alerts)?.code).toBe('store_memory');
    expect(topProblem([alerts[0]])).toBeNull();
  });

  it('trae el relé del negocio precargado', () => {
    expect(validateRelayUrl(DEFAULT_RELAY_URL)).toBeNull();
  });

  it('cuenta lo que le queda a una invitación', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const at = (seconds: number) => Math.floor(now.getTime() / 1000) + seconds;
    expect(describeInvitationExpiry(at(7 * 86_400), now)).toBe('Caduca en 7 d 0 h');
    expect(describeInvitationExpiry(at(3 * 3600 + 5), now)).toBe('Caduca en 3 h');
    expect(describeInvitationExpiry(at(90), now)).toBe('Caduca en 2 min');
    expect(describeInvitationExpiry(at(-5), now)).toBe('Caducó');
    expect(describeInvitationExpiry(253_402_300_799, now)).toBe('No caduca (se puede revocar)');
    expect(describeInvitationExpiry(at(60), now, true)).toBe('No caduca (se puede revocar)');
  });

  it('reconoce un código de vinculación pegado', () => {
    expect(looksLikeLinkCode('CFP1.eyJ1IjoiaHR0cHM6Ly94LmNvIiwiYyI6IjdLNE0ifQ')).toBe(true);
    expect(looksLikeLinkCode('  CFP1.eyJ1IjoiaHR0cHM6Ly94LmNvIiwiYyI6IjdLNE0ifQ ')).toBe(true);
    expect(looksLikeLinkCode('7K4M-Q9XD')).toBe(false);
    expect(looksLikeLinkCode('CFP1.corto')).toBe(false);
  });

  it('cuenta los minutos que le quedan a un código de alta', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    const expiresAt = Math.floor(now.getTime() / 1000) + 600;
    expect(minutesLeft({ expiresAt }, now)).toBe(10);
    expect(minutesLeft({ expiresAt }, new Date(now.getTime() + 11 * 60_000))).toBe(0);
  });
});
