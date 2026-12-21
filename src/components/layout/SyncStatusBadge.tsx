import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getDriveStatus, isDriveActive, type DriveStatus } from '../../services/driveSync.service';
import '../backup/BackupStatusBadge.css';

const EVERY_MS = 30_000;

const ago = (minutes: number): string => {
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
};

/** Cuándo fue la última vez que el PC revisó o publicó en la carpeta de Drive. */
export function SyncStatusBadge() {
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    const load = () => void getDriveStatus().then(setStatus).catch(() => undefined);
    load();
    const timer = window.setInterval(load, EVERY_MS);
    return () => window.clearInterval(timer);
  }, []);
  if (!status || !isDriveActive(status)) return null;

  const last = Math.max(0, ...[status.lastCheckAt, status.lastPublishAt].map(value => (value ? Date.parse(value) : 0)));
  const minutes = last ? Math.max(0, Math.floor((Date.now() - last) / 60_000)) : null;
  // El PC revisa cada 5 minutos: pasado un cuarto de hora algo no está bien.
  const level = status.lastError || status.lastPublishError || minutes === null || minutes > 60
    ? 'critical' : minutes > 15 ? 'notice' : 'ok';

  return (
    <button
      type="button"
      className={`backup-badge-btn backup-badge-btn--${level}`}
      onClick={() => navigate('/workers')}
      title={status.lastError ?? status.lastPublishError ?? 'Ir a Recepción de jornadas'}
    >
      <span className="backup-badge-dot" aria-hidden="true" />
      {minutes === null ? 'Sin sincronizar' : `Sincronizado ${ago(minutes)}`}
    </button>
  );
}
