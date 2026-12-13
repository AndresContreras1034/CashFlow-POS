import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getAuthStatus, logout as logoutCommand } from '../services/auth.service';
import { setAuthorizer, setSessionLostHandler, type AuthorizationRequest } from '../services/tauri';
import { AuthorizeModal } from '../components/auth/AuthorizeModal';
import { isTauri } from '@tauri-apps/api/core';
import { setSessionActor } from '../utils/preferences';
import { isMobileApp } from '../utils/mobileMode';
import type { AuthStatus, SessionUser } from '../types/auth';

/** Minutos sin tocar teclado ni ratón antes de cerrar la sesión. */
export const IDLE_LOGOUT_MINUTES = 15;

interface AuthContextValue {
  status: AuthStatus | null;
  user: SessionUser | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<AuthStatus | null>;
  signedIn: (user: SessionUser) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

interface PendingAuthorization {
  request: AuthorizationRequest;
  resolve: (granted: boolean) => void;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAuthorization | null>(null);
  const pendingRef = useRef<PendingAuthorization | null>(null);
  pendingRef.current = pending;

  const user = status?.user ?? null;

  useEffect(() => {
    setSessionActor(user?.name ?? null);
  }, [user]);

  const refresh = useCallback(async () => {
    try {
      const next = await getAuthStatus();
      setStatus(next);
      setError(null);
      return next;
    } catch (cause) {
      setError(errorText(cause));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // La app del celular no tiene usuarios ni estos comandos.
    if (isMobileApp() || !isTauri()) {
      setLoading(false);
      return;
    }
    void refresh();
  }, [refresh]);

  const signedIn = useCallback((next: SessionUser) => {
    setStatus(current => (current ? { ...current, needs_setup: false, user: next } : current));
    void refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    try {
      await logoutCommand();
    } finally {
      pendingRef.current?.resolve(false);
      setPending(null);
      await refresh();
    }
  }, [refresh]);

  // El backend dice que no hay sesión (p. ej. se cerró por inactividad).
  useEffect(() => {
    setSessionLostHandler(() => void refresh());
    return () => setSessionLostHandler(null);
  }, [refresh]);

  // Un comando necesita un rol mayor: se pide el PIN de un supervisor.
  useEffect(() => {
    setAuthorizer(request => new Promise<boolean>(resolve => {
      pendingRef.current?.resolve(false);
      setPending({ request, resolve });
    }));
    return () => setAuthorizer(null);
  }, []);

  // Cierre por inactividad.
  useEffect(() => {
    if (!user) return;
    let timer = 0;
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void logout(), IDLE_LOGOUT_MINUTES * 60_000);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    events.forEach(name => window.addEventListener(name, restart, { passive: true }));
    restart();
    return () => {
      window.clearTimeout(timer);
      events.forEach(name => window.removeEventListener(name, restart));
    };
  }, [user, logout]);

  const finishAuthorization = (granted: boolean) => {
    pending?.resolve(granted);
    setPending(null);
  };

  return (
    <AuthContext.Provider value={{ status, user, loading, error, refresh, signedIn, logout }}>
      {children}
      {pending && (
        <AuthorizeModal
          request={pending.request}
          users={status?.users ?? []}
          onDone={finishAuthorization}
        />
      )}
    </AuthContext.Provider>
  );
};

/** Fuera de AuthProvider (pruebas, pantallas aisladas): sin sesión. */
const NO_SESSION: AuthContextValue = {
  status: null,
  user: null,
  loading: false,
  error: null,
  refresh: async () => null,
  signedIn: () => {},
  logout: async () => {},
};

export function useAuth(): AuthContextValue {
  return useContext(AuthContext) ?? NO_SESSION;
}
