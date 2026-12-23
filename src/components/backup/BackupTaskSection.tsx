import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ActionSpinner } from '../ui/ActionButton';

interface BackupTaskStatus {
  supported: boolean;
  registered: boolean;
  points_to_this_app: boolean;
  executable: string | null;
}

interface Props {
  onToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;
}

const text = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));

/**
 * Backup con la app cerrada: una tarea programada de Windows abre CashFlow
 * sin ventana cada hora y hace el backup solo si toca (misma regla que la app).
 */
export const BackupTaskSection: React.FC<Props> = ({ onToast }) => {
  const [status, setStatus] = useState<BackupTaskStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await invoke<BackupTaskStatus>('get_backup_task_status'));
    } catch (error) {
      onToast(`No se pudo revisar la tarea programada: ${text(error)}`, 'error');
    }
  }, [onToast]);

  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (command: 'register_backup_task' | 'remove_backup_task', ok: string) => {
    setBusy(true);
    try {
      setStatus(await invoke<BackupTaskStatus>(command));
      onToast(ok, 'success');
    } catch (error) {
      onToast(text(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (status && !status.supported) return null;

  const active = status?.registered && status.points_to_this_app;

  return (
    <section className="settings-section">
      <h2 className="settings-section-title">Backup con la app cerrada</h2>
      <p className="settings-hint">
        Windows abre CashFlow sin ventana cada hora y hace el backup solo si toca, con la misma
        programación de abajo. Así no se pierde el backup si la app quedó cerrada. Funciona mientras
        tu usuario de Windows tenga la sesión iniciada.
      </p>
      {status === null ? (
        <p className="settings-hint">Revisando…</p>
      ) : active ? (
        <p className="settings-hint">✅ Activo.</p>
      ) : status.registered ? (
        <div className="settings-notice">
          La tarea existe pero apunta a otro programa ({status.executable ?? 'desconocido'}). Actívala de
          nuevo para que use esta instalación.
        </div>
      ) : (
        <p className="settings-hint">Desactivado: el backup solo se hace con la app abierta.</p>
      )}
      <div>
        {active ? (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => void run('remove_backup_task', 'Backup con la app cerrada desactivado')}
          >
            {busy ? <><ActionSpinner /> Desactivando…</> : 'Desactivar'}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || status === null}
            onClick={() => void run('register_backup_task', 'Backup con la app cerrada activado')}
          >
            {busy ? <><ActionSpinner /> Activando…</> : 'Activar'}
          </button>
        )}
      </div>
    </section>
  );
};
