import React, { useState } from 'react';
import { Modal } from '../ui/Modal';
import { PinInput } from './PinInput';
import { authorize } from '../../services/auth.service';
import type { AuthorizationRequest } from '../../services/tauri';
import { hasRole, ROLE_LABELS, type UserSummary } from '../../types/auth';
import './Auth.css';

interface AuthorizeModalProps {
  request: AuthorizationRequest;
  users: UserSummary[];
  onDone: (granted: boolean) => void;
}

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

/** Un supervisor (o administrador) escribe su PIN para permitir UNA acción. */
export const AuthorizeModal: React.FC<AuthorizeModalProps> = ({ request, users, onDone }) => {
  const candidates = users.filter(user => user.is_active && hasRole(user.role, request.role));
  const [userId, setUserId] = useState<number | null>(candidates.length === 1 ? candidates[0].id : null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (userId == null) return;
    setBusy(true);
    setError('');
    try {
      await authorize(request.command, userId, pin);
      onDone(true);
    } catch (cause) {
      setError(errorText(cause));
      setPin('');
      setBusy(false);
    }
  };

  return (
    <Modal title="Autorización necesaria" onClose={() => onDone(false)} width={440}>
      <form className="auth-authorize" onSubmit={event => void submit(event)}>
        <p>{request.message}</p>
        {candidates.length === 0 ? (
          <p className="auth-error" role="alert">
            No hay ningún {ROLE_LABELS[request.role].toLowerCase()} activo que pueda autorizarla.
          </p>
        ) : (
          <>
            <div className="form-field">
              <label className="form-label" htmlFor="authorize-user">Quién autoriza</label>
              <select
                id="authorize-user"
                className="form-input"
                value={userId ?? ''}
                onChange={event => setUserId(event.target.value ? Number(event.target.value) : null)}
              >
                <option value="">Elige…</option>
                {candidates.map(user => (
                  <option key={user.id} value={user.id}>
                    {user.name} ({ROLE_LABELS[user.role]})
                  </option>
                ))}
              </select>
            </div>
            <PinInput id="authorize-pin" label="PIN" value={pin} onChange={setPin} autoFocus disabled={busy} />
          </>
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="auth-actions">
          <button type="button" className="btn btn-ghost" onClick={() => onDone(false)}>
            Cancelar
          </button>
          <button className="btn btn-primary" type="submit" disabled={busy || userId == null || pin.length < 4}>
            {busy ? 'Verificando…' : 'Autorizar'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
