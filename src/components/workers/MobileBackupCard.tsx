import React, { useEffect, useState } from 'react';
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
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [incomplete, setIncomplete] = useState(false);

  useEffect(() => {
    isMobileRestoreIncomplete().then(setIncomplete).catch(() => setIncomplete(false));
  }, []);

  const stale = pendingSales > 0
    && (!lastBackup || Date.now() - new Date(lastBackup).getTime() > 4 * 60 * 60 * 1000);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      if (await exportMobileBackup()) {
        setLastBackup(lastMobileBackupAt());
        setMessage({ text: 'Respaldo guardado. Súbelo a Drive o envíatelo por correo.', ok: true });
      }
    } catch (cause) {
      setMessage({ text: `No se pudo guardar el respaldo: ${errorText(cause)}`, ok: false });
    } finally {
      setBusy(false);
    }
  };

  const restore = async (file: File | undefined) => {
    if (!file) return;
    if (file.size === 0) {
      setMessage({ text: 'El archivo llegó vacío (0 bytes). Elige otro respaldo.', ok: false });
      return;
    }
    if (!window.confirm('¿Restaurar este respaldo? Solo funciona en un celular nuevo o reinstalado.')) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await restoreMobileBackup(JSON.parse(await file.text()));
      setMessage({
        text: `Listo: se recuperaron ${result.sales} venta(s) del respaldo del ${formatDate(result.generatedAt)}.`,
        ok: true,
      });
      setIncomplete(false);
      window.setTimeout(() => window.location.reload(), 1500);
    } catch (cause) {
      setMessage({
        text: cause instanceof SyntaxError ? 'El archivo no es un respaldo válido.' : errorText(cause),
        ok: false,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="worker-portal-card worker-portal-transfer">
      <div className="worker-portal-section-heading">
        <h2>Respaldo del celular</h2>
        <span>{pendingSales > 0 ? `${pendingSales} venta(s) sin enviar` : 'Todo enviado'}</span>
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
      <button type="button" className="worker-portal-primary" onClick={() => void save()} disabled={busy}>
        {busy ? 'Un momento…' : 'Guardar respaldo'}
      </button>
      <label className="worker-portal-file">
        <span>Restaurar en un celular nuevo</span>
        <input
          type="file"
          accept=".json,application/json"
          disabled={busy}
          onChange={event => {
            void restore(event.currentTarget.files?.[0]);
            event.currentTarget.value = '';
          }}
        />
      </label>
      {message && (
        <p
          className={`worker-portal-message${message.ok ? '' : ' worker-portal-message--error'}`}
          role={message.ok ? 'status' : 'alert'}
        >
          {message.text}
        </p>
      )}
    </section>
  );
};
