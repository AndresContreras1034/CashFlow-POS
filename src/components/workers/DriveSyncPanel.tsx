import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  cleanDriveNow, describePublish, getDriveStatus, isDriveActive, isValidPublishTime, pendingDriveFiles,
  publishDriveNow, setDrivePublishSchedule, setDriveRoot,
  type DriveStatus,
} from '../../services/driveSync.service';
import { getWorkdaySyncPolicy, setWorkdaySyncPolicy, type WorkdaySyncPolicy } from '../../services/workdayImport.service';

interface Props {
  status: DriveStatus | null;
  busy: boolean;
  onChange: (status: DriveStatus | null) => void;
  onScan: () => Promise<void>;
  onLoad: () => void;
}

const when = (iso: string) => new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' });
const text = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Carpeta sincronizada de Google Drive: configuración, estado y «Traer de Drive». */
export function DriveSyncPanel({ status, busy, onChange, onScan, onLoad }: Props) {
  const [problem, setProblem] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
  const [policy, setPolicy] = useState<WorkdaySyncPolicy | null>(null);
  const active = isDriveActive(status);
  const remoteActive = status?.remoteUrl != null;
  const pending = pendingDriveFiles(status);

  useEffect(() => {
    if (!active) return;
    void getWorkdaySyncPolicy().then(setPolicy).catch(() => undefined);
  }, [active]);

  const choose = async () => {
    setProblem(null);
    try {
      const picked = await openDialog({ directory: true, multiple: false, title: 'Carpeta de Google Drive para sincronizar' });
      if (typeof picked !== 'string') return;
      onChange(await setDriveRoot(picked));
    } catch (cause) {
      setProblem(text(cause));
    }
  };

  const disable = async () => {
    try {
      onChange(await setDriveRoot(null));
    } catch (cause) {
      setProblem(text(cause));
    }
  };

  const requireSignature = async () => {
    try {
      setPolicy(await setWorkdaySyncPolicy(true));
    } catch (cause) {
      setProblem(text(cause));
    }
  };

  /** Publica el inventario para los celulares y revisa de una vez las jornadas que mandaron. */
  const syncNow = async () => {
    setProblem(null);
    setPublishNotice(null);
    setPublishing(true);
    try {
      const report = await publishDriveNow();
      await onScan();
      setPublishNotice(`${describePublish(report)} Se revisaron también las jornadas nuevas de los celulares.`);
      onChange(await getDriveStatus());
    } catch (cause) {
      setProblem(text(cause));
    } finally {
      setPublishing(false);
    }
  };

  const cleanNow = async () => {
    setProblem(null);
    try {
      await cleanDriveNow();
      onChange(await getDriveStatus());
    } catch (cause) {
      setProblem(text(cause));
    }
  };

  const saveSchedule = async (daily: boolean, time: string) => {
    if (!isValidPublishTime(time)) return;
    try {
      onChange(await setDrivePublishSchedule(daily, time));
    } catch (cause) {
      setProblem(text(cause));
    }
  };

  return (
    <section className="sync-card" aria-label="Sincronización con Google Drive">
      <header>
        <div>
          <h2>Google Drive</h2>
          <p>Los celulares dejan sus jornadas en una carpeta de Drive para escritorio. Nada se agrega sin que lo revises.</p>
        </div>
      </header>
      {!active ? (
        <div className="sync-actions">
          <button type="button" className="workers-button workers-button--primary" onClick={() => void choose()}>Elegir carpeta de Drive</button>
        </div>
      ) : (
        <>
          <p className="sync-impact">
            {status?.lastCheckAt ? `Último chequeo: ${when(status.lastCheckAt)}` : 'Aún sin chequear'}
            {' · '}{status?.processed ?? 0} procesada(s)
            {status?.errors ? ` · ${status.errors} con error` : ''}
          </p>
          {status?.lastError && <p className="sync-warning">{status.lastError}</p>}
          {status?.lastPublishError && <p className="sync-warning">{status.lastPublishError}</p>}
          {publishNotice && <p className="sync-notice" role="status">{publishNotice}</p>}
          {policy && !policy.require_signature && (
            <p className="sync-impact">
              Recomendado: exigir firma. Con Drive, cualquiera con acceso a la carpeta podría dejar un archivo.{' '}
              <button type="button" className="workers-link-button" onClick={() => void requireSignature()}>Exigir firma</button>
            </p>
          )}
          <div className="sync-actions">
            <button type="button" className="workers-button workers-button--primary" disabled={busy || pending === 0} onClick={onLoad}>
              Traer de Drive ({pending} nueva{pending === 1 ? '' : 's'})
            </button>
            <button type="button" className="workers-button" disabled={busy} onClick={() => void onScan()}>Revisar ahora</button>
          </div>
          <details className="sync-more">
            <summary>Ajustes de Drive</summary>
          <ul className="sync-list">
            <li><div>
              <strong>{status?.syncDir}</strong>
              <small>{status?.lastCheckAt ? `Último chequeo: ${when(status.lastCheckAt)}` : 'Aún sin chequear'}</small>
              <small>Nuevas: {status?.ready ?? 0} · Con error: {status?.errors ?? 0} · Procesadas: {status?.processed ?? 0} · En cuarentena (rechazadas): {status?.rejected ?? 0}</small>
              {status?.lastError && <small className="sync-warning">{status.lastError}</small>}
            </div></li>
          </ul>
          <ul className="sync-list">
            <li><div>
              <strong>Publicación hacia los celulares</strong>
              <small>
                {status?.lastPublishAt ? `Último publicado: ${when(status.lastPublishAt)}` : 'Aún no se ha publicado'}
                {status?.lastPublishSummary ? ` · ${status.lastPublishSummary}` : ''}
              </small>
              {status?.lastPublishError && <small className="sync-warning">{status.lastPublishError}</small>}
              <label>
                <input
                  type="checkbox"
                  checked={status?.publishDaily ?? true}
                  onChange={event => void saveSchedule(event.target.checked, status?.publishTime ?? '06:00')}
                />{' '}
                Publicar cada día a las{' '}
                <input
                  type="time"
                  value={status?.publishTime ?? '06:00'}
                  aria-label="Hora diaria de publicación"
                  onChange={event => void saveSchedule(status?.publishDaily ?? true, event.target.value)}
                />
              </label>
            </div></li>
          </ul>
          <ul className="sync-list">
            <li><div>
              <strong>Espacio en Drive: {((status?.folderBytes ?? 0) / 1_048_576).toFixed(1)} MB</strong>
              <small>Cada día se borra lo archivado hace más de 30 días y las jornadas procesadas o rechazadas hace más de 90.</small>
              <small>
                {status?.lastCleanupAt ? `Última limpieza: ${when(status.lastCleanupAt)} · ${status.lastCleanupSummary}` : 'Aún no se ha limpiado'}
              </small>
            </div></li>
          </ul>
            <div className="sync-actions">
            <button type="button" className="workers-button" disabled={publishing} onClick={() => void syncNow()}>
              {publishing ? 'Sincronizando…' : 'Sincronizar ahora'}
            </button>
            <button type="button" className="workers-button" onClick={() => void cleanNow()}>Limpiar ahora</button>
            <button type="button" className="workers-button" onClick={() => void choose()}>Cambiar carpeta</button>
            <button type="button" className="workers-button" onClick={() => void disable()}>Desactivar</button>
            </div>
          </details>
        </>
      )}
      {remoteActive && (
        <small className={status?.remoteKeySaved ? undefined : 'sync-warning'}>
          {status?.remoteKeySaved ? 'Clave guardada' : 'Falta la clave de la conexión directa con Drive'}
        </small>
      )}
      {problem && <p className="sync-error" role="alert">{problem}</p>}
    </section>
  );
}
