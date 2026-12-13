import React, { useCallback, useEffect, useState } from 'react';
import { PinInput } from '../auth/PinInput';
import { useAuth } from '../../context/AuthContext';
import { createUser, listUsers, updateUser } from '../../services/auth.service';
import { ROLE_LABELS, type Role, type UserSummary } from '../../types/auth';
import '../auth/Auth.css';

interface UsersSettingsProps {
  onToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;
}

const ROLES: Role[] = ['cashier', 'supervisor', 'admin'];

const ROLE_HELP: Record<Role, string> = {
  cashier: 'Vende, abre y cierra caja, atiende clientes y cobra deudas.',
  supervisor: 'Además anula ventas, mueve inventario, ve reportes y auditoría.',
  admin: 'Además configura el sistema, usuarios y backups.',
};

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

/** Alta, roles, desactivación y restablecimiento de PIN (solo administradores). */
export const UsersSettings: React.FC<UsersSettingsProps> = ({ onToast }) => {
  const { user: me, refresh: refreshSession } = useAuth();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | 'new' | null>(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('cashier');
  const [pin, setPin] = useState('');
  const [resetFor, setResetFor] = useState<number | null>(null);
  const [resetPin, setResetPin] = useState('');

  const load = useCallback(async () => {
    try {
      setUsers(await listUsers());
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const afterChange = async (message: string) => {
    onToast(message, 'success');
    await Promise.all([load(), refreshSession()]);
  };

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusyId('new');
    try {
      const created = await createUser({ name, role, pin });
      setName('');
      setPin('');
      setRole('cashier');
      await afterChange(`Usuario ${created.name} creado`);
    } catch (cause) {
      onToast(errorText(cause), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const change = async (target: UserSummary, dto: Parameters<typeof updateUser>[1], message: string) => {
    setBusyId(target.id);
    try {
      await updateUser(target.id, dto);
      await afterChange(message);
      return true;
    } catch (cause) {
      onToast(errorText(cause), 'error');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const saveReset = async (target: UserSummary) => {
    if (await change(target, { pin: resetPin }, `PIN de ${target.name} restablecido`)) {
      setResetFor(null);
      setResetPin('');
    }
  };

  return (
    <section className="settings-section">
      <h2 className="settings-section-title">Usuarios</h2>
      <p className="settings-hint">
        Cada persona entra con su nombre y su PIN. Lo que hace queda en la auditoría a su nombre.
        Los usuarios no se borran: se desactivan.
      </p>
      <ul className="auth-role-help">
        {ROLES.map(item => (
          <li key={item}><strong>{ROLE_LABELS[item]}:</strong> {ROLE_HELP[item]}</li>
        ))}
      </ul>

      {error && <p className="auth-error" role="alert">{error}</p>}
      {!users && !error && <p role="status">Cargando usuarios…</p>}

      {users && (
        <table className="auth-users-table">
          <thead>
            <tr><th>Nombre</th><th>Rol</th><th>Estado</th><th aria-label="Acciones" /></tr>
          </thead>
          <tbody>
            {users.map(user => (
              <tr key={user.id} className={user.is_active ? '' : 'auth-users-row--inactive'}>
                <td>{user.name}{me?.id === user.id && ' (tú)'}</td>
                <td>
                  <select
                    className="form-input"
                    aria-label={`Rol de ${user.name}`}
                    value={user.role}
                    disabled={busyId !== null}
                    onChange={event => void change(
                      user,
                      { role: event.target.value as Role },
                      `${user.name} ahora es ${ROLE_LABELS[event.target.value as Role].toLowerCase()}`,
                    )}
                  >
                    {ROLES.map(item => <option key={item} value={item}>{ROLE_LABELS[item]}</option>)}
                  </select>
                </td>
                <td>{user.is_active ? 'Activo' : 'Desactivado'}</td>
                <td className="auth-users-actions">
                  {resetFor === user.id ? (
                    <span className="auth-inline">
                      <PinInput
                        id={`reset-pin-${user.id}`}
                        label="PIN nuevo"
                        value={resetPin}
                        onChange={setResetPin}
                        autoFocus
                      />
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busyId !== null || resetPin.length < 4}
                        onClick={() => void saveReset(user)}
                      >
                        Guardar
                      </button>
                      <button type="button" className="btn btn-ghost" onClick={() => setResetFor(null)}>
                        Cancelar
                      </button>
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        disabled={busyId !== null}
                        onClick={() => { setResetFor(user.id); setResetPin(''); }}
                      >
                        Restablecer PIN
                      </button>
                      {me?.id !== user.id && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={busyId !== null}
                          onClick={() => void change(
                            user,
                            { is_active: !user.is_active },
                            `${user.name} ${user.is_active ? 'desactivado' : 'activado'}`,
                          )}
                        >
                          {user.is_active ? 'Desactivar' : 'Activar'}
                        </button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <form className="auth-new-user" onSubmit={event => void create(event)}>
        <h3>Nuevo usuario</h3>
        <div className="form-field">
          <label className="form-label" htmlFor="new-user-name">Nombre</label>
          <input
            id="new-user-name"
            className="form-input"
            value={name}
            maxLength={60}
            onChange={event => setName(event.target.value)}
          />
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="new-user-role">Rol</label>
          <select
            id="new-user-role"
            className="form-input"
            value={role}
            onChange={event => setRole(event.target.value as Role)}
          >
            {ROLES.map(item => <option key={item} value={item}>{ROLE_LABELS[item]}</option>)}
          </select>
        </div>
        <PinInput id="new-user-pin" label="PIN inicial (4 a 8 dígitos)" value={pin} onChange={setPin} />
        <button
          className="btn btn-primary"
          type="submit"
          disabled={busyId !== null || !name.trim() || pin.length < 4}
        >
          {busyId === 'new' ? 'Creando…' : 'Crear usuario'}
        </button>
      </form>
    </section>
  );
};
