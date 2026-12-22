import { useEffect, useState } from 'react';
import {
  cleanDriveNow, clearDriveRemote, describePublish, describeRemoteTest, getDriveStatus, isDriveActive, isValidPublishTime,
  pendingDriveFiles, publishDriveNow, setDrivePublishSchedule, setDriveRemote, testDriveRemote,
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

/** Conexión directa con Google Drive: configuración, estado y «Traer de Drive». */
export function DriveSyncPanel({ status, busy, onChange, onScan, onLoad }: Props) {
  const [problem, setProblem] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
  const [policy, setPolicy] = useState<WorkdaySyncPolicy | null>(null);
  const active = isDriveActive(status);
  const remoteActive = status?.remoteUrl != null;
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [connecting, setConnecting] = useState(false);
  const pending = pendingDriveFiles(status);

  useEffect(() => {
    if (!active) return;
    void getWorkdaySyncPolicy().then(setPolicy).catch(() => undefined);
  }, [active]);

  const testConnection = async () => {
    setProblem(null);
    setPublishNotice(null);
    setConnecting(true);
    try {
      setPublishNotice(describeRemoteTest(await testDriveRemote(url.trim() || status?.remoteUrl || '', key)));
    } catch (cause) {
      setProblem(text(cause));
    } finally {
      setConnecting(false);
    }
  };

  const saveConnection = async () => {
    setProblem(null);
    setConnecting(true);
    try {
      onChange(await setDriveRemote(url.trim() || status?.remoteUrl || '', key));
      setKey('');
      setUrl('');
    } catch (cause) {
      setProblem(text(cause));
    } finally {
      setConnecting(false);
    }
  };

  const disable = async () => {
    try {
      onChange(await clearDriveRemote());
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
          <h2>{status?.transportMode === 'relay' ? 'Relé en internet' : status?.transportMode === 'both' ? 'Google Drive y relé' : 'Google Drive'}</h2>
          <p>
            {status?.transportMode === 'relay'
              ? 'Los celulares dejan sus jornadas en el relé y el PC las trae. Nada se agrega sin que lo revises.'
              : 'Los celulares dejan sus jornadas en Google Drive y el PC las trae por conexión directa. Nada se agrega sin que lo revises.'}
            {' '}El transporte se elige en Ajustes → Sincronización.
          </p>
        </div>
      </header>
      {!active ? (
        <div className="sync-connection">
              <input
                type="url"
                value={url}
                placeholder={status?.remoteUrl ?? 'Dirección del script (https://script.google.com/…/exec)'}
                aria-label="Dirección del script de Drive"
                onChange={event => setUrl(event.target.value)}
              />
              <input
                type="password"
                value={key}
                placeholder={status?.remoteKeySaved ? 'Clave guardada (déjala vacía para conservarla)' : 'Clave del script'}
                aria-label="Clave del script de Drive"
                autoComplete="off"
                onChange={event => setKey(event.target.value)}
              />
              <div className="sync-actions">
                <button type="button" className="workers-button" disabled={connecting} onClick={() => void testConnection()}>Probar conexión</button>
                <button type="button" className="workers-button workers-button--primary" disabled={connecting} onClick={() => void saveConnection()}>Guardar</button>
              </div>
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
              Recomendado: exigir firma. Con Drive, cualquiera con acceso a la carpeta compartida podría dejar un archivo.{' '}
              <button type="button" className="workers-link-button" onClick={() => void requireSignature()}>Exigir firma</button>
            </p>
          )}
          <div className="sync-actions">
            <button type="button" className="workers-button workers-button--primary" disabled={busy || pending === 0} onClick={onLoad}>
              {status?.transportMode === 'relay' ? 'Traer jornadas' : 'Traer de Drive'} ({pending} nueva{pending === 1 ? '' : 's'})
            </button>
            <button type="button" className="workers-button" disabled={busy} onClick={() => void onScan()}>Revisar ahora</button>
          </div>
          <details className="sync-more">
            <summary>Ajustes de Drive</summary>
          <ul className="sync-list">
            <li><div>
              <strong>Conexión directa con Drive</strong>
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
              <strong>Limpieza de Drive</strong>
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
            <button type="button" className="workers-button" onClick={() => void disable()}>Quitar conexión</button>
            </div>
            <div className="sync-connection">
                  <input
                    type="url"
                    value={url}
                    placeholder={status?.remoteUrl ?? 'Dirección del script (https://script.google.com/…/exec)'}
                    aria-label="Dirección del script de Drive"
                    onChange={event => setUrl(event.target.value)}
                  />
                  <input
                    type="password"
                    value={key}
                    placeholder={status?.remoteKeySaved ? 'Clave guardada (déjala vacía para conservarla)' : 'Clave del script'}
                    aria-label="Clave del script de Drive"
                    autoComplete="off"
                    onChange={event => setKey(event.target.value)}
                  />
                  <div className="sync-actions">
                    <button type="button" className="workers-button" disabled={connecting} onClick={() => void testConnection()}>Probar conexión</button>
                    <button type="button" className="workers-button workers-button--primary" disabled={connecting} onClick={() => void saveConnection()}>Guardar</button>
                  </div>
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
