import React, { useEffect, useState } from 'react';
import { ConnectionWizard } from '../connection/ConnectionWizard';
import { DiagnosticsButton } from '../connection/DiagnosticsButton';
import { UpdatePanel } from '../updates/UpdatePanel';
import { MonitoringPanel } from './MonitoringPanel';
import { getConnectionStatus } from '../../services/connection.service';
import { SOURCE_LABELS, type ConnectionStatus } from '../../types/connection';
import '../connection/Connection.css';

interface ConnectionSettingsProps {
  onToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;
}

/** Ajustes → Conexión y soporte: base actual, diagnóstico y actualizaciones. */
export const ConnectionSettings: React.FC<ConnectionSettingsProps> = ({ onToast }) => {
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [changing, setChanging] = useState(false);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    getConnectionStatus()
      .then(setStatus)
      .catch((cause: unknown) => onToast(`No se pudo leer la conexión: ${String(cause)}`, 'error'));
  }, [onToast]);

  return (
    <section className="settings-section">
      <h2 className="settings-section-title">Conexión y soporte</h2>

      {status && (
        <dl className="connection-summary">
          <dt>Origen</dt>
          <dd>{SOURCE_LABELS[status.source]}</dd>
          {status.current && (
            <>
              <dt>Servidor</dt>
              <dd>
                {status.current.embedded ? 'Base incluida en este equipo' : `${status.current.host}:${status.current.port}`}
              </dd>
              <dt>Base de datos</dt>
              <dd>{status.current.database}</dd>
              <dt>Usuario</dt>
              <dd>{status.current.username}</dd>
              <dt>Contraseña</dt>
              <dd>{status.has_saved_password ? 'Guardada en el Administrador de credenciales' : 'Sin contraseña'}</dd>
            </>
          )}
        </dl>
      )}
      {status?.source === 'environment' && (
        <p className="connection-note">
          La conexión viene de la variable DATABASE_URL del sistema, que tiene prioridad sobre lo que se guarde aquí.
        </p>
      )}

      <div className="connection-actions" style={{ justifyContent: 'flex-start' }}>
        <DiagnosticsButton onDone={(text, ok) => onToast(text, ok ? 'success' : 'error')} />
        {!changing && (
          <button type="button" className="btn btn-ghost" onClick={() => setChanging(true)}>
            Cambiar conexión…
          </button>
        )}
      </div>

      {changing && !restarting && (
        <>
          <p className="connection-problem">
            Al cambiar la base, CashFlow POS se reinicia y todos deben volver a entrar con su PIN.
            Los datos de la base actual no se mueven: para llevarlos, usa un backup.
          </p>
          <ConnectionWizard
            initial={status?.current}
            embeddedAvailable={status?.embedded_available}
            onActivated={result => {
              if (result.restarting) {
                setRestarting(true);
                onToast('Conexión guardada. Reiniciando CashFlow POS…', 'success');
              }
            }}
          />
          <div className="connection-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setChanging(false)}>
              Cancelar
            </button>
          </div>
        </>
      )}
      {restarting && <p role="status">Reiniciando…</p>}

      <MonitoringPanel onToast={onToast} />

      <h3 className="settings-section-title">Actualizaciones</h3>
      <UpdatePanel />
    </section>
  );
};
