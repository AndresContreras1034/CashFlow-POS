import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { runIfConfirmed } from '../../utils/confirm';
import { ActionSpinner } from '../ui/ActionButton';

interface MirrorStatus {
  mirror_dir: string | null;
  mirror_last_ok_at: string | null;
  mirror_last_error: string | null;
}

interface Props {
  onToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;
}

const text = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));
const formatDate = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' });

/**
 * Segunda copia de cada backup fuera del equipo: una carpeta de OneDrive o
 * Google Drive (que la sube a la nube), una USB o una carpeta de red.
 */
export const BackupMirrorSection: React.FC<Props> = ({ onToast }) => {
  const [status, setStatus] = useState<MirrorStatus | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const current = await invoke<MirrorStatus>('get_backup_mirror_status');
      setStatus(current);
      setDraft(current.mirror_dir ?? '');
    } catch (error) {
      onToast(`No se pudo leer la copia de backups: ${text(error)}`, 'error');
    }
  }, [onToast]);

  useEffect(() => { void refresh(); }, [refresh]);

  const save = async (dir: string | null) => {
    setBusy(true);
    try {
      const next = await invoke<MirrorStatus>('set_backup_mirror_dir', { dir });
      setStatus(next);
      setDraft(next.mirror_dir ?? '');
      onToast(next.mirror_dir ? 'Copia activada: se hará con el próximo backup' : 'Copia desactivada', 'success');
    } catch (error) {
      onToast(text(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const pick = async () => {
    try {
      const selected = await openDialog({ directory: true, multiple: false, defaultPath: draft.trim() || undefined });
      if (typeof selected === 'string') setDraft(selected);
    } catch (error) {
      onToast(`No se pudo abrir el selector: ${text(error)}`, 'error');
    }
  };

  const saved = status?.mirror_dir ?? '';
  const changed = draft.trim() !== saved;

  return (
    <section className="settings-section">
      <h2 className="settings-section-title">Copia fuera del equipo</h2>
      <p className="settings-hint">
        Después de cada backup, CashFlow deja una copia verificada en esta carpeta y conserva las 10
        más recientes. Elige una carpeta de OneDrive o Google Drive (se sube sola a la nube), una USB o
        una carpeta de red: si el equipo se daña o lo roban, los datos siguen a salvo.
      </p>
      <div className="form-field">
        <label className="form-label" htmlFor="backup-mirror-dir">Carpeta de copia</label>
        <div style={{ display: 'flex', gap: '8px' }}>
          <input
            id="backup-mirror-dir"
            className="form-input"
            style={{ flex: 1 }}
            type="text"
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder="Sin copia (ej: C:\Users\tienda\OneDrive\CashFlow)"
            disabled={busy || status === null}
          />
          <button type="button" className="btn btn-ghost" onClick={() => void pick()} disabled={busy}>
            Examinar…
          </button>
        </div>
      </div>
      {status?.mirror_dir && (
        status.mirror_last_error ? (
          <div className="settings-notice">La última copia falló: {status.mirror_last_error}</div>
        ) : status.mirror_last_ok_at ? (
          <p className="settings-hint">✅ Última copia: {formatDate(status.mirror_last_ok_at)}</p>
        ) : (
          <p className="settings-hint">Activa. Aún no se ha copiado ningún backup.</p>
        )
      )}
      <div style={{ display: 'flex', gap: '8px' }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !changed || draft.trim() === ''}
          onClick={() => void save(draft.trim())}
        >
          {busy ? <><ActionSpinner /> Guardando…</> : 'Guardar carpeta'}
        </button>
        {saved && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              void runIfConfirmed(
                '¿Dejar de copiar los backups a esta carpeta? Las copias que ya están allí no se borran.',
                () => save(null),
              );
            }}
          >
            {busy ? <><ActionSpinner /> Desactivando…</> : 'Desactivar'}
          </button>
        )}
      </div>
    </section>
  );
};
