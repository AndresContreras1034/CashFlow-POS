import { ActionSpinner } from '../ui/ActionButton';
import { playSound } from '../../utils/sound';
import React, { useEffect, useState } from 'react';
import {
  checkForUpdate,
  getAppVersion,
  installUpdate,
  type AvailableUpdate,
  type InstallStep,
} from '../../services/updates.service';
import './Updates.css';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

const STEP_TEXT: Record<InstallStep, string> = {
  backup: 'Haciendo un backup antes de actualizar…',
  download: 'Descargando la actualización…',
  install: 'Instalando; CashFlow POS se reiniciará solo…',
};

interface UpdatePanelProps {
  /** Si viene, no consulta de nuevo (lo encontró el aviso automático). */
  initial?: AvailableUpdate | null;
  compact?: boolean;
}

/** Buscar e instalar actualizaciones firmadas (solo administradores). */
export const UpdatePanel: React.FC<UpdatePanelProps> = ({ initial = null, compact = false }) => {
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<AvailableUpdate | null>(initial);
  const [checked, setChecked] = useState(initial !== null);
  const [checking, setChecking] = useState(false);
  const [backupFirst, setBackupFirst] = useState(true);
  const [step, setStep] = useState<{ step: InstallStep; percent?: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    getAppVersion().then(setVersion).catch(() => setVersion(null));
  }, []);

  const search = async () => {
    setChecking(true);
    setError('');
    try {
      setUpdate(await checkForUpdate());
      setChecked(true);
      playSound('success');
    } catch (cause) {
      playSound('error');
      setError(`No se pudo buscar actualizaciones: ${errorText(cause)}`);
    } finally {
      setChecking(false);
    }
  };

  const install = async () => {
    if (!update) return;
    setError('');
    let reached: InstallStep | null = null;
    try {
      await installUpdate(update, {
        backupFirst,
        onStep: (next, percent) => {
          reached = next;
          setStep({ step: next, percent });
        },
      });
    } catch (cause) {
      playSound('error');
      setStep(null);
      setError(
        reached === null || reached === 'backup'
          ? `No se actualizó: ${errorText(cause)}`
          : `La actualización falló: ${errorText(cause)}. La versión actual sigue instalada. Cierra CashFlow y vuelve a abrirlo.`,
      );
    }
  };

  return (
    <div className={`updates-panel ${compact ? 'updates-panel--compact' : ''}`}>
      {!compact && (
        <p className="updates-version">
          Versión instalada: <strong>{version ?? '—'}</strong>
        </p>
      )}

      {update ? (
        <>
          <p>
            Hay una versión nueva: <strong>{update.version}</strong>
            {update.date && <> ({new Date(update.date).toLocaleDateString()})</>}.
          </p>
          {update.notes && <pre className="updates-notes">{update.notes}</pre>}
          <label className="updates-check">
            <input
              type="checkbox"
              checked={backupFirst}
              onChange={event => setBackupFirst(event.target.checked)}
              disabled={step !== null}
            />
            Hacer un backup antes de actualizar (recomendado)
          </label>
          <p className="updates-hint">
            Cierra las ventas abiertas: la aplicación se cerrará unos segundos durante la instalación.
          </p>
          {step ? (
            <p role="status">
              {STEP_TEXT[step.step]}
              {step.percent !== undefined && step.step === 'download' && ` ${step.percent} %`}
            </p>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => void install()}>
              Actualizar a {update.version}
            </button>
          )}
        </>
      ) : (
        <>
          {checked && !error && <p role="status">Tienes la última versión.</p>}
          <button type="button" className="btn btn-ghost action-btn" onClick={() => void search()} disabled={checking} aria-busy={checking}>
            {checking && <ActionSpinner />}
            <span>{checking ? 'Buscando…' : 'Buscar actualizaciones'}</span>
          </button>
        </>
      )}
      {error && <p className="license-error" role="alert">{error}</p>}
    </div>
  );
};
