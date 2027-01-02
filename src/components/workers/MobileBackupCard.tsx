import { askConfirm } from '../../utils/askConfirm';
import React, { useEffect, useRef, useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { loadQueue, patchSyncState } from '../../utils/driveSync';
import {
  exportMobileBackup,
  isMobileRestoreIncomplete,
  lastMobileBackupAt,
  restoreMobileBackup,
} from '../../services/mobileApp.service';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

const formatDate = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Las ventas que no se han enviado solo viven en el celular. Este respaldo
 * (a Drive, correo o WhatsApp) es lo que las salva si el celular se pierde.
 */
export const MobileBackupCard: React.FC<{ pendingSales: number }> = ({ pendingSales }) => {
  const [lastBackup, setLastBackup] = useState(lastMobileBackupAt);
  const [busy, setBusy] = useState(false);
  const [incomplete, setIncomplete] = useState(false);

  useEffect(() => {
    isMobileRestoreIncomplete().then(setIncomplete).catch(() => setIncomplete(false));
  }, []);

  // Lo sellado pero aún en la cola tampoco ha salido del teléfono.
  const queued = loadQueue().length;
  const stale = (pendingSales > 0 || queued > 0)
    && (!lastBackup || Date.now() - new Date(lastBackup).getTime() > 4 * 60 * 60 * 1000);

  const save = async () => {
    try {
      if (await exportMobileBackup()) {
        setLastBackup(lastMobileBackupAt());
        return 'Respaldo guardado. Súbelo a Drive o envíatelo por correo.';
      }
      return 'No se guardó ningún respaldo (se canceló antes de terminar).';
    } catch (cause) {
      throw new Error(`No se pudo guardar el respaldo: ${errorText(cause)}`);
    }
  };

  // El archivo elegido se guarda aparte para que «Reintentar» use el mismo.
  const pickedFile = useRef<File | undefined>(undefined);
  const restoreAction = useAction(async () => {
    const file = pickedFile.current;
    if (!file) return null;
    if (!(await askConfirm('¿Restaurar este respaldo? Solo funciona en un celular nuevo o reinstalado.', 'Restaurar'))) return 'Restauración cancelada. No se cambió nada.';
    const result = await restoreMobileBackup(file);
    // El inventario vigente del PC debe volver a aplicarse encima del respaldo, aunque ya se hubiera recibido.
    patchSyncState({ lastInventoryKey: null, lastInventoryName: null, lastSnapshotSeq: null, lastSnapshotSeqDrive: null, lastSnapshotSeqRelay: null });
    setIncomplete(false);
    window.setTimeout(() => window.location.reload(), 1500);
    return `Listo: se recuperaron ${result.sales} venta(s) del respaldo del ${formatDate(result.generatedAt)}.`;
  }, { onPendingChange: setBusy, minMs: 800 });

  return (
    <section className="worker-portal-card worker-portal-transfer">
      <div className="worker-portal-section-heading">
        <h2>Respaldo del celular</h2>
        <span>{pendingSales > 0 ? `${pendingSales} venta(s) sin enviar` : queued > 0 ? `${queued} envío(s) en espera` : 'Todo enviado'}</span>
      </div>
      {incomplete && (
        <p className="worker-portal-message worker-portal-message--error" role="alert">
          La última restauración no terminó. Vuelve a elegir el archivo de respaldo para completarla.
        </p>
      )}
      <p>
        Las ventas que aún no envías solo están en este celular. Si se pierde o se daña, el respaldo
        es lo único que las recupera.
      </p>
      <strong className={stale ? 'worker-portal-message worker-portal-message--error' : undefined}>
        {lastBackup ? `Último respaldo: ${formatDate(lastBackup)}` : 'Todavía no has guardado un respaldo.'}
        {stale && ' Guarda uno ahora.'}
      </strong>
      <ActionButton
        className="worker-portal-primary"
        label="Guardar respaldo"
        pendingLabel="Guardando respaldo…"
        disabled={busy}
        feedbackOptions={{ onPendingChange: setBusy, minMs: 800 }}
        onAction={save}
      />
      <label className="worker-portal-file">
        <span>{restoreAction.state === 'pending' ? 'Restaurando…' : 'Restaurar en un celular nuevo'}</span>
        <input
          type="file"
          accept=".gz,.json,application/gzip,application/x-gzip,application/json"
          disabled={busy}
          onChange={event => {
            pickedFile.current = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (pickedFile.current) void restoreAction.run();
          }}
        />
      </label>
      <div aria-live="polite" aria-atomic="true">
        {restoreAction.state === 'success' && restoreAction.message && (
          <p className="worker-portal-message" role="status">✓ {restoreAction.message}</p>
        )}
        {restoreAction.state === 'error' && restoreAction.message && (
          <p className="worker-portal-message worker-portal-message--error" role="alert">
            {restoreAction.message}{' '}
            <button type="button" className="action-feedback__retry" onClick={() => void restoreAction.run()}>Reintentar</button>
          </p>
        )}
      </div>
    </section>
  );
};
