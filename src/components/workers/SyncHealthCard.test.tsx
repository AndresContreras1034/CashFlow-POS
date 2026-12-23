import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildSyncOverview, type OverviewInput } from '../../utils/syncHealth';
import { SyncHealthView } from './SyncHealthCard';

const NOW = Date.parse('2026-12-23T15:00:00Z');
const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({
  now: NOW, today: '2026-12-23',
  drive: {
    remoteUrl: null, transportMode: 'relay', relayActive: true, lastCheckAt: new Date(NOW - 60_000).toISOString(), lastError: null,
    lastPublishAt: new Date(NOW - 3_600_000).toISOString(), lastPublishError: null, ready: 0, errors: 0, processed: 4, rejected: 0, unreadable: 2,
  },
  relay: { mode: 'relay', enrolled: true, lastOkAt: null, lastError: null, pollsToday: 1, pollCap: 100, alerts: [], storageUsedRatio: 0.8 },
  inventory: { products: 50, generatedOn: '2026-12-23', skippedWithoutBarcode: 0 },
  workers: [{ id: 'V1', name: 'Luis Gómez' }],
  workdays: [], pendingSales: [{ deviceId: 'D', exportId: 'E', workerName: 'Luis Gómez', retryable: true }],
  deliveryRejections: [], openEdits: [], capabilities: null, ...over,
});

describe('SyncHealthView', () => {
  it('muestra semáforo, ilegibles, barra de almacenamiento y enlaces', () => {
    const html = renderToString(<SyncHealthView overview={buildSyncOverview(input())} onGoTo={() => undefined} onRefresh={async () => 'ok'} />);
    expect(html).toContain('Estado de sincronización');
    expect(html).toContain('sync-light--red');
    expect(html).toContain('2 mensajes que el PC no puede abrir');
    expect(html).toContain('Almacenamiento del relé: 80 %');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('Luis Gómez');
    expect(html).toContain('Ir a Ventas por resolver');
    expect(html).toContain('Revisar ahora');
    expect(html).toContain('Fiados');
    expect(html).toContain('no disponible');
  });

  it('sin almacenamiento no pinta barra', () => {
    const html = renderToString(<SyncHealthView overview={buildSyncOverview(input({ relay: null }))} onGoTo={() => undefined} />);
    expect(html).not.toContain('role="progressbar"');
    expect(html).not.toContain('Revisar ahora');
  });
});
