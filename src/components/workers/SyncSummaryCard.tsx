import { relayLinked } from '../../utils/relayState';
import { useCallback, useEffect, useState } from 'react';
import { useCapabilities } from '../../hooks/useCapabilities';
import { pendingCounts, MAX_PC_REJECTIONS } from '../../services/driveSync.service';
import { ACTIVITY_EVENT, AGENDA_CHANGED, listWorkdayExports, unconfirmedWorkdays } from '../../services/mobileApp.service';
import { loadAgendaQuality, loadAgendaStatus } from '../../utils/agendaStatus';
import { loadRejectedDeliveries } from '../../utils/deliveryStates';
import { loadQueue, loadSyncState, SYNC_STATE_CHANGED } from '../../utils/driveSync';
import { isMobileApp } from '../../utils/mobileMode';
import { SEND_SCHEDULE_CHANGED, sendWaitText } from '../../utils/sendSchedule';
import { buildSyncSummary, type SummaryInput, type SyncSummary, type Tone } from '../../utils/syncSummary';
import { staleWorkdays } from '../../utils/unconfirmed';
import { ActionButton } from '../ui/ActionButton';
import { useSyncAlerts } from './SyncAlerts';

const MARK: Record<Tone, string> = { ok: '✓', info: 'ℹ', warn: '!', bad: '✕' };

/** Vista pura (se prueba sin base de datos). */
export function SyncSummaryView({ summary, onRefresh }: { summary: SyncSummary; onRefresh?: () => Promise<string> }) {
  return (
    <section className="worker-portal-card worker-portal-transfer sync-summary" aria-label="Estado de sincronización">
      <div className="worker-portal-section-heading">
        <h2>Estado de sincronización</h2>
        <span className={`sync-summary__light sync-summary__light--${summary.tone}`}>{summary.headline}</span>
      </div>
      <ul className="sync-summary__list">
        {summary.items.map(item => (
          <li key={item.key} className={`sync-summary__item sync-summary__item--${item.tone}`}>
            <span className="sync-summary__mark" aria-hidden="true">{MARK[item.tone]}</span>
            <div>
              <strong>{item.label}</strong>
              <p>{item.value}</p>
              {item.hint && <p className="worker-portal-hint">{item.hint}</p>}
            </div>
          </li>
        ))}
      </ul>
      {onRefresh && (
        <ActionButton className="worker-portal-file" label="Actualizar estado" pendingLabel="Actualizando…" onAction={onRefresh} />
      )}
    </section>
  );
}

/** Lee lo que el celular ya guarda (sin tocar la sincronización) y arma el resumen. */
export function useSyncSummary(): { summary: SyncSummary; reload: () => Promise<void> } {
  const capabilities = useCapabilities();
  const alerts = useSyncAlerts();
  const [now, setNow] = useState(() => Date.now());
  const [data, setData] = useState<Partial<SummaryInput>>({});

  const reload = useCallback(async () => {
    const state = loadSyncState();
    const queue = loadQueue();
    const [counts, unconfirmed, exported] = await Promise.all([
      pendingCounts().catch(() => null),
      unconfirmedWorkdays().catch(() => null),
      listWorkdayExports({ page: 1, pageSize: 1 }).catch(() => null),
    ]);
    const times = state.rejectionTimes ?? {};
    const quality = loadAgendaQuality();
    setNow(Date.now());
    setData({
      connected: !!state.folderUri || relayLinked(),
      inventory: {
        products: state.lastInventoryProducts, generatedOn: state.lastInventoryGeneratedOn,
        appliedAt: state.lastInventoryAppliedAt, snapshotSeq: state.lastSnapshotSeq,
      },
      toSend: counts
        ? { sales: counts.sales, others: (counts.reports ?? 0) + (counts.returnReports ?? 0) + (counts.deliveryResults ?? 0) + (counts.payments ?? 0) + (counts.edits ?? 0), waitText: sendWaitText(counts, Date.now()) }
        : { sales: 0, others: 0, waitText: null },
      queue: { total: queue.length, failing: queue.filter(item => item.attempts > 0 || !!item.lastError).length },
      workdays: {
        total: exported ? exported.total : null,
        unconfirmed: unconfirmed ? unconfirmed.length : 0,
        stale: unconfirmed ? staleWorkdays(unconfirmed).length : 0,
        rejected: state.rejections.length,
        resends: state.rejections.reduce((sum, item) => sum + Math.max(0, (times[item.exportId] ?? 1) - 1), 0),
        blocked: state.rejections.filter(item => (times[item.exportId] ?? 1) >= MAX_PC_REJECTIONS).length,
      },
      rejectedDeliveries: Object.keys(loadRejectedDeliveries()).length,
      agenda: { skipped: quality?.skipped ?? 0, trimmed: quality?.trimmed ?? 0, readError: loadAgendaStatus()?.error ?? null },
      errors: { last: state.lastError, download: state.lastDownloadError, advance: state.lastAdvanceError },
      notOnPc: state.notOnPc,
    });
  }, []);

  useEffect(() => {
    if (!isMobileApp()) return undefined;
    const run = () => { void reload(); };
    run();
    const events = [SYNC_STATE_CHANGED, SEND_SCHEDULE_CHANGED, ACTIVITY_EVENT, AGENDA_CHANGED];
    events.forEach(name => globalThis.addEventListener(name, run));
    const timer = setInterval(run, 30_000);
    return () => { events.forEach(name => globalThis.removeEventListener(name, run)); clearInterval(timer); };
  }, [reload]);

  void now;
  const summary = buildSyncSummary({
    connected: false,
    inventory: { products: null, generatedOn: null, appliedAt: null, snapshotSeq: null },
    toSend: { sales: 0, others: 0, waitText: null },
    queue: { total: 0, failing: 0 },
    workdays: { total: null, unconfirmed: 0, stale: 0, rejected: 0, resends: 0, blocked: 0 },
    rejectedDeliveries: 0,
    agenda: { skipped: 0, trimmed: 0, readError: null },
    errors: { last: null, download: null, advance: null },
    notOnPc: false,
    ...data,
    capabilities,
    alerts: alerts.map(alert => alert.text),
  });
  return { summary, reload };
}

/** Tarjeta «Estado de sincronización» de la pantalla de sincronización del celular. */
export function SyncSummaryCard() {
  const { summary, reload } = useSyncSummary();
  if (!isMobileApp()) return null;
  return <SyncSummaryView summary={summary} onRefresh={async () => { await reload(); return 'Estado actualizado'; }} />;
}
