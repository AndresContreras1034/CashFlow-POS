import React, { useCallback, useEffect, useState } from 'react';
import type { AppUser } from '../../types/auth';
import type { ToastData } from '../ui/Toast';
import { Modal } from '../ui/Modal';
import {
  changePassword, createUser, listUsers, resetUserPassword, setUserActive,
} from '../../services/auth.service';
import { errorText, passwordProblem, usernameProblem } from '../../utils/auth';
import { useAuth } from './AuthGate';
import './AuthGate.css';
import { ActionSpinner } from '../ui/ActionButton';

interface UsersSettingsProps {
  onToast: (message: string, type: ToastData['type']) => void;
}

const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

/**
 * Ajustes → Usuarios. Vive dentro del <form> de Ajustes, así que no usa
 * <form> propio: todos los botones son type="button".
 */
export const UsersSettings: React.FC<UsersSettingsProps> = ({ onToast }) => {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<AppUser[]>([]);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);

  // Mi contraseña
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [nextConfirm, setNextConfirm] = useState('');

  // Nuevo usuario
  const [newUsername, setNewUsername] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');

  // Modales
  const [resetFor, setResetFor] = useState<AppUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [deactivateFor, setDeactivateFor] = useState<AppUser | null>(null);

  const reload = useCallback(async () => {
    try {
      setUsers(await listUsers());
      setLoadError('');
    } catch (cause) {
      setLoadError(`No se pudieron cargar los usuarios: ${errorText(cause)}`);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      onToast(errorText(cause), 'error');
    } finally {
      setBusy(false);
    }
  };

  const submitChangePassword = () => {
    const problem = current ? passwordProblem(next, nextConfirm) : 'Escribe tu contraseña actual.';
    if (problem) {
      onToast(problem, 'error');
      return;
    }
    void run(async () => {
      await changePassword({ current_password: current, new_password: next });
      setCurrent('');
      setNext('');
      setNextConfirm('');
      onToast('Contraseña actualizada', 'success');
    });
  };

  const submitCreate = () => {
    const problem =
      usernameProblem(newUsername)
      ?? (newName.trim() ? null : 'Escribe el nombre de la persona.')
      ?? passwordProblem(newPassword);
    if (problem) {
      onToast(problem, 'error');
      return;
    }
    void run(async () => {
      const created = await createUser({
        username: newUsername,
        display_name: newName,
        password: newPassword,
      });
      setNewUsername('');
      setNewName('');
      setNewPassword('');
      onToast(`Usuario «${created.username}» creado`, 'success');
      await reload();
    });
  };

  const submitReset = () => {
    if (!resetFor) return;
    const problem = passwordProblem(resetPassword);
    if (problem) {
      onToast(problem, 'error');
      return;
    }
    const target = resetFor;
    void run(async () => {
      await resetUserPassword({ id: target.id, new_password: resetPassword });
      setResetFor(null);
      setResetPassword('');
      onToast(`Contraseña de «${target.username}» restablecida`, 'success');
    });
  };

  const toggleActive = (target: AppUser, isActive: boolean) => {
    void run(async () => {
      await setUserActive({ id: target.id, is_active: isActive });
      setDeactivateFor(null);
      onToast(
        isActive ? `«${target.username}» reactivado` : `«${target.username}» desactivado`,
        'success',
      );
      await reload();
    });
  };

  const submitOnEnter = (action: () => void) => (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      action();
    }
  };

  return (
    <>
      <section className="settings-section">
        <h2 className="settings-section-title">Mi cuenta</h2>
        <p className="settings-hint">
          Sesión iniciada como <strong>{me.display_name}</strong> ({me.username}). Todas las
          acciones quedan registradas en la auditoría a nombre de este usuario.
        </p>
        <div className="users-grid">
          <div className="form-field">
            <label className="form-label" htmlFor="me-current">Contraseña actual</label>
            <input
              id="me-current"
              className="form-input"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={event => setCurrent(event.target.value)}
              onKeyDown={submitOnEnter(submitChangePassword)}
            />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor="me-next">Contraseña nueva</label>
            <input
              id="me-next"
              className="form-input"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={event => setNext(event.target.value)}
              onKeyDown={submitOnEnter(submitChangePassword)}
            />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor="me-confirm">Repite la nueva</label>
            <input
              id="me-confirm"
              className="form-input"
              type="password"
              autoComplete="new-password"
              value={nextConfirm}
              onChange={event => setNextConfirm(event.target.value)}
              onKeyDown={submitOnEnter(submitChangePassword)}
            />
          </div>
          <div className="form-field">
            <button
              type="button"
              className="btn btn-primary"
              onClick={submitChangePassword}
              disabled={busy}
            >
              Cambiar mi contraseña
            </button>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2 className="settings-section-title">Usuarios</h2>
        <p className="settings-hint">
          Todos los usuarios tienen el mismo acceso. Un usuario desactivado no puede iniciar
          sesión, pero su historial se conserva.
        </p>
        {loadError && <p className="license-error" role="alert">{loadError}</p>}
        <table className="users-table">
          <thead>
            <tr>
              <th scope="col">Usuario</th>
              <th scope="col">Nombre</th>
              <th scope="col">Último ingreso</th>
              <th scope="col">Estado</th>
              <th scope="col">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {users.map(user => (
              <tr key={user.id} className={user.is_active ? undefined : 'users-inactive'}>
                <td>{user.username}{user.id === me.id && ' (tú)'}</td>
                <td>{user.display_name}</td>
                <td>{formatDate(user.last_login_at)}</td>
                <td>{user.is_active ? 'Activo' : 'Desactivado'}</td>
                <td>
                  {user.id !== me.id && (
                    <div className="users-actions">
                      <button
                        type="button"
                        className="btn btn-ghost"
                        disabled={busy}
                        onClick={() => {
                          setResetPassword('');
                          setResetFor(user);
                        }}
                      >
                        Restablecer contraseña
                      </button>
                      {user.is_active ? (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={busy}
                          onClick={() => setDeactivateFor(user)}
                        >
                          Desactivar
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={busy}
                          onClick={() => toggleActive(user, true)}
                        >
                          Reactivar
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <h3 className="settings-section-title">Nuevo usuario</h3>
        <div className="users-grid">
          <div className="form-field">
            <label className="form-label" htmlFor="new-user-username">Usuario</label>
            <input
              id="new-user-username"
              className="form-input"
              autoComplete="off"
              maxLength={50}
              value={newUsername}
              onChange={event => setNewUsername(event.target.value)}
              onKeyDown={submitOnEnter(submitCreate)}
            />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor="new-user-name">Nombre</label>
            <input
              id="new-user-name"
              className="form-input"
              maxLength={100}
              value={newName}
              onChange={event => setNewName(event.target.value)}
              onKeyDown={submitOnEnter(submitCreate)}
            />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor="new-user-password">Contraseña inicial</label>
            <input
              id="new-user-password"
              className="form-input"
              type="password"
              autoComplete="new-password"
              maxLength={128}
              value={newPassword}
              onChange={event => setNewPassword(event.target.value)}
              onKeyDown={submitOnEnter(submitCreate)}
            />
          </div>
          <div className="form-field">
            <button type="button" className="btn btn-primary" onClick={submitCreate} disabled={busy}>
              {busy ? <><ActionSpinner /> Creando…</> : 'Crear usuario'}
            </button>
          </div>
        </div>
      </section>

      {resetFor && (
        <Modal title={`Restablecer contraseña de «${resetFor.username}»`} onClose={() => setResetFor(null)} width={440}>
          <div className="auth-form">
            <p className="settings-hint">
              Entrega la contraseña nueva a {resetFor.display_name} en persona. Quedará registrado
              que tú la restableciste.
            </p>
            <div className="form-field">
              <label className="form-label" htmlFor="reset-password">Contraseña nueva</label>
              <input
                id="reset-password"
                className="form-input"
                type="password"
                autoComplete="new-password"
                autoFocus
                maxLength={128}
                value={resetPassword}
                onChange={event => setResetPassword(event.target.value)}
                onKeyDown={submitOnEnter(submitReset)}
              />
            </div>
            <div className="users-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setResetFor(null)}>
                Cancelar
              </button>
              <button type="button" className="btn btn-primary" onClick={submitReset} disabled={busy}>
                {busy ? <><ActionSpinner /> Restableciendo…</> : 'Restablecer'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {deactivateFor && (
        <Modal title={`¿Desactivar a «${deactivateFor.username}»?`} onClose={() => setDeactivateFor(null)} width={440}>
          <div className="auth-form">
            <p className="settings-hint">
              {deactivateFor.display_name} ya no podrá iniciar sesión. Su historial en la auditoría
              se conserva y puedes reactivarlo cuando quieras.
            </p>
            <div className="users-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setDeactivateFor(null)}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => toggleActive(deactivateFor, false)}
                disabled={busy}
              >
                Desactivar
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
};
