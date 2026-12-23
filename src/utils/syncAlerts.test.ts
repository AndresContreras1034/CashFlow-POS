import { describe, expect, it } from 'vitest';
import { loadRelayState } from './relayState';
import { relayAlerts, RELAY_SILENCE_MS, type AlertInput } from './syncAlerts';

const NOW = Date.parse('2026-12-22T15:00:00Z');
const base = (over: Partial<AlertInput> = {}, relay: Partial<AlertInput['relay']> = {}): AlertInput => ({
  relay: { ...loadRelayState(), ...relay }, driveConnected: false, relayLinked: false, unsent: 0, online: true, now: NOW, ...over,
});
const linked = (relay: Partial<AlertInput['relay']> = {}, over: Partial<AlertInput> = {}) =>
  base({ relayLinked: true, ...over }, { baseUrl: 'https://r.onrender.com', deviceId: 'd', lastOkAt: NOW - 60_000, ...relay });
const ids = (input: AlertInput) => relayAlerts(input).map(alert => alert.id);

describe('alertas del relé en el celular', () => {
  it('sin vincular y con ventas guardadas: aviso persistente con botón directo', () => {
    const [alert] = relayAlerts(base({ unsent: 3 }));
    expect(alert).toMatchObject({ id: 'unlinked', tone: 'bad', action: 'link' });
    expect(alert.text).toContain('Tus ventas están guardadas en el celular');
    expect(alert.text).toContain('aún no se envían: falta vincular');
    expect(alert.text).toContain('Pega tu código de vinculación');
    expect(relayAlerts(base())[0].text).toContain('aún no está vinculado');
  });

  it('con Drive conectado y sin relé todo sigue igual que hoy (sin alertas del relé)', () => {
    expect(ids(base({ driveConnected: true, unsent: 5 }))).toEqual([]);
  });

  it('solo relé o solo Drive sin ese camino: avisa que falta por dónde enviar', () => {
    expect(ids(linked({ transport: 'drive' }))).toEqual(['unlinked']);
    expect(ids(base({ relayLinked: true, driveConnected: true }, { transport: 'relay', lastOkAt: NOW - 1000 }))).toEqual([]);
  });

  it('relé sano: sin alertas', () => {
    expect(ids(linked())).toEqual([]);
    expect(ids(linked({}, { unsent: 2 }))).toEqual([]);
  });

  it('revocado y desconocido: botón «Volver a vincular», lo guardado no se pierde', () => {
    const [revoked] = relayAlerts(linked({ revoked: true }, { unsent: 2 }));
    expect(revoked).toMatchObject({ id: 'revoked', action: 'relink' });
    expect(revoked.text).toContain('2 ventas guardadas no se pierden');
    expect(ids(linked({ needsRelink: true }))).toEqual(['relink']);
  });

  it('pausa por cupo diario: dice a qué hora vuelve', () => {
    const [paused] = relayAlerts(linked({ pausedUntil: NOW + 3_600_000 }));
    expect(paused).toMatchObject({ id: 'paused', action: null });
    expect(paused.text).toMatch(/a las \d\d:\d\d/);
  });

  it('relé sin responder desde hace X', () => {
    const [silent] = relayAlerts(linked({ lastError: 'Sin internet', lastOkAt: NOW - 3 * 3_600_000 }));
    expect(silent).toMatchObject({ id: 'silent', action: 'sync' });
    expect(silent.text).toContain('desde hace 3 h');
    // un tropiezo reciente no alarma
    expect(ids(linked({ lastError: 'x', lastOkAt: NOW - RELAY_SILENCE_MS + 60_000 }))).toEqual([]);
    expect(relayAlerts(linked({ lastError: 'x', lastOkAt: null }))[0].text).toContain('aún no ha respondido');
  });

  it('jornada que excede el tope de cuerpo', () => {
    const [big] = relayAlerts(linked({ oversized: { exportId: 'a', bytes: 2_000_000, limit: 1_048_576 } }));
    expect(big.id).toBe('oversized');
    expect(big.text).toContain('1954 KB');
    expect(big.text).toContain('1024 KB');
    expect(big.text).toContain('No sale por el relé');
    expect(relayAlerts(linked({ oversized: { exportId: 'a', bytes: 2_000_000, limit: 1_048_576 } }, { driveConnected: true }))[0].text).toContain('Sale por Drive');
  });

  it('pendientes sin enviar y modo avión', () => {
    expect(relayAlerts(linked({}, { unsent: 4, online: false }))[0]).toMatchObject({ id: 'offline', action: null });
    expect(relayAlerts(linked({}, { unsent: 4, online: false }))[0].text).toContain('4 ventas guardadas en tu celular, aunque se apague');
    expect(relayAlerts(linked({ lastOkAt: NOW - 20 * 60_000 }, { unsent: 4 }))[0]).toMatchObject({ id: 'pending', action: 'sync' });
  });
});
