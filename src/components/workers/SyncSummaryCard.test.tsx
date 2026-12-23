import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ALL_CAPABILITIES } from '../../utils/pcCapabilities';
import { buildSyncSummary, type SummaryInput } from '../../utils/syncSummary';
import { SyncSummaryView } from './SyncSummaryCard';

const input = (over: Partial<SummaryInput> = {}): SummaryInput => ({
  connected: true,
  inventory: { products: 80, generatedOn: '2026-12-23', appliedAt: '2026-12-23T10:00:00Z', snapshotSeq: 7 },
  capabilities: { ...ALL_CAPABILITIES, fiados: false },
  toSend: { sales: 3, others: 0, waitText: '3 ventas por enviar. Saldrán en 2 min.' },
  queue: { total: 0, failing: 0 },
  workdays: { total: 3, unconfirmed: 1, stale: 0, rejected: 1, resends: 1, blocked: 0 },
  rejectedDeliveries: 2,
  agenda: { skipped: 1, trimmed: 0, readError: null },
  errors: { last: 'sin red', download: null, advance: null },
  alerts: [], notOnPc: false, ...over,
});

describe('SyncSummaryView', () => {
  it('muestra el resumen de una línea y cada renglón', () => {
    const html = renderToString(<SyncSummaryView summary={buildSyncSummary(input())} onRefresh={async () => 'ok'} />);
    expect(html).toContain('Estado de sincronización');
    expect(html).toContain('5 cosas por revisar');
    expect(html).toContain('80 productos');
    expect(html).toContain('versión 7');
    expect(html).toContain('Todavía no: fiados');
    expect(html).toContain('Saldrán en 2 min');
    expect(html).toContain('Rechazadas por el PC');
    expect(html).toContain('2 entregas que el PC no pudo guardar');
    expect(html).toContain('1 entrada dañada omitida');
    expect(html).toContain('Último aviso: sin red');
    expect(html).toContain('Actualizar estado');
  });

  it('sin problemas dice «Todo al día»', () => {
    const calm = input({
      capabilities: { ...ALL_CAPABILITIES }, toSend: { sales: 0, others: 0, waitText: null },
      workdays: { total: 3, unconfirmed: 0, stale: 0, rejected: 0, resends: 0, blocked: 0 },
      rejectedDeliveries: 0, agenda: { skipped: 0, trimmed: 0, readError: null }, errors: { last: null, download: null, advance: null },
    });
    expect(renderToString(<SyncSummaryView summary={buildSyncSummary(calm)} />)).toContain('Todo al día');
  });
});
