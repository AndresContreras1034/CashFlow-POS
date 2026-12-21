import { useCallback, useEffect, useState } from 'react';
import { applyInventory, closeWorkday, getPendingSummary } from '../../services/mobileApp.service';
import type { WorkdayExport, WorkerProfile } from '../../types/workforce';
import { formatMoney } from '../../utils/format';
import { isMobileApp } from '../../utils/mobileMode';
import type { RouteStore } from '../../utils/routeStores';
import { workdayKeyFingerprint } from '../../utils/signedWorkday';
import { staleWarning, staleWorkdays } from '../../utils/unconfirmed';
import { queueAndUpload } from '../../services/driveSync.service';
import { SyncFolderCard } from './SyncFolderCard';
import { WorkdayHistory } from './WorkdayHistory';
import { getAdminEmail, isEmail, saveAdminEmail, saveWorkdays, shareWorkdays } from '../../utils/workdayFile';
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
  const fileName = await saveWorkdays(workdays);
  return fileName
    ? `Se guardó ${fileName}. Envíalo a tu administrador.`
    : 'No guardaste el archivo. Toca "Volver a guardar la última".';
}

async function sendWorkdays(workdays: WorkdayExport[]): Promise<string> {
  await shareWorkdays(workdays);
  return 'Elige la app para enviar y revisa que el archivo salga adjunto.';
}

export function WorkerDayPanel({ worker, reports, stores, onSummary }: Props) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [email, setEmail] = useState(getAdminEmail);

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

  const stale = staleWorkdays(summary?.unconfirmed ?? []).length;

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
        {stale > 0 && <p className="worker-portal-message worker-portal-message--error">{staleWarning(stale)}</p>}
        <strong>
          {nothingPending
            ? 'No tienes nada pendiente por enviar'
            : `${summary.sales} venta(s) · ${formatMoney(summary.total)} · ${summary.reports} informe(s)`}
        </strong>
        <button
          type="button"
          className="worker-portal-primary"
          onClick={() => void run(async () => {
            const workdays = await closeWorkday(worker, reports, stores);
            // A la carpeta de Drive primero (en cola si no hay red); el archivo manual sigue siendo el respaldo.
            const sync = await queueAndUpload(workdays).catch(() => null);
            const saved = await exportWorkdays(workdays);
            if (!sync) return saved;
            return sync.failed.length > 0
              ? `${saved} Quedó en cola para subir a Drive cuando haya red.`
              : `${saved} También se guardó en la carpeta de Drive; llegará al PC cuando Drive la suba.`;
          })}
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
        {summary && summary.lastExport.length > 0 && (
          <button
            type="button"
            className="worker-portal-primary"
            disabled={busy}
            onClick={() => void run(() => sendWorkdays(summary.lastExport))}
          >
            Compartir la última jornada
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
        {summary && olderUnconfirmed && (
          <button
            type="button"
            className="worker-portal-file"
            disabled={busy}
            onClick={() => void run(() => sendWorkdays(summary.unconfirmed))}
          >
            Compartir todas las sin confirmar ({summary.unconfirmed.length})
          </button>
        )}
        <label className="worker-portal-email">
          <span>Correo del administrador (opcional)</span>
          <input
            type="email"
            inputMode="email"
            autoCapitalize="none"
            maxLength={120}
            value={email}
            placeholder="administrador@ejemplo.com"
            onChange={event => {
              setEmail(event.target.value);
              saveAdminEmail(event.target.value);
            }}
          />
          {email.trim() !== '' && !isEmail(email) && <small>Revisa el correo: no parece completo.</small>}
        </label>
      </section>
      {fingerprint && (
        <section className="worker-portal-card worker-portal-transfer">
          <div className="worker-portal-section-heading">
            <h2>Huella de este celular</h2>
            <span>Para vincularlo</span>
          </div>
          <strong style={{ userSelect: 'all' }}>{fingerprint}</strong>
          <p className="worker-portal-hint">
            El administrador la compara en el PC. Si desinstalas la app o borras sus datos, esta clave se pierde y habrá que vincular el celular otra vez.
          </p>
          <button
            type="button"
            className="worker-portal-file"
            onClick={() => {
              void Promise.resolve()
                .then(() => navigator.clipboard.writeText(fingerprint))
                .then(() => setNotice('Huella copiada.'))
                .catch(() => setError('No se pudo copiar. Mantén presionada la huella para copiarla.'));
            }}
          >
            Copiar huella
          </button>
        </section>
      )}
      {isMobileApp() && <WorkdayHistory version={summary} />}
      <SyncFolderCard version={summary} />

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
