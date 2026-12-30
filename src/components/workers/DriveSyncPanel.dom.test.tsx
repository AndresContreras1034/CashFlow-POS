// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => ({ require_signature: true })) }));
vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));

import type { DriveStatus } from '../../services/driveSync.service';
import { setSyncAdvanced } from '../../utils/syncAdvanced';
import { DriveSyncPanel } from './DriveSyncPanel';

setupDom();

const status = {
  remoteUrl: 'https://script.google.com/macros/s/abc/exec', remoteKeySaved: true, transportMode: 'drive', relayActive: false,
  ready: 2, errors: 0, processed: 1, rejected: 0, unreadable: 0, lastCheckAt: null, lastError: 'error trying to connect: dns error',
  lastPublishError: null, publishDaily: true, publishTime: '06:00',
} as unknown as DriveStatus;

const panel = (value: DriveStatus | null) => (
  <DriveSyncPanel status={value} busy={false} onChange={vi.fn()} onScan={vi.fn()} onLoad={vi.fn()} />
);

describe('DriveSyncPanel: la configuración va escondida', () => {
  beforeEach(() => setSyncAdvanced(false));

  it('por defecto solo estado, pendientes, sincronizar y el error en español llano', () => {
    const { container } = render(panel(status));
    expect(screen.getByRole('button', { name: /Traer jornadas \(2 nuevas\)/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sincronizar ahora' })).toBeTruthy();
    expect(screen.getByText(/No hay conexión con los celulares/)).toBeTruthy();
    expect(container.querySelector('input')).toBeNull();
    expect(container.textContent).not.toMatch(/script|dns|Drive|Clave/i);
  });

  it('7 clics en el título la muestran (6 no), también sin configurar, y sigue visible', async () => {
    const actor = user();
    const first = render(panel(null));
    const title = screen.getByRole('heading', { level: 2 });
    for (let i = 0; i < 6; i++) await actor.click(title);
    expect(screen.queryByLabelText('Dirección del script de Drive')).toBeNull();
    await actor.click(title);
    expect(screen.getByLabelText('Dirección del script de Drive')).toBeTruthy();
    first.unmount();
    render(panel(null));
    expect(screen.getByLabelText('Clave del script de Drive')).toBeTruthy();
  });
});
