import React, {
  createContext, useCallback, useContext, useEffect, useMemo, useState,
} from 'react';
import type { AppSettings } from '../types';
import { getSettings } from '../services/settings.service';
import { setMoneyConfig } from '../utils/format';

interface AppContextValue {
  settings: AppSettings;
  refreshSettings: () => Promise<void>;
  applySettings: (settings: AppSettings) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applySettings = useCallback((nextSettings: AppSettings) => {
    setMoneyConfig({
      currency: nextSettings.currency,
      decimals: nextSettings.currency_decimals,
    });
    setSettings(nextSettings);
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      setError(null);
      applySettings(await getSettings());
    } catch (cause) {
      setError(
        typeof cause === 'string'
          ? cause
          : cause instanceof Error
            ? cause.message
            : 'No se pudieron cargar los ajustes',
      );
    }
  }, [applySettings]);

  useEffect(() => {
    void refreshSettings();
  }, [refreshSettings]);

  // Mismo objeto mientras nada cambie: evita re-dibujar a todos los que usan useSettings.
  const value = useMemo(
    () => (settings ? { settings, refreshSettings, applySettings } : null),
    [settings, refreshSettings, applySettings],
  );

  if (error) {
    return (
      <div role="alert" style={{ padding: 32, color: 'var(--text-primary)', fontFamily: 'var(--font-sans)' }}>
        <p>{error}</p>
        <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={refreshSettings}>
          Reintentar
        </button>
      </div>
    );
  }

  if (!settings || !value) {
    return (
      <main
        role="status"
        aria-live="polite"
        style={{
          minHeight: 'calc(100vh / var(--ui-zoom, 1))',
          display: 'grid',
          placeItems: 'center',
          color: 'var(--text-primary)',
          fontFamily: 'var(--font-sans)',
        }}
      >
        <div>
          <strong>CashFlow POS</strong>
          <p style={{ marginTop: 8, color: 'var(--text-secondary)' }}>
            Cargando configuración…
          </p>
        </div>
      </main>
    );
  }

  return (
    <AppContext.Provider value={value}>
      <React.Fragment key={`${settings.currency}-${settings.currency_decimals}`}>
        {children}
      </React.Fragment>
    </AppContext.Provider>
  );
};

export const useSettings = (): AppContextValue => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useSettings debe usarse dentro de <AppProvider>');
  return context;
};