import { ActionButton } from '../ui/ActionButton';
import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import { useCallback, useEffect, useState } from 'react';
import { applyInventory, closeWorkday, getPendingSummary } from '../../services/mobileApp.service';
import type { WorkdayExport, WorkerProfile } from '../../types/workforce';
import { formatMoney } from '../../utils/format';
import { isMobileApp } from '../../utils/mobileMode';
import type { RouteStore } from '../../utils/routeStores';
import { staleWarning, staleWorkdays } from '../../utils/unconfirmed';
import { SyncFolderCard } from './SyncFolderCard';
import { SyncTransportCard } from './SyncTransportCard';
import { SyncSummaryCard } from './SyncSummaryCard';
import './SyncSummaryCard.css';
import { shareWorkdays } from '../../utils/workdayFile';
import { queueWorkdays } from '../../services/driveSync.service';
import { useToday } from './useToday';
import type { WorkerStoreReport } from '../../utils/workerStoreReports';

interface Props {
  worker: WorkerProfile;
  reports: WorkerStoreReport[];
  stores: RouteStore[];
  /** Avisa lo que queda pendiente, para el resto de la pantalla. */
  onSummary: (summary: Summary) => void;
}

type Summary = Awaited<ReturnType<typeof getPendingSummary>>;

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

async function sendWorkdays(workdays: WorkdayExport[]): Promise<string> {
  await shareWorkdays(workdays);
  return 'Elige la app para enviar y revisa que el archivo salga adjunto.';
}

export function WorkerDayPanel({ worker, reports, stores, onSummary }: Props) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const today = useToday();

  const refresh = useCallback(async () => {
    if (!isMobileApp()) return;
    try {
      const next = await getPendingSummary(reports);
      setSummary(next);
      onSummary(next);
    } catch (cause) {
      setError(message(cause));
    }
  }, [reports, onSummary]);
  useEffect(() => { void refresh(); }, [refresh]);

  const stale = staleWorkdays(summary?.unconfirmed ?? []).length;

  const run = async (action: () => Promise<string>) => {
    primeFeedback();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      playFeedback('success');
    } catch (cause) {
      setError(message(cause));
      playFeedback('error');
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  const receiveInventory = (file: File | undefined) => {
    if (!file) return;
    void run(async () => {
      let raw: unknown;
      try {
        raw = JSON.parse(await file.text());
      } catch {
        throw new Error('No se pudo leer el archivo. Pídelo otra vez al administrador.');
      }
      const result = await applyInventory(raw);
      const missing = result.withoutPrice.length > 0
        ? ` Sin precio, no se agregaron: ${result.withoutPrice.join(', ')}.`
        : '';
      const repeated = result.duplicated.length > 0
        ? ` Códigos de barras repetidos (solo quedó el primero): ${result.duplicated.join('; ')}.`
        : '';
      return `Inventario del ${result.generatedOn} aplicado a ${result.updated} producto(s).${missing}${repeated}`;
    });
  };

  if (!isMobileApp()) {
    return <p className="worker-portal-empty">La jornada se maneja desde la app de Android.</p>;
  }

  const nothingPending = !summary || (summary.sales === 0 && summary.reports === 0 && summary.returnReports === 0 && summary.deliveryResults === 0 && !summary.payments && !summary.edits);
  return (
    <>
      {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
      {notice && <p className="worker-portal-message" role="status">{notice}</p>}
      <section className="worker-portal-card worker-portal-transfer">
        <div className="worker-portal-section-heading">
          <h2>Vendido hoy</h2>
          <span>Se envía solo</span>
        </div>
        <strong>{formatMoney(today.total)} · {today.count} venta(s)</strong>
        <p className="worker-portal-hint">Tus ventas y visitas le llegan al administrador solas, juntas unos 2 minutos después de la última (o ya mismo con «Enviar ya», o al salir de la app); no tienes que cerrar nada.</p>
        {stale > 0 && <p className="worker-portal-message worker-portal-message--error">{staleWarning(stale)}</p>}
      </section>
      <SyncSummaryCard />
      <SyncTransportCard />
      <SyncFolderCard version={summary} />
      <details className="worker-portal-card worker-portal-transfer">
        <summary>Sin conexión con Drive</summary>
        <ActionButton
          className="worker-portal-file"
          label="Compartir mis ventas por WhatsApp o correo"
          pendingLabel="Preparando jornada…"
          disabled={busy || (nothingPending && !summary?.unconfirmed.length)}
          feedbackOptions={{ onPendingChange: setBusy }}
          onAction={async () => {
            try {
              // Lo sellado entra a la cola: si no se comparte, igual sale solo cuando vuelva la señal.
              if (!nothingPending) queueWorkdays(await closeWorkday(worker, reports, stores));
              const next = await getPendingSummary(reports);
              return await sendWorkdays(next.unconfirmed);
            } finally {
              await refresh();
            }
          }}
        />
        <label className="worker-portal-file">
          <span>Cargar inventario desde un archivo</span>
          <input
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={event => {
              receiveInventory(event.currentTarget.files?.[0]);
              event.currentTarget.value = '';
            }}
          />
        </label>
      </details>
    </>
  );
}
