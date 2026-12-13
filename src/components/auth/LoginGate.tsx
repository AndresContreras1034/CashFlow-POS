import React, { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useAuth } from '../../context/AuthContext';
import { login, setupFirstAdmin } from '../../services/auth.service';
import { RestoreModal } from '../backup/RestoreModal';
import { PinInput } from './PinInput';
import { isMobileApp } from '../../utils/mobileMode';
import { ROLE_LABELS } from '../../types/auth';
import '../licensing/LicenseGate.css';
import './Auth.css';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

/** Pide entrar con PIN antes de mostrar la app (solo escritorio). */
export const LoginGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { status, user, loading, error } = useAuth();

  // La app del celular no tiene usuarios: el vendedor se identifica aparte.
  if (isMobileApp() || !isTauri()) return <>{children}</>;

  if (loading) {
    return (
      <main className="license-screen">
        <section className="license-card"><p role="status">Cargando usuarios…</p></section>
      </main>
    );
  }
  if (!status) {
    return (
      <main className="license-screen">
        <section className="license-card">
          <h1>No se pudo comprobar la sesión</h1>
          <p className="auth-error" role="alert">{error}</p>
        </section>
      </main>
    );
  }
  if (status.needs_setup) return <SetupScreen />;
  if (!user) return <LoginScreen />;
  return <>{children}</>;
};

const SetupScreen: React.FC = () => {
  const { signedIn } = useAuth();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [restoreOpen, setRestoreOpen] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pin !== confirm) {
      setError('Los dos PIN no coinciden.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      signedIn(await setupFirstAdmin(name, pin));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="license-screen">
      <form className="license-card" onSubmit={event => void submit(event)}>
        <div className="license-brand">CASHFLOW POS</div>
        <h1>Crea el administrador</h1>
        <p className="license-description">
          Cada persona que use la caja entrará con su nombre y un PIN. Empieza creando el
          usuario administrador: podrá crear cajeros y supervisores desde Ajustes.
        </p>
        <div className="form-field">
          <label className="form-label" htmlFor="setup-name">Nombre</label>
          <input
            id="setup-name"
            className="form-input"
            value={name}
            maxLength={60}
            autoFocus
            onChange={event => setName(event.target.value)}
          />
        </div>
        <PinInput id="setup-pin" label="PIN (4 a 8 dígitos)" value={pin} onChange={setPin} />
        <PinInput id="setup-pin-confirm" label="Repite el PIN" value={confirm} onChange={setConfirm} />
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy || !name.trim() || pin.length < 4}>
          {busy ? 'Creando…' : 'Crear administrador y entrar'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setRestoreOpen(true)}>
          ¿Vienes de otro equipo? Restaurar un backup
        </button>
      </form>
      {restoreOpen && <RestoreModal onClose={() => setRestoreOpen(false)} />}
    </main>
  );
};

const LoginScreen: React.FC = () => {
  const { status, signedIn } = useAuth();
  const users = status?.users ?? [];
  const [userId, setUserId] = useState<number | null>(users.length === 1 ? users[0].id : null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setPin('');
    setError('');
  }, [userId]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (userId == null) return;
    setBusy(true);
    setError('');
    try {
      signedIn(await login(userId, pin));
    } catch (cause) {
      setError(errorText(cause));
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="license-screen">
      <form className="license-card" onSubmit={event => void submit(event)}>
        <div className="license-brand">CASHFLOW POS</div>
        <h1>¿Quién usa la caja?</h1>
        <div className="auth-user-grid" role="radiogroup" aria-label="Usuario">
          {users.map(user => (
            <button
              key={user.id}
              type="button"
              role="radio"
              aria-checked={userId === user.id}
              className={`auth-user ${userId === user.id ? 'auth-user--active' : ''}`}
              onClick={() => setUserId(user.id)}
            >
              <span className="auth-user-name">{user.name}</span>
              <span className="auth-user-role">{ROLE_LABELS[user.role]}</span>
            </button>
          ))}
        </div>
        {userId != null && (
          <PinInput id="login-pin" label="PIN" value={pin} onChange={setPin} autoFocus disabled={busy} />
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy || userId == null || pin.length < 4}>
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </main>
  );
};
