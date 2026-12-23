import { describe, expect, it } from 'vitest';
import type { SyncState } from './driveSync';
import { syncStatus } from './syncStatus';

const now = Date.parse('2026-12-21T12:00:00');
const base = {
  folderUri: 'https://x', lastSyncOkAt: '2026-12-21T11:58:00', lastError: null, lastDownloadError: null,
  notOnPc: false, rejections: [], lastInventoryGeneratedOn: '2026-12-21',
} as unknown as SyncState;
const env = { online: true, busy: false, pending: 0, now };

describe('syncStatus', () => {
  it('al día', () => expect(syncStatus(base, env)).toEqual({ tone: 'ok', text: 'Sincronizado · hace 2 min' }));
  it('sin internet cuenta lo pendiente', () =>
    expect(syncStatus(base, { ...env, online: false, pending: 3 }).text).toBe('Sin internet · última vez: hace 2 min · 3 por enviar'));
  it('nunca conectado', () => expect(syncStatus({ ...base, folderUri: null }, env).tone).toBe('bad'));
  it('error de Drive', () => expect(syncStatus({ ...base, lastDownloadError: 'x' }, env).tone).toBe('bad'));
  it('PC que no lo reconoce', () => expect(syncStatus({ ...base, notOnPc: true }, env).tone).toBe('bad'));
  it('inventario viejo', () =>
    expect(syncStatus({ ...base, lastInventoryGeneratedOn: '2026-12-18' }, env).text).toBe('Sincronizado · inventario del 18/12'));
  it('inventario vacío: aviso claro, no «Sincronizado»', () => {
    const status = syncStatus({ ...base, lastInventoryProducts: 0 }, env);
    expect(status.tone).toBe('warn');
    expect(status.text).not.toMatch(/^Sincronizado/);
    expect(status.text).toMatch(/vac[ií]o/i);
  });
  it('inventario con productos sigue «Sincronizado»', () =>
    expect(syncStatus({ ...base, lastInventoryProducts: 12 }, env).tone).toBe('ok'));
  it('un error de red pesa más que el inventario vacío', () =>
    expect(syncStatus({ ...base, lastInventoryProducts: 0, lastDownloadError: 'sin red' }, env).tone).toBe('bad'));
  it('hace rato que no revisa', () =>
    expect(syncStatus({ ...base, lastSyncOkAt: '2026-12-21T10:00:00' }, env).text).toBe('Última revisión: hace 2 h'));
});
