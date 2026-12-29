import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getDriveStatus, isDriveActive, type DriveStatus } from '../../services/driveSync.service';
import { getRelayStatus, sortAlerts, type RelayAlert } from '../../services/relay.service';
import '../backup/BackupStatusBadge.css';

const EVERY_MS = 30_000;

const ago = (minutes: number): string => {
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
};

/** Cuándo fue la última vez que el PC revisó o publicó en Drive. */
export function SyncStatusBadge() {
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [alerts, setAlerts] = useState<RelayAlert[]>([]);
  // Lecturas seguidas que fallaron. Además redibuja: sin esto «hace un momento» se quedaba congelado.
  const [failures, setFailures] = useState(0);
  const navigate = useNavigate();
  useEffect(() => {
    const load = () => void getDriveStatus()
      .then(next => {
        setStatus(next);
        setFailures(0);
        if (next.relayActive) void getRelayStatus().then(relay => setAlerts(relay.alerts)).catch(() => undefined);
        else setAlerts([]);
      })
      .catch(() => setFailures(count => count + 1));
    load();
    const timer = window.setInterval(load, EVERY_MS);
    return () => window.clearInterval(timer);
  }, []);
  // Un fallo suelto no alarma (la base puede estar ocupada); dos seguidos ya son un minuto a ciegas.
  const blind = failures >= 2;
  if (!status && blind) {
    return (
      <button type="button" className="backup-badge-btn backup-badge-btn--notice" onClick={() => navigate('/workers')}
        title="El PC no pudo leer el estado de la sincronización. Se vuelve a intentar cada 30 segundos.">
        <span className="backup-badge-dot" aria-hidden="true" />
        No se pudo leer la sincronización
      </button>
    );
  }
  if (!status || !isDriveActive(status)) return null;

  const last = Math.max(0, ...[status.lastCheckAt, status.lastPublishAt].map(value => (value ? Date.parse(value) : 0)));
  const minutes = last ? Math.max(0, Math.floor((Date.now() - last) / 60_000)) : null;
  // El PC revisa cada 30 s: pasado un cuarto de hora algo no está bien.
  const relayCritical = alerts.find(alert => alert.level === 'critical');
  const relayWarning = alerts.find(alert => alert.level === 'warning');
  // Lo que se muestra junto al estado: lo más grave primero; una novedad (info) también se ve, sin pintar de rojo.
  const headline = sortAlerts(alerts)[0] ?? null;
  const level = status.lastError || status.lastPublishError || relayCritical || minutes === null || minutes > 60
    ? 'critical' : relayWarning || blind || minutes > 15 ? 'notice' : 'ok';

  return (
    <button
      type="button"
      className={`backup-badge-btn backup-badge-btn--${level}`}
      onClick={() => navigate(status.relayActive && headline ? '/settings' : '/workers', status.relayActive && headline ? { state: { section: 'sync' } } : undefined)}
      title={headline?.message ?? status.lastError ?? status.lastPublishError ?? 'Ir a Recepción de jornadas'}
    >
      <span className="backup-badge-dot" aria-hidden="true" />
      {minutes === null ? 'Sin sincronizar' : `Sincronizado ${ago(minutes)}`}
      {blind ? ' · no se pudo actualizar' : ''}
      {status.relayActive && headline ? ` · ${headline.title}` : ''}
    </button>
  );
}
