import React, {
  createContext, useCallback, useContext, useEffect, useRef, useState,
} from 'react';
import { isTauri } from '@tauri-apps/api/core';
import type { SessionUser } from '../../types/auth';
import { getAuthStatus, login, logout, setupAdmin } from '../../services/auth.service';
import {
  IDLE_LOGOUT_MS, errorText, idleExpired, passwordProblem, usernameProblem,
} from '../../utils/auth';
import { syncDeveloperMode } from '../../utils/developerMode';
import '../licensing/LicenseGate.css';
import './AuthGate.css';
import { ActionSpinner } from '../ui/ActionButton';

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
/** Cada cuánto se revisa la inactividad. */
const IDLE_CHECK_MS = 30_000;
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
const IDLE_NOTICE = `La sesión se cerró tras ${IDLE_LOGOUT_MS / 60_000} minutos sin actividad.`;

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'setup' }
  | { kind: 'login'; notice?: string }
  | { kind: 'ready'; user: SessionUser };

export const AuthGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const syncedFor = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const status = await getAuthStatus();
      if (status.user) setPhase({ kind: 'ready', user: status.user });
      else if (status.setup_required) setPhase({ kind: 'setup' });
      // Conserva el aviso de cierre por inactividad mientras se espera el login.
      else setPhase(previous => (previous.kind === 'login' ? previous : { kind: 'login' }));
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

  // Cierre por inactividad: un equipo olvidado con la sesión abierta deja
  // todo a nombre de quien entró.
  const ready = phase.kind === 'ready';
  useEffect(() => {
    if (!ready) return;
    let lastActivity = Date.now();
    const touch = () => {
      lastActivity = Date.now();
    };
    ACTIVITY_EVENTS.forEach(name => window.addEventListener(name, touch, { passive: true }));
    const timer = window.setInterval(() => {
      if (!idleExpired(lastActivity, Date.now())) return;
      window.clearInterval(timer);
      void logout()
        .catch(() => undefined)
        .finally(() => setPhase({ kind: 'login', notice: IDLE_NOTICE }));
    }, IDLE_CHECK_MS);
    return () => {
      window.clearInterval(timer);
      ACTIVITY_EVENTS.forEach(name => window.removeEventListener(name, touch));
    };
  }, [ready]);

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
          <LoginForm notice={phase.notice} onDone={user => setPhase({ kind: 'ready', user })} />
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
        {busy ? <><ActionSpinner /> Creando…</> : 'Crear administrador y entrar'}
      </button>
    </form>
  );
};

const LoginForm: React.FC<{ notice?: string; onDone: (user: SessionUser) => void }> = ({
  notice,
  onDone,
}) => {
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
      {notice && <div className="license-notice" role="status">{notice}</div>}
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
        {busy ? <><ActionSpinner /> Entrando…</> : 'Entrar'}
      </button>
      <span className="license-help">
        ¿Olvidaste la contraseña? Pide a otro usuario que la restablezca desde Ajustes → Usuarios. Si no hay otro usuario, llama a quien instaló el programa.
      </span>
    </form>
  );
};
