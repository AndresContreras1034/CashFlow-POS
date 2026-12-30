import { useEffect, useState } from 'react';
import {
  cleanDriveNow, clearDriveRemote, describePublish, describeRemoteTest, getDriveStatus, isDriveActive, isValidPublishTime,
  pendingDriveFiles, publishDriveNow, setDrivePublishSchedule, setDriveRemote, testDriveRemote,
  type DriveScanOutcome, type DriveStatus,
} from '../../services/driveSync.service';
import { ActionButton, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { plainSyncError, useSyncAdvanced } from '../../utils/syncAdvanced';
import { getWorkdaySyncPolicy, setWorkdaySyncPolicy, type WorkdaySyncPolicy } from '../../services/workdayImport.service';

interface Props {
  status: DriveStatus | null;
  busy: boolean;
  onChange: (status: DriveStatus | null) => void;
  onScan: () => Promise<DriveScanOutcome | void>;
  onLoad: () => Promise<string | void>;
}

const when = (iso: string) => new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' });

/** Conexión directa con Google Drive: configuración, estado y «Traer de Drive». */
export function DriveSyncPanel({ status, busy, onChange, onScan, onLoad }: Props) {
  const { advanced, onTitleClick } = useSyncAdvanced();
  const [policy, setPolicy] = useState<WorkdaySyncPolicy | null>(null);
  const active = isDriveActive(status);
  const remoteActive = status?.remoteUrl != null;
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const pending = pendingDriveFiles(status);

  useEffect(() => {
    if (!active) return;
    void getWorkdaySyncPolicy().then(setPolicy).catch(() => undefined);
  }, [active]);

  const schedule = useAction({ errorPrefix: 'No se pudo guardar el horario' });

  const testConnection = async () => {
    return describeRemoteTest(await testDriveRemote(url.trim() || status?.remoteUrl || '', key));
  };

  const saveConnection = async () => {
    onChange(await setDriveRemote(url.trim() || status?.remoteUrl || '', key));
    setKey('');
    setUrl('');
    return 'Conexión guardada';
  };

  const disable = async () => {
    onChange(await clearDriveRemote());
    return 'Conexión quitada';
  };

  const requireSignature = async () => {
    setPolicy(await setWorkdaySyncPolicy(true));
    return 'Ahora se exige firma en todas las jornadas';
  };

  /** Revisa Drive/relé y dice cuántas jornadas nuevas hay (o «Sin novedades»). */
  const scanNow = async () => {
    const outcome = await onScan();
    if (outcome?.error) throw new Error(outcome.error);
    const waiting = outcome ? pendingDriveFiles(outcome.status) : 0;
    return waiting > 0 ? `${waiting} jornada(s) nueva(s) para traer` : 'Sin novedades';
  };

  /** Publica el inventario para los celulares y revisa de una vez las jornadas que mandaron. */
  const syncNow = async () => {
    const report = await publishDriveNow();
    const outcome = await onScan();
    onChange(await getDriveStatus());
    const waiting = outcome ? pendingDriveFiles(outcome.status) : 0;
    return `${describePublish(report)} ${waiting > 0 ? `Hay ${waiting} jornada(s) nueva(s) de los celulares.` : 'Sin jornadas nuevas de los celulares.'}`;
  };

  const cleanNow = async () => {
    await cleanDriveNow();
    const next = await getDriveStatus();
    onChange(next);
    return next.lastCleanupSummary ? `Limpieza hecha: ${next.lastCleanupSummary}` : 'Limpieza hecha';
  };

  const saveSchedule = (daily: boolean, time: string) => {
    if (!isValidPublishTime(time)) return;
    void schedule.run(async () => {
      onChange(await setDrivePublishSchedule(daily, time));
      return daily ? `Se publicará cada día a las ${time}` : 'Publicación diaria desactivada';
    });
  };

  if (!advanced) {
    const problem = status?.lastError ?? status?.lastPublishError;
    return (
      <section className="sync-card" aria-label="Sincronización con los celulares">
        <header>
          <div>
            <h2 onClick={onTitleClick}>Sincronización con los celulares</h2>
            <p>
              {active
                ? `Activa. ${status?.lastCheckAt ? `Último chequeo: ${when(status.lastCheckAt)}` : 'Aún sin chequear'}`
                : 'Todavía no está configurada. Llama a quien te instaló el programa.'}
            </p>
          </div>
        </header>
        {problem && <p className="sync-warning">{plainSyncError(problem)}</p>}
        {active && (
          <div className="sync-actions">
            <ActionButton className="workers-button workers-button--primary" disabled={busy || pending === 0} action={onLoad} pendingLabel="Trayendo…" errorPrefix="No se pudo traer las jornadas">
              Traer jornadas ({pending} nueva{pending === 1 ? '' : 's'})
            </ActionButton>
            <ActionButton className="workers-button" disabled={busy} action={syncNow} pendingLabel="Sincronizando…" errorPrefix="No se pudo sincronizar">Sincronizar ahora</ActionButton>
          </div>
        )}
      </section>
    );
  }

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
                <ActionButton className="workers-button" action={testConnection} pendingLabel="Probando…" errorPrefix="No se pudo probar la conexión">Probar conexión</ActionButton>
                <ActionButton className="workers-button workers-button--primary" action={saveConnection} pendingLabel="Guardando…" errorPrefix="No se pudo guardar la conexión">Guardar</ActionButton>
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
          {policy && !policy.require_signature && (
            <p className="sync-impact">
              Recomendado: exigir firma. Con Drive, cualquiera con acceso a la carpeta compartida podría dejar un archivo.{' '}
              <ActionButton className="workers-link-button" action={requireSignature} pendingLabel="Guardando…" errorPrefix="No se pudo exigir la firma">Exigir firma</ActionButton>
            </p>
          )}
          <div className="sync-actions">
            <ActionButton className="workers-button workers-button--primary" disabled={busy || pending === 0} action={onLoad} pendingLabel="Trayendo…" errorPrefix="No se pudo traer las jornadas">
              {status?.transportMode === 'relay' ? 'Traer jornadas' : 'Traer de Drive'} ({pending} nueva{pending === 1 ? '' : 's'})
            </ActionButton>
            <ActionButton className="workers-button" disabled={busy} action={scanNow} pendingLabel="Revisando…" errorPrefix="No se pudo revisar">Revisar ahora</ActionButton>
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
                  onChange={event => saveSchedule(event.target.checked, status?.publishTime ?? '06:00')}
                />{' '}
                Publicar cada día a las{' '}
                <input
                  type="time"
                  value={status?.publishTime ?? '06:00'}
                  aria-label="Hora diaria de publicación"
                  onChange={event => saveSchedule(status?.publishDaily ?? true, event.target.value)}
                />
              </label>
              <ActionStatus state={schedule.state} message={schedule.message} />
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
            <ActionButton className="workers-button" action={syncNow} pendingLabel="Sincronizando…" errorPrefix="No se pudo sincronizar">Sincronizar ahora</ActionButton>
            <ActionButton className="workers-button" action={cleanNow} pendingLabel="Limpiando…" errorPrefix="No se pudo limpiar">Limpiar ahora</ActionButton>
            <ActionButton className="workers-button" action={disable} pendingLabel="Quitando…" errorPrefix="No se pudo quitar la conexión">Quitar conexión</ActionButton>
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
                    <ActionButton className="workers-button" action={testConnection} pendingLabel="Probando…" errorPrefix="No se pudo probar la conexión">Probar conexión</ActionButton>
                    <ActionButton className="workers-button workers-button--primary" action={saveConnection} pendingLabel="Guardando…" errorPrefix="No se pudo guardar la conexión">Guardar</ActionButton>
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
    </section>
  );
}
