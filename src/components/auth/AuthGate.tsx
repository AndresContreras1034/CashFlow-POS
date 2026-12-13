import React, {
  createContext, useCallback, useContext, useEffect, useRef, useState,
} from 'react';
import { isTauri } from '@tauri-apps/api/core';
import type { SessionUser } from '../../types/auth';
import { getAuthStatus, login, logout, setupAdmin } from '../../services/auth.service';
import { errorText, passwordProblem, usernameProblem } from '../../utils/auth';
import { syncDeveloperMode } from '../../utils/developerMode';
import '../licensing/LicenseGate.css';
import './AuthGate.css';

interface AuthContextValue {
  user: SessionUser;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth debe usarse dentro de AuthGate');
  return value;
}

/** Revisa la sesión del backend cada minuto y al volver a la ventana. */
const STATUS_INTERVAL_MS = 60_000;

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'setup' }
  | { kind: 'login' }
  | { kind: 'ready'; user: SessionUser };

export const AuthGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const syncedFor = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const status = await getAuthStatus();
      if (status.user) setPhase({ kind: 'ready', user: status.user });
      else setPhase({ kind: status.setup_required ? 'setup' : 'login' });
    } catch (cause) {
      setPhase({ kind: 'error', message: `No se pudo comprobar la sesión: ${errorText(cause)}` });
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) {
      setPhase({ kind: 'error', message: 'Abre la aplicación de escritorio para iniciar sesión.' });
      return;
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), STATUS_INTERVAL_MS);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  // El modo desarrollador se sincroniza con el backend al iniciar sesión.
  useEffect(() => {
    if (phase.kind !== 'ready') {
      syncedFor.current = null;
      return;
    }
    if (syncedFor.current === phase.user.id) return;
    syncedFor.current = phase.user.id;
    void syncDeveloperMode();
  }, [phase]);

  const handleLogout = useCallback(async () => {
    try {
      await logout();
    } finally {
      await refresh();
    }
  }, [refresh]);

  if (phase.kind === 'ready') {
    return (
      <AuthContext.Provider value={{ user: phase.user, logout: handleLogout }}>
        {children}
      </AuthContext.Provider>
    );
  }

  return (
    <main className="license-screen">
      <section className="license-card auth-card">
        <div className="license-brand">CASHFLOW POS</div>
        {phase.kind === 'loading' && <p role="status">Comprobando sesión…</p>}
        {phase.kind === 'error' && (
          <>
            <p className="license-error" role="alert">{phase.message}</p>
            <button type="button" className="license-activate" onClick={() => void refresh()}>
              Reintentar
            </button>
          </>
        )}
        {phase.kind === 'setup' && (
          <SetupForm onDone={user => setPhase({ kind: 'ready', user })} />
        )}
        {phase.kind === 'login' && (
          <LoginForm onDone={user => setPhase({ kind: 'ready', user })} />
        )}
      </section>
    </main>
  );
};

const SetupForm: React.FC<{ onDone: (user: SessionUser) => void }> = ({ onDone }) => {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const problem =
      usernameProblem(username)
      ?? (displayName.trim() ? null : 'Escribe el nombre de la persona.')
      ?? passwordProblem(password, confirmation);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      onDone(await setupAdmin({ username, display_name: displayName, password }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>Crea el administrador</h1>
      <p className="license-description">
        Es la primera vez que se abre CashFlow POS con esta base de datos. Crea el usuario
        administrador: todas las acciones quedarán registradas a nombre de quien inicie sesión.
      </p>
      <label className="auth-field">
        <span className="license-field-label">Usuario</span>
        <input
          autoFocus
          autoComplete="username"
          value={username}
          onChange={event => setUsername(event.target.value)}
          placeholder="admin"
          maxLength={50}
        />
      </label>
      <label className="auth-field">
        <span className="license-field-label">Nombre</span>
        <input
          autoComplete="name"
          value={displayName}
          onChange={event => setDisplayName(event.target.value)}
          placeholder="Nombre de la persona responsable"
          maxLength={100}
        />
      </label>
      <label className="auth-field">
        <span className="license-field-label">Contraseña</span>
        <input
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={event => setPassword(event.target.value)}
          maxLength={128}
        />
      </label>
      <label className="auth-field">
        <span className="license-field-label">Repite la contraseña</span>
        <input
          type="password"
          autoComplete="new-password"
          value={confirmation}
          onChange={event => setConfirmation(event.target.value)}
          maxLength={128}
        />
      </label>
      <span className="license-help">Mínimo 8 caracteres. Guárdala en un lugar seguro.</span>
      {error && <p className="license-error" role="alert">{error}</p>}
      <button type="submit" className="license-activate" disabled={busy}>
        {busy ? 'Creando…' : 'Crear administrador y entrar'}
      </button>
    </form>
  );
};

const LoginForm: React.FC<{ onDone: (user: SessionUser) => void }> = ({ onDone }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError('Escribe el usuario y la contraseña.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      onDone(await login({ username, password }));
    } catch (cause) {
      setPassword('');
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="auth-form" onSubmit={submit} noValidate>
      <h1>Inicia sesión</h1>
      <label className="auth-field">
        <span className="license-field-label">Usuario</span>
        <input
          autoFocus
          autoComplete="username"
          value={username}
          onChange={event => setUsername(event.target.value)}
          maxLength={50}
        />
      </label>
      <label className="auth-field">
        <span className="license-field-label">Contraseña</span>
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={event => setPassword(event.target.value)}
          maxLength={128}
        />
      </label>
      {error && <p className="license-error" role="alert">{error}</p>}
      <button type="submit" className="license-activate" disabled={busy}>
        {busy ? 'Entrando…' : 'Entrar'}
      </button>
      <span className="license-help">
        ¿Olvidaste la contraseña? Pide a otro usuario que la restablezca desde Ajustes → Usuarios.
      </span>
    </form>
  );
};
