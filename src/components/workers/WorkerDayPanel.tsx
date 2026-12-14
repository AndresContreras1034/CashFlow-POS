import { useCallback, useEffect, useState } from 'react';
import { applyInventory, closeWorkday, getPendingSummary } from '../../services/mobileApp.service';
import type { WorkdayExport, WorkerProfile } from '../../types/workforce';
import { formatMoney } from '../../utils/format';
import { isMobileApp } from '../../utils/mobileMode';
import type { RouteStore } from '../../utils/routeStores';
import { saveJsonFile } from '../../utils/saveFile';
import { signWorkdays, workdayKeyFingerprint } from '../../utils/signedWorkday';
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

/** Un solo archivo aunque haya varios días: el administrador acepta `{ workdays: [...] }`. */
async function exportWorkdays(workdays: WorkdayExport[]): Promise<string> {
  const last = workdays[workdays.length - 1];
  // Con la hora: si el nombre se repite, Android guarda "….json (1)", sin extensión.
  const savedAt = new Date().toLocaleTimeString('en-GB').replace(/:/g, '');
  const fileName = `jornada-${last.worker.id}-${last.shift.opened_at.slice(0, 10)}-${savedAt}.json`;
  const saved = await saveJsonFile(fileName, await signWorkdays(workdays));
  return saved
    ? `Se guardó ${fileName}. Envíalo a tu administrador.`
    : 'No guardaste el archivo. Toca "Volver a guardar la última".';
}

export function WorkerDayPanel({ worker, reports, stores, onSummary }: Props) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  useEffect(() => {
    if (!isMobileApp()) return;
    workdayKeyFingerprint().then(setFingerprint).catch(cause => setError(message(cause)));
  }, []);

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

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (cause) {
      setError(message(cause));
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
      return `Inventario del ${result.generatedOn} aplicado a ${result.updated} producto(s).${missing}`;
    });
  };

  if (!isMobileApp()) {
    return <p className="worker-portal-empty">La jornada se maneja desde la app de Android.</p>;
  }

  const nothingPending = !summary || (summary.sales === 0 && summary.reports === 0);
  // «La última» no basta si quedó atrás una jornada que el PC no ha confirmado.
  const olderUnconfirmed = summary?.unconfirmed.some(
    workday => !summary.lastExport.some(last => last.export_id === workday.export_id),
  );

  return (
    <>
      {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
      {notice && <p className="worker-portal-message" role="status">{notice}</p>}
      <section className="worker-portal-card worker-portal-transfer">
        <div className="worker-portal-section-heading">
          <h2>Cerrar jornada</h2>
          <span>Para el administrador</span>
        </div>
        <strong>
          {nothingPending
            ? 'No tienes nada pendiente por enviar'
            : `${summary.sales} venta(s) · ${formatMoney(summary.total)} · ${summary.reports} informe(s)`}
        </strong>
        <button
          type="button"
          className="worker-portal-primary"
          onClick={() => void run(async () => exportWorkdays(await closeWorkday(worker, reports, stores)))}
          disabled={busy || nothingPending}
        >
          Cerrar jornada y guardar
        </button>
        {summary && summary.lastExport.length > 0 && (
          <button
            type="button"
            className="worker-portal-file"
            disabled={busy}
            onClick={() => void run(() => exportWorkdays(summary.lastExport))}
          >
            Volver a guardar la última
          </button>
        )}
        {summary && olderUnconfirmed && (
          <button
            type="button"
            className="worker-portal-file"
            disabled={busy}
            onClick={() => void run(() => exportWorkdays(summary.unconfirmed))}
          >
            Guardar todas las sin confirmar ({summary.unconfirmed.length})
          </button>
        )}
        {fingerprint && (
          <small>Huella de este celular: <strong>{fingerprint}</strong></small>
        )}
      </section>
      <section className="worker-portal-card worker-portal-transfer">
        <div className="worker-portal-section-heading">
          <h2>Recibir inventario</h2>
          <span>Del administrador</span>
        </div>
        <label className="worker-portal-file">
          <span>Elegir archivo de inventario</span>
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
      </section>
    </>
  );
}
