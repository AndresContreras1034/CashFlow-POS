import React, { useEffect, useState } from 'react';
import {
  getMonitoringStatus,
  previewMonitoringReport,
  sendMonitoringReport,
  setMonitoringEnabled,
  type MonitoringStatus,
} from '../../services/monitoring.service';

interface MonitoringPanelProps {
  onToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;
}

/**
 * Informe técnico diario al soporte (docs/MONITOREO.md). El dueño ve qué se
 * envía y lo puede apagar.
 */
export const MonitoringPanel: React.FC<MonitoringPanelProps> = ({ onToast }) => {
  const [status, setStatus] = useState<MonitoringStatus | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    getMonitoringStatus()
      .then(setStatus)
      .catch((cause: unknown) => onToast(`No se pudo leer el monitoreo: ${String(cause)}`, 'error'));

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!status) return null;

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    try {
      await setMonitoringEnabled(enabled);
      await load();
      onToast(enabled ? 'Informe al soporte activado.' : 'Informe al soporte desactivado.', 'success');
    } catch (cause) {
      onToast(String(cause), 'error');
    } finally {
      setBusy(false);
    }
  };

  const sendNow = async () => {
    setBusy(true);
    try {
      const sent = await sendMonitoringReport();
      onToast(sent ? 'Informe enviado al soporte.' : 'El informe está desactivado.', sent ? 'success' : 'info');
    } catch (cause) {
      onToast(String(cause), 'error');
    } finally {
      await load();
      setBusy(false);
    }
  };

  const showPreview = async () => {
    if (preview) {
      setPreview(null);
      return;
    }
    try {
      setPreview(JSON.stringify(await previewMonitoringReport(), null, 2));
    } catch (cause) {
      onToast(String(cause), 'error');
    }
  };

  return (
    <>
      <h3 className="settings-section-title">Informe al soporte</h3>
      <p className="connection-note">
        Una vez al día se envía al soporte un informe técnico: versión, estado de la base y de
        los backups, y la cantidad de errores. No incluye ventas, clientes, usuarios ni textos de
        errores.
      </p>
      {!status.configured ? (
        <p className="connection-note">Esta instalación no tiene configurado el envío.</p>
      ) : (
        <>
          <div className="settings-switch-list">
            <label className="settings-switch">
              <span>Enviar el informe diario</span>
              <input
                type="checkbox"
                checked={status.enabled}
                disabled={busy}
                onChange={event => void toggle(event.target.checked)}
              />
              <span className="settings-switch-track" />
            </label>
          </div>
          {status.last_attempt_at && (
            <p className="connection-note">
              Último envío: {new Date(status.last_attempt_at).toLocaleString('es-CO')}
              {status.last_error ? ` · No se pudo enviar: ${status.last_error}` : ' · correcto'}
            </p>
          )}
        </>
      )}
      <div className="connection-actions" style={{ justifyContent: 'flex-start' }}>
        <button type="button" className="btn btn-ghost" onClick={() => void showPreview()}>
          {preview ? 'Ocultar el informe' : 'Ver qué se envía'}
        </button>
        {status.configured && status.enabled && (
          <button type="button" className="btn btn-ghost" onClick={() => void sendNow()} disabled={busy}>
            {busy ? 'Enviando…' : 'Enviar informe ahora'}
          </button>
        )}
      </div>
      {preview && <pre className="connection-preview">{preview}</pre>}
    </>
  );
};
