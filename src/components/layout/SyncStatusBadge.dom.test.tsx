// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom } from '../../test/dom';
import type { DriveStatus } from '../../services/driveSync.service';

vi.mock('../../services/driveSync.service', () => ({ getDriveStatus: vi.fn(), isDriveActive: () => true }));
vi.mock('../../services/relay.service', () => ({ getRelayStatus: vi.fn(), sortAlerts: <T,>(items: T[]) => items }));

import { getDriveStatus } from '../../services/driveSync.service';
import { SyncStatusBadge } from './SyncStatusBadge';

setupDom();
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const healthy = () => ({ relayActive: false, lastCheckAt: new Date().toISOString(), lastPublishAt: null, lastError: null, lastPublishError: null }) as DriveStatus;
const mount = async () => {
  render(<MemoryRouter><SyncStatusBadge /></MemoryRouter>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('insignia de sincronización cuando no se puede leer el estado', () => {
  it('no se queda en «hace un momento»: el tiempo corre y avisa', async () => {
    vi.mocked(getDriveStatus).mockResolvedValueOnce(healthy()).mockRejectedValue(new Error('sin base'));
    await mount();
    expect(screen.getByRole('button')).toHaveTextContent('Sincronizado hace un momento');
    await wait(30_000);
    expect(screen.getByRole('button')).not.toHaveTextContent('no se pudo actualizar');
    await wait(20 * 60_000);
    expect(screen.getByRole('button')).toHaveTextContent(/hace 2\d min · no se pudo actualizar/);
    expect(screen.getByRole('button').className).toContain('--notice');
  });

  it('si nunca se pudo leer, lo dice en vez de desaparecer; al volver, se normaliza', async () => {
    vi.mocked(getDriveStatus).mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x')).mockImplementation(async () => healthy());
    await mount();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await wait(30_000);
    expect(screen.getByRole('button')).toHaveTextContent('No se pudo leer la sincronización');
    await wait(30_000);
    expect(screen.getByRole('button')).toHaveTextContent('Sincronizado hace un momento');
  });
});
