import React, { useEffect } from 'react';
import { playToastSound } from '../../utils/sound';
import './Toast.css';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface ToastData {
  id: string;
  message: string;
  type: ToastType;
}

const ICONS: Record<ToastType, string> = {
  success: '✓', error: '✕', warning: '⚠', info: 'ℹ',
};

export const Toast: React.FC<{ toast: ToastData; onDismiss: (id: string) => void }> = ({ toast, onDismiss }) => {
  // Un tono corto al aparecer un aviso de éxito/error (respeta Ajustes → Sonidos).
  useEffect(() => { playToastSound(toast.type); }, [toast.id, toast.type]);

  useEffect(() => {
    // Un error se queda hasta que lo cierran: en 3,5 s no daba tiempo de leerlo.
    if (toast.type === 'error') return undefined;
    const t = setTimeout(() => onDismiss(toast.id), 3500);
    return () => clearTimeout(t);
  }, [toast.id, onDismiss]);

  return (
    <div className={`toast toast--${toast.type}`}>
      <span className="toast-icon">{ICONS[toast.type]}</span>
      <span className="toast-msg">{toast.message}</span>
      <button className="toast-dismiss" aria-label="Cerrar aviso" onClick={() => onDismiss(toast.id)}>×</button>
    </div>
  );
};

export const ToastContainer: React.FC<{ toasts: ToastData[]; onDismiss: (id: string) => void }> = ({ toasts, onDismiss }) => (
  <div className="toast-container">
    {/* Los errores ya no se cierran solos: sin repetidos y como mucho cuatro, para no tapar botones. */}
    {toasts.filter((t, i) => toasts.findIndex((o, j) => j > i && o.message === t.message) < 0).slice(-4).map(t => <Toast key={t.id} toast={t} onDismiss={onDismiss} />)}
  </div>
);