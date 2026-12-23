import React, { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import '../licensing/LicenseGate.css';
import '../auth/AuthGate.css';
import { ActionSpinner } from '../ui/ActionButton';

interface ConnectionProblem {
  kind: 'not_configured' | 'unreachable' | 'auth' | 'missing_database' | 'invalid' | 'other';
  message: string;
}

interface ConnectionDefaults {
  host: string;
  port: number;
  user: string;
  database: string;
}

interface DbSetupStatus {
  needs_setup: boolean;
  problem: ConnectionProblem | null;
  defaults: ConnectionDefaults | null;
}

interface ConnectionTest {
  ok: boolean;
  database_exists: boolean;
  server_version: string | null;
  problem: ConnectionProblem | null;
}

const text = (error: unknown) =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

/**
 * Si la app arrancó sin una conexión utilizable a PostgreSQL, muestra el
 * asistente de conexión en lugar del resto de la aplicación. Guardar la
 * conexión reinicia la app.
 */
export const DbSetupGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [status, setStatus] = useState<DbSetupStatus | null>(null);

  useEffect(() => {
    if (!isTauri()) {
      setStatus({ needs_setup: false, problem: null, defaults: null });
      return;
    }
    invoke<DbSetupStatus>('db_setup_status')
      .then(setStatus)
      .catch(() => setStatus({ needs_setup: false, problem: null, defaults: null }));
  }, []);

  if (status === null) {
    return (
      <main className="license-screen">
        <p role="status">Iniciando…</p>
      </main>
    );
  }
  if (!status.needs_setup) return <>{children}</>;
  return <DbSetupScreen status={status} />;
};

const DbSetupScreen: React.FC<{ status: DbSetupStatus }> = ({ status }) => {
  const defaults = status.defaults ?? { host: 'localhost', port: 5432, user: 'postgres', database: 'pos_db' };
  const [host, setHost] = useState(defaults.host);
  const [port, setPort] = useState(String(defaults.port));
  const [user, setUser] = useState(defaults.user);
  const [password, setPassword] = useState('');
  const [database, setDatabase] = useState(defaults.database);
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [saved, setSaved] = useState(false);

  const dto = () => ({
    host: host.trim(),
    port: Number(port),
    user: user.trim(),
    password,
    database: database.trim(),
  });

  const portProblem = () =>
    Number.isInteger(Number(port)) && Number(port) > 0 && Number(port) < 65536
      ? null
      : 'El puerto debe ser un número entre 1 y 65535.';

  // Cualquier cambio invalida la prueba anterior.
  const edit = (setter: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setter(event.target.value);
    setResult(null);
    setError('');
  };

  const runTest = async () => {
    const problem = portProblem();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy('test');
    setError('');
    try {
      setResult(await invoke<ConnectionTest>('db_setup_test', { dto: dto() }));
    } catch (cause) {
      setResult(null);
      setError(text(cause));
    } finally {
      setBusy(null);
    }
  };

  const runSave = async () => {
    if (!result?.ok) return;
    setBusy('save');
    setError('');
    try {
      await invoke('db_setup_save', { dto: dto(), createDatabase: !result.database_exists });
      setSaved(true);
    } catch (cause) {
      setError(text(cause));
      setBusy(null);
    }
  };

  if (saved) {
    return (
      <main className="license-screen">
        <section className="license-card auth-card">
          <div className="license-brand">CASHFLOW POS</div>
          <p role="status">Conexión guardada. Reiniciando la aplicación…</p>
        </section>
      </main>
    );
  }

  return (
    <main className="license-screen">
      <section className="license-card auth-card">
        <div className="license-brand">CASHFLOW POS</div>
        <form
          className="auth-form"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            if (result?.ok) void runSave();
            else void runTest();
          }}
        >
          <h1>Conexión a la base de datos</h1>
          {status.problem && <div className="license-notice">{status.problem.message}</div>}
          <p className="license-description">
            Escribe los datos del PostgreSQL de este equipo (los que se eligieron al instalarlo).
            Primero se prueba la conexión; si la base no existe, se crea al guardar.
          </p>
          <label className="auth-field">
            <span className="license-field-label">Servidor</span>
            <input value={host} onChange={edit(setHost)} placeholder="localhost" autoFocus />
          </label>
          <label className="auth-field">
            <span className="license-field-label">Puerto</span>
            <input value={port} onChange={edit(setPort)} inputMode="numeric" maxLength={5} />
          </label>
          <label className="auth-field">
            <span className="license-field-label">Usuario de PostgreSQL</span>
            <input value={user} onChange={edit(setUser)} autoComplete="username" />
          </label>
          <label className="auth-field">
            <span className="license-field-label">Contraseña de PostgreSQL</span>
            <input
              type="password"
              value={password}
              onChange={edit(setPassword)}
              autoComplete="current-password"
            />
          </label>
          <label className="auth-field">
            <span className="license-field-label">Nombre de la base</span>
            <input value={database} onChange={edit(setDatabase)} placeholder="pos_db" />
          </label>

          {result && !result.ok && result.problem && (
            <p className="license-error" role="alert">{result.problem.message}</p>
          )}
          {result?.ok && (
            <p className="license-help" role="status">
              ✅ Conexión correcta
              {result.server_version ? ` (PostgreSQL ${result.server_version})` : ''}.
              {result.database_exists
                ? ' La base ya existe: se usará con sus datos.'
                : ` La base «${database.trim()}» no existe: se creará vacía al guardar.`}
            </p>
          )}
          {error && <p className="license-error" role="alert">{error}</p>}

          <div className="db-setup-actions">
            <button type="button" className="btn btn-ghost" onClick={() => void runTest()} disabled={busy !== null}>
              {busy === 'test' ? 'Probando…' : 'Probar conexión'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy !== null || !result?.ok}>
              {busy === 'save' ? <><ActionSpinner /> Guardando…</> : 'Guardar y reiniciar'}
            </button>
          </div>
        </form>
      </section>
    </main>
  );
};
