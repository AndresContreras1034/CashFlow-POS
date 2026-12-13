import React, { useState } from 'react';
import { createDatabase, saveConnection, setupEmbeddedDatabase, testConnection } from '../../services/connection.service';
import {
  describeTest,
  type ActivationResult,
  type ConnectionForm,
  type StoredConnection,
} from '../../types/connection';
import './Connection.css';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);

type Mode = 'embedded' | 'connect' | 'create';

interface ConnectionWizardProps {
  initial?: StoredConnection | null;
  /** La instalación trae PostgreSQL: se ofrece la base incluida. */
  embeddedAvailable?: boolean;
  /** Se llamó cuando la conexión quedó guardada y activa. */
  onActivated: (result: ActivationResult) => void;
}

const DEFAULTS: StoredConnection = {
  host: 'localhost',
  port: 5432,
  database: 'pos_db',
  username: 'cashflow_pos',
};

/**
 * Tres caminos: la base incluida (PostgreSQL que trae el instalador, sin
 * datos que escribir), crear la base en un PostgreSQL instalado aparte con
 * su cuenta de administrador, o conectar a una base que ya existe.
 */
export const ConnectionWizard: React.FC<ConnectionWizardProps> = ({ initial, embeddedAvailable = false, onActivated }) => {
  const start = initial ?? DEFAULTS;
  const [mode, setMode] = useState<Mode>(
    initial && !initial.embedded ? 'connect' : embeddedAvailable ? 'embedded' : 'create',
  );
  const [host, setHost] = useState(start.host);
  const [port, setPort] = useState(String(start.port));
  const [database, setDatabase] = useState(start.database);
  const [username, setUsername] = useState(start.username);
  const [password, setPassword] = useState('');
  const [adminUser, setAdminUser] = useState('postgres');
  const [adminPassword, setAdminPassword] = useState('');
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');

  const portNumber = Number.parseInt(port, 10);
  const portValid = Number.isInteger(portNumber) && portNumber > 0 && portNumber <= 65535;

  const form = (): ConnectionForm => ({
    host: host.trim(),
    port: portNumber,
    database: database.trim(),
    username: username.trim(),
    password: password === '' ? null : password,
  });

  const changeMode = (next: Mode) => {
    setMode(next);
    setError('');
    setResult('');
  };

  const test = async () => {
    setBusy('test');
    setError('');
    setResult('');
    try {
      setResult(describeTest(await testConnection(form())));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (mode !== 'embedded' && !portValid) {
      setError('El puerto debe ser un número entre 1 y 65535 (normalmente 5432).');
      return;
    }
    setBusy('save');
    setError('');
    setResult('');
    try {
      const activation = mode === 'embedded'
        ? await setupEmbeddedDatabase()
        : mode === 'connect'
        ? await saveConnection(form())
        : await createDatabase({
            host: host.trim(),
            port: portNumber,
            admin_username: adminUser.trim(),
            admin_password: adminPassword === '' ? null : adminPassword,
            database: database.trim(),
            username: username.trim(),
          });
      setAdminPassword('');
      setPassword('');
      onActivated(activation);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null;

  return (
    <form className="connection-wizard" onSubmit={event => void submit(event)}>
      <div className="connection-tabs" role="tablist" aria-label="Cómo conectar">
        {embeddedAvailable && (
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'embedded'}
            className={`connection-tab ${mode === 'embedded' ? 'connection-tab--active' : ''}`}
            onClick={() => changeMode('embedded')}
          >
            Base incluida
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'create'}
          className={`connection-tab ${mode === 'create' ? 'connection-tab--active' : ''}`}
          onClick={() => changeMode('create')}
        >
          Crear la base
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'connect'}
          className={`connection-tab ${mode === 'connect' ? 'connection-tab--active' : ''}`}
          onClick={() => changeMode('connect')}
        >
          Conectar a una existente
        </button>
      </div>

      <p className="connection-help">
        {mode === 'embedded'
          ? 'Recomendada para una tienda con una sola caja. CashFlow POS trae su propia base de datos: no hay que instalar PostgreSQL ni escribir contraseñas. Los datos quedan en este equipo; configura los backups en Ajustes → Backup.'
          : mode === 'create'
          ? 'Con PostgreSQL instalado aparte (varias cajas o un servidor). Usa la cuenta de administrador de PostgreSQL (la que elegiste al instalarlo); no se guarda. La app crea su propio usuario con una clave segura.'
          : 'Si la base ya existe (otra caja, reinstalación o un servidor en red).'}
      </p>

      {mode !== 'embedded' && (<>
      <div className="connection-grid">
        <div className="form-field connection-grid--wide">
          <label className="form-label" htmlFor="db-host">Servidor</label>
          <input id="db-host" className="form-input" value={host} onChange={e => setHost(e.target.value)}
            placeholder="localhost" autoComplete="off" disabled={disabled} required />
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="db-port">Puerto</label>
          <input id="db-port" className="form-input" value={port} inputMode="numeric"
            onChange={e => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} disabled={disabled} required />
        </div>
      </div>

      {mode === 'create' && (
        <div className="connection-grid">
          <div className="form-field">
            <label className="form-label" htmlFor="db-admin-user">Administrador de PostgreSQL</label>
            <input id="db-admin-user" className="form-input" value={adminUser}
              onChange={e => setAdminUser(e.target.value)} autoComplete="off" disabled={disabled} required />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor="db-admin-password">Su contraseña</label>
            <input id="db-admin-password" className="form-input" type="password" value={adminPassword}
              onChange={e => setAdminPassword(e.target.value)} autoComplete="off" disabled={disabled} />
          </div>
        </div>
      )}

      <div className="connection-grid">
        <div className="form-field">
          <label className="form-label" htmlFor="db-name">Base de datos</label>
          <input id="db-name" className="form-input" value={database}
            onChange={e => setDatabase(e.target.value.toLowerCase())} autoComplete="off" disabled={disabled} required />
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="db-user">Usuario de la app</label>
          <input id="db-user" className="form-input" value={username}
            onChange={e => setUsername(e.target.value.toLowerCase())} autoComplete="off" disabled={disabled} required />
        </div>
      </div>

      {mode === 'connect' && (
        <div className="form-field">
          <label className="form-label" htmlFor="db-password">Contraseña del usuario de la app</label>
          <input id="db-password" className="form-input" type="password" value={password}
            onChange={e => setPassword(e.target.value)} autoComplete="off" disabled={disabled} />
          <span className="connection-note">Se guarda en el Administrador de credenciales de Windows, no en un archivo.</span>
        </div>
      )}
      </>)}

      {error && <p className="auth-error connection-message" role="alert">{error}</p>}
      {result && <p className="connection-result connection-message" role="status">{result}</p>}

      <div className="connection-actions">
        {mode === 'connect' && (
          <button type="button" className="btn btn-ghost" onClick={() => void test()} disabled={disabled || !portValid}>
            {busy === 'test' ? 'Probando…' : 'Probar conexión'}
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={disabled || (mode !== 'embedded' && !portValid)}>
          {busy === 'save'
            ? 'Preparando la base… (puede tardar un minuto)'
            : mode === 'embedded' ? 'Usar la base incluida'
            : mode === 'connect' ? 'Guardar y conectar' : 'Crear base y conectar'}
        </button>
      </div>
    </form>
  );
};
