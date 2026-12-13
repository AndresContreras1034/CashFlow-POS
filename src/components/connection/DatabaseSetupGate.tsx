import React, { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getConnectionStatus } from '../../services/connection.service';
import type { ActivationResult, ConnectionStatus } from '../../types/connection';
import { isMobileApp } from '../../utils/mobileMode';
import { ConnectionWizard } from './ConnectionWizard';
import { DiagnosticsButton } from './DiagnosticsButton';
import '../licensing/LicenseGate.css';
import './Connection.css';

/**
 * Primera pantalla del escritorio: si la base no está lista (instalación
 * nueva o PostgreSQL caído), muestra el asistente de conexión en vez de
 * cerrar la app.
 */
export const DatabaseSetupGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const applies = isTauri() && !isMobileApp();
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [ready, setReady] = useState(!applies);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    if (!applies) return;
    getConnectionStatus()
      .then(next => {
        setStatus(next);
        setReady(next.ready);
      })
      // Un backend sin este comando no tiene modo configuración: seguir.
      .catch(() => setReady(true));
  }, [applies]);

  if (ready && warnings.length === 0) return <>{children}</>;

  const activated = (result: ActivationResult) => {
    if (result.warnings.length > 0) setWarnings(result.warnings);
    setReady(true);
  };

  if (ready) {
    return (
      <main className="license-screen">
        <section className="license-card connection-card">
          <div className="license-brand">CASHFLOW POS</div>
          <h1>Base conectada, con avisos</h1>
          {warnings.map(warning => (
            <p key={warning} className="connection-problem">{warning}</p>
          ))}
          <button type="button" className="license-activate" onClick={() => setWarnings([])}>
            Continuar
          </button>
        </section>
      </main>
    );
  }

  if (!status) {
    return (
      <main className="license-screen">
        <section className="license-card">
          <div className="license-brand">CASHFLOW POS</div>
          <p role="status">Conectando con la base de datos…</p>
        </section>
      </main>
    );
  }

  const firstTime = status.source === 'none';

  return (
    <main className="license-screen">
      <section className="license-card connection-card">
        <div className="license-brand">CASHFLOW POS</div>
        <h1>{firstTime ? 'Conecta la base de datos' : 'No se pudo conectar con la base de datos'}</h1>
        {firstTime ? (
          <p className="license-description">
            CashFlow POS guarda todo en PostgreSQL. Si ya lo instalaste en este equipo, crea aquí la
            base de la tienda; si la base está en otro equipo, conéctate a ella.
          </p>
        ) : (
          status.problem && <p className="connection-problem" role="alert">{status.problem}</p>
        )}

        <ConnectionWizard initial={status.current} embeddedAvailable={status.embedded_available} onActivated={activated} />

        <div className="connection-footer">
          <span className="connection-note">¿Necesitas ayuda? Envía el diagnóstico a soporte.</span>
          <DiagnosticsButton onDone={(text, ok) => setNotice({ text, ok })} />
        </div>
        {notice && (
          <p className={notice.ok ? 'license-notice' : 'license-error'} role={notice.ok ? 'status' : 'alert'}>
            {notice.text}
          </p>
        )}
      </section>
    </main>
  );
};
