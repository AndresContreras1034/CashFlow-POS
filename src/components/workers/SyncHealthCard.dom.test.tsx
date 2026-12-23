// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import { buildSyncOverview, type OverviewInput } from '../../utils/syncHealth';
import { SyncHealthView } from './SyncHealthCard';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));
setupDom();

const NOW = Date.parse('2026-12-23T15:00:00Z');
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  now: NOW, today: '2026-12-23',
  drive: {
    remoteUrl: null, transportMode: 'relay', relayActive: true, lastCheckAt: new Date(NOW - 60_000).toISOString(), lastError: null,
    lastPublishAt: '2026-12-23T14:30:00.000Z', lastPublishError: null, ready: 0, errors: 0, processed: 0, rejected: 0, unreadable: 0,
  },
  relay: null,
  inventory: { products: 50, generatedOn: '2026-12-23', skippedWithoutBarcode: 0, snapshotSeq: 7 },
  workers: [], workdays: [], pendingSales: [], deliveryRejections: [], openEdits: [], capabilities: null, ...over,
});

describe('SyncHealthView: confirmación de inventario publicado', () => {
  it('muestra «Publicado … · seq 7» y el espacio «aplicado por» sin inventar un conteo', () => {
    render(<SyncHealthView overview={buildSyncOverview(input())} onGoTo={() => undefined} />);
    const box = screen.getByRole('status', { name: 'Confirmación de inventario publicado' });
    expect(box).toHaveTextContent(/Publicado \d{2}:\d{2}:\d{2} · seq 7/);
    expect(box).toHaveTextContent('Aplicado por los celulares: sin dato');
    expect(box.textContent).not.toMatch(/\d+\/\d+/);
  });
  it('sin publicación dice que aún no se ha publicado', () => {
    const base = input();
    render(<SyncHealthView overview={buildSyncOverview(input({ drive: { ...base.drive!, lastPublishAt: null } }))} onGoTo={() => undefined} />);
    expect(screen.getByRole('status', { name: 'Confirmación de inventario publicado' })).toHaveTextContent('Aún no se ha publicado el inventario');
  });
  it('«Revisar ahora» ejecuta la acción y muestra el resultado', async () => {
    const onRefresh = vi.fn().mockResolvedValue('Estado actualizado');
    render(<SyncHealthView overview={buildSyncOverview(input())} onGoTo={() => undefined} onRefresh={onRefresh} />);
    await user().click(screen.getByRole('button', { name: 'Revisar ahora' }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Estado actualizado')).toBeInTheDocument();
  });
});
