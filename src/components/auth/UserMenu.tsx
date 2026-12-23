import React, { useState } from 'react';
import { Modal } from '../ui/Modal';
import { PinInput } from './PinInput';
import { useAuth } from '../../context/AuthContext';
import { changeOwnPin } from '../../services/auth.service';
import { hasRole, ROLE_LABELS } from '../../types/auth';
import { ActionButton } from '../ui/ActionButton';
import { DiagnosticsButton } from '../connection/DiagnosticsButton';
import './Auth.css';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

/** Quién tiene la sesión, cambio de PIN y salida. Va en el menú lateral. */
export const UserMenu: React.FC = () => {
  const { user, logout } = useAuth();
  const [changing, setChanging] = useState(false);
  const [diagnostics, setDiagnostics] = useState<{ text: string; ok: boolean } | null>(null);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  if (!user) return null;

  return (
    <div className="auth-user-menu">
      <div className="auth-user-menu-who">
        <span className="auth-user-menu-name">{user.name}</span>
        <span className="auth-user-menu-role">{ROLE_LABELS[user.role]}</span>
      </div>
      <div className="auth-user-menu-actions">
        <button type="button" className="auth-link" onClick={() => setChanging(true)}>
          Cambiar PIN
        </button>
        {hasRole(user.role, 'supervisor') && (
          <DiagnosticsButton className="auth-link" onDone={(text, ok) => setDiagnostics({ text, ok })} />
        )}
        <ActionButton
          className="auth-link"
          label="Cerrar sesión"
          pendingLabel="Cerrando sesión…"
          inlineMessage={false}
          onAction={async () => {
            try {
              await logout();
              setLogoutError(null);
              return 'Sesión cerrada';
            } catch (cause) {
              const message = `No se pudo cerrar la sesión: ${errorText(cause)}`;
              setLogoutError(message);
              return { message, failed: true };
            }
          }}
        />
      </div>
      {logoutError && <p className="auth-error" role="alert">{logoutError}</p>}
      {diagnostics && (
        <p className={diagnostics.ok ? 'auth-user-menu-role' : 'auth-error'} role={diagnostics.ok ? 'status' : 'alert'}>
          {diagnostics.text}
        </p>
      )}
      {changing && <ChangePinModal onClose={() => setChanging(false)} />}
    </div>
  );
};

const ChangePinModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (next !== confirm) {
      setError('Los dos PIN nuevos no coinciden.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await changeOwnPin(current, next);
      setDone(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Cambiar mi PIN" onClose={onClose} width={420}>
      {done ? (
        <div className="auth-authorize">
          <p>Listo: tu PIN quedó cambiado.</p>
          <div className="auth-actions">
            <button type="button" className="btn btn-primary" onClick={onClose}>Cerrar</button>
          </div>
        </div>
      ) : (
        <form className="auth-authorize" onSubmit={event => void submit(event)}>
          <PinInput id="pin-current" label="PIN actual" value={current} onChange={setCurrent} autoFocus />
          <PinInput id="pin-new" label="PIN nuevo (4 a 8 dígitos)" value={next} onChange={setNext} />
          <PinInput id="pin-confirm" label="Repite el PIN nuevo" value={confirm} onChange={setConfirm} />
          {error && <p className="auth-error" role="alert">{error}</p>}
          <div className="auth-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={busy || current.length < 4 || next.length < 4}
            >
              {busy ? 'Guardando…' : 'Cambiar PIN'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};
