import { describe, expect, it } from 'vitest';
import { ALL_CAPABILITIES, NO_CAPABILITIES } from './pcCapabilities';
import { buildSyncSummary, NOT_AVAILABLE, type SummaryInput } from './syncSummary';

const base = (over: Partial<SummaryInput> = {}): SummaryInput => ({
  connected: true,
  inventory: { products: 120, generatedOn: '2026-12-23', appliedAt: '2026-12-23T12:00:00Z', snapshotSeq: 1766400123456 },
  capabilities: { ...ALL_CAPABILITIES },
  toSend: { sales: 0, others: 0, waitText: null },
  queue: { total: 0, failing: 0 },
  workdays: { total: 5, unconfirmed: 0, stale: 0, rejected: 0, resends: 0, blocked: 0 },
  rejectedDeliveries: 0,
  agenda: { skipped: 0, trimmed: 0, readError: null },
  errors: { last: null, download: null, advance: null },
  alerts: [], notOnPc: false, ...over,
});
const item = (summary: ReturnType<typeof buildSyncSummary>, key: string) => summary.items.find(entry => entry.key === key);

describe('buildSyncSummary', () => {
  it('sin texto de espera arma el conteo', () => {
    expect(item(buildSyncSummary(base({ toSend: { sales: 1, others: 2, waitText: null } })), 'send')?.value).toBe('1 venta · 2 registros');
  });

  it('todo bien → «Todo al día»', () => {
    const summary = buildSyncSummary(base());
    expect(summary.headline).toBe('Todo al día');
    expect(summary.tone).toBe('ok');
    expect(summary.issueCount).toBe(0);
    expect(item(summary, 'inventory')?.value).toBe('120 productos · del 2026-12-23 · versión 1766400123456');
    expect(item(summary, 'send')?.value).toBe('Nada pendiente');
    expect(item(summary, 'workdays')?.value).toContain('5 confirmada(s)');
  });

  it('ventas por enviar son información, no problema; incluye cuándo saldrán', () => {
    const summary = buildSyncSummary(base({ toSend: { sales: 2, others: 1, waitText: '2 ventas y 1 registro por enviar. Saldrán en 2 min.' }, queue: { total: 1, failing: 0 } }));
    expect(item(summary, 'send')).toMatchObject({ tone: 'info' });
    expect(item(summary, 'send')?.value).toBe('2 ventas y 1 registro por enviar. Saldrán en 2 min. · 1 jornada en cola de subida');
    expect(summary.headline).toBe('Todo al día');
  });

  it('cola que falla → aviso', () => {
    const summary = buildSyncSummary(base({ queue: { total: 2, failing: 2 } }));
    expect(item(summary, 'send')?.tone).toBe('warn');
    expect(summary.headline).toBe('1 cosa por revisar');
  });

  it('inventario: vacío, ninguno, sin conexión, PC antiguo sin versión', () => {
    expect(item(buildSyncSummary(base({ inventory: { products: 0, generatedOn: null, appliedAt: 'x', snapshotSeq: null } })), 'inventory')?.tone).toBe('bad');
    const none = { products: null, generatedOn: null, appliedAt: null, snapshotSeq: null };
    expect(item(buildSyncSummary(base({ inventory: none })), 'inventory')?.value).toContain('Todavía no ha llegado');
    expect(item(buildSyncSummary(base({ inventory: none, connected: false })), 'inventory')?.value).toContain('Sin conexión');
    const old = item(buildSyncSummary(base({ inventory: { products: 1, generatedOn: null, appliedAt: 'x', snapshotSeq: null } })), 'inventory');
    expect(old?.value).toBe(`1 producto · fecha ${NOT_AVAILABLE} · versión ${NOT_AVAILABLE} (PC antiguo)`);
  });

  it('capacidades: todas, parciales, ninguna, desconocidas', () => {
    expect(item(buildSyncSummary(base()), 'capabilities')?.value).toBe('Todas disponibles');
    const partial = item(buildSyncSummary(base({ capabilities: { ...ALL_CAPABILITIES, fiados: false, regret: false } })), 'capabilities');
    expect(partial?.tone).toBe('warn');
    expect(partial?.value).toBe('Disponibles: editar ventas ya enviadas, devoluciones atribuidas a una venta. Todavía no: fiados, arrepentimiento.');
    expect(item(buildSyncSummary(base({ capabilities: { ...NO_CAPABILITIES } })), 'capabilities')?.value).toContain('Ninguna declarada');
    const unknown = item(buildSyncSummary(base({ capabilities: null })), 'capabilities');
    expect(unknown).toMatchObject({ value: NOT_AVAILABLE, tone: 'info' });
  });

  it('jornadas: sin confirmar viejas, rechazadas y reenvíos', () => {
    const summary = buildSyncSummary(base({ workdays: { total: 4, unconfirmed: 2, stale: 1, rejected: 1, resends: 2, blocked: 1 } }));
    expect(item(summary, 'workdays')?.value).toBe('2 confirmada(s) por el PC · 2 sin confirmar (1 desde hace 3 días o más)');
    expect(item(summary, 'rejected')?.tone).toBe('bad');
    expect(item(summary, 'rejected')?.value).toBe('1 jornada · 2 reenvíos hecho(s)');
    expect(item(summary, 'rejected')?.hint).toContain('Ya no se reenvía');
    expect(summary.tone).toBe('bad');
    expect(summary.headline).toBe('2 cosas por revisar');
  });

  it('total desconocido no inventa confirmadas', () => {
    expect(item(buildSyncSummary(base({ workdays: { total: null, unconfirmed: 1, stale: 0, rejected: 0, resends: 0, blocked: 0 } })), 'workdays')?.value)
      .toBe(`confirmadas: ${NOT_AVAILABLE} · 1 sin confirmar`);
  });

  it('entregas rechazadas, agenda y errores', () => {
    const summary = buildSyncSummary(base({
      rejectedDeliveries: 3, agenda: { skipped: 2, trimmed: 1, readError: 'JSON roto' },
      errors: { last: 'sin red', download: 'timeout', advance: null }, alerts: ['Falta vincular'],
    }));
    expect(item(summary, 'deliveries')?.value).toBe('3 entregas que el PC no pudo guardar');
    expect(item(summary, 'agenda')?.value).toBe('2 entradas dañadas omitidas · 1 entrada sobrante no se muestra · no se pudo leer la agenda nueva (JSON roto)');
    expect(item(summary, 'errors')?.value).toBe('Último aviso: sin red · No se pudo bajar el inventario: timeout · Falta vincular');
    expect(summary.issueCount).toBe(3);
    expect(summary.headline).toBe('3 cosas por revisar');
  });

  it('vendedor no está en el PC → rojo', () => {
    const summary = buildSyncSummary(base({ notOnPc: true }));
    expect(item(summary, 'notOnPc')?.tone).toBe('bad');
    expect(summary.tone).toBe('bad');
  });
});
