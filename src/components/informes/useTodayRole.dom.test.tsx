// @vitest-environment jsdom
// ROL-04: el hook REAL `useTodayRole` = agenda guardada + capacidad guardada + día de Colombia.
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom } from '../../test/dom';
import type { Agenda } from '../../utils/agenda';
import { ALL_CAPABILITIES } from '../../utils/pcCapabilities';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
const stored = vi.hoisted(() => ({ agenda: undefined as unknown, capabilities: {} as Record<string, boolean> }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  getAgenda: vi.fn(async () => (stored.agenda ? { agenda: stored.agenda, firstDay: '2026-12-21', fetchedAt: '' } : null)),
  getCapabilities: vi.fn(async () => stored.capabilities),
}));
vi.mock('../../utils/workerProfile', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/workerProfile')>()),
  getWorkerProfile: () => ({ id: 'w1', name: 'Vendedor Uno', role: 'Vendedor de ruta' }),
}));

import { useTodayRole } from './useTodayRole';

setupDom();
beforeEach(() => { actAsAndroid(); });
afterEach(() => { vi.useRealTimers(); });

describe('useTodayRole', () => {
  const agenda = (role: 'seller' | 'deliverer', dayRoles?: Agenda['dayRoles'], wednesdayDelivery = false): Agenda => ({
    version: 1, workerId: 'w1', role, updatedAt: '2026-12-23T08:00:00Z', ...(dayRoles ? { dayRoles } : {}),
    weeks: { '1': [], '2': [], '3': wednesdayDelivery ? [{ id: 'd', kind: 'delivery', saleId: '1', position: 1 }] : [], '4': [], '5': [], '6': [], '7': [] },
  });
  const read = async () => renderHook(() => useTodayRole()).result;
  // 2026-12-23 12:00 en Colombia (UTC-5) = 17:00 UTC.
  const at = (iso: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });

  it('capacidad encendida + dayRoles: manda el rol de HOY; el miércoles del PC real es both', async () => {
    at('2026-12-23T17:00:00Z');
    stored.agenda = agenda('seller', { '3': 'deliverer' });
    stored.capabilities = { ...ALL_CAPABILITIES, rolePerDay: true };
    const result = await read();
    await waitFor(() => expect(result.current).toBe('deliverer'));
  });
  it('capacidad apagada: dayRoles se ignora (= comportamiento de siempre)', async () => {
    at('2026-12-23T17:00:00Z');
    stored.agenda = agenda('seller', { '3': 'deliverer' }, true);
    stored.capabilities = { ...ALL_CAPABILITIES, rolePerDay: false };
    const result = await read();
    await waitFor(() => expect(result.current).toBe('seller'));
  });
  it('vendedor hoy con entregas programadas hoy: both (las entregas nunca se ocultan)', async () => {
    at('2026-12-23T17:00:00Z');
    stored.agenda = agenda('deliverer', { '3': 'seller' }, true);
    stored.capabilities = { ...ALL_CAPABILITIES, rolePerDay: true };
    const result = await read();
    await waitFor(() => expect(result.current).toBe('both'));
  });
  it('medianoche de Colombia: 23:59 del miércoles es miércoles; 00:01 del jueves ya es jueves', async () => {
    stored.agenda = agenda('seller', { '3': 'deliverer', '4': 'both' });
    stored.capabilities = { ...ALL_CAPABILITIES, rolePerDay: true };
    at('2026-12-24T04:59:00Z'); // 23:59 del miércoles en Colombia
    const before = await read();
    await waitFor(() => expect(before.current).toBe('deliverer'));
    at('2026-12-24T05:01:00Z'); // 00:01 del jueves
    const after = await read();
    await waitFor(() => expect(after.current).toBe('both'));
  });
  it('sin agenda: undefined', async () => {
    at('2026-12-23T17:00:00Z');
    stored.agenda = undefined;
    stored.capabilities = { ...ALL_CAPABILITIES, rolePerDay: true };
    const result = await read();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(result.current).toBeUndefined();
  });
});
