import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { setDriveRoot, pendingDriveFiles, type DriveStatus } from '../../services/driveSync.service';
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
  const [policy, setPolicy] = useState<WorkdaySyncPolicy | null>(null);
  const active = status?.rootDir != null;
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
          <ul className="sync-list">
            <li><div>
              <strong>{status?.syncDir}</strong>
              <small>{status?.lastCheckAt ? `Último chequeo: ${when(status.lastCheckAt)}` : 'Aún sin chequear'}</small>
              <small>Nuevas: {status?.ready ?? 0} · Con error: {status?.errors ?? 0} · Procesadas: {status?.processed ?? 0} · En cuarentena (rechazadas): {status?.rejected ?? 0}</small>
              {status?.lastError && <small className="sync-warning">{status.lastError}</small>}
            </div></li>
          </ul>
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
            <button type="button" className="workers-button" onClick={() => void choose()}>Cambiar carpeta</button>
            <button type="button" className="workers-button" onClick={() => void disable()}>Desactivar</button>
          </div>
        </>
      )}
      {problem && <p className="sync-error" role="alert">{problem}</p>}
    </section>
  );
}
