import React, { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { exportDiagnostics } from '../../services/connection.service';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

const today = () => new Date().toISOString().slice(0, 10);

interface DiagnosticsButtonProps {
  className?: string;
  onDone?: (message: string, ok: boolean) => void;
}

/** Guarda un .zip con el resumen técnico y los logs para enviarlo a soporte. */
export const DiagnosticsButton: React.FC<DiagnosticsButtonProps> = ({ className = 'btn btn-ghost', onDone }) => {
  const [busy, setBusy] = useState(false);

  const run = async () => {
    const destination = await save({
      title: 'Guardar diagnóstico',
      defaultPath: `cashflow-diagnostico-${today()}.zip`,
      filters: [{ name: 'Archivo ZIP', extensions: ['zip'] }],
    });
    if (!destination) return;
    setBusy(true);
    try {
      const path = await exportDiagnostics(destination);
      onDone?.(`Diagnóstico guardado en ${path}. Envíalo a soporte.`, true);
    } catch (cause) {
      onDone?.(`No se pudo exportar el diagnóstico: ${errorText(cause)}`, false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" className={className} onClick={() => void run()} disabled={busy}>
      {busy ? 'Generando…' : 'Exportar diagnóstico'}
    </button>
  );
};
