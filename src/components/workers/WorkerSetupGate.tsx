import { useEffect, useState, type ReactNode } from 'react';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import { claimWorkerId } from '../../services/mobileApp.service';
import { prefetchRoster, registerWorker } from '../../services/driveSync.service';
import { builtInDriveCode } from '../../utils/driveLink';
import { errorMessage } from '../../utils/audit';
import { isMobileApp } from '../../utils/mobileMode';
import { LinkCodeForm } from './LinkCodeForm';
import { hasWorkerProfile, saveMobileBusiness, saveWorkerProfile } from '../../utils/workerProfile';
import { parseWorkerSetup, type WorkerSetup } from '../../utils/workerSetupFile';
import { saveAdminEmail } from '../../utils/workdayFile';
import './WorkerSetupGate.css';

/** El celular no funciona hasta cargar la configuración que el PC genera para un vendedor creado. */
export function WorkerSetupGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(() => !isMobileApp() || hasWorkerProfile());
  const [error, setError] = useState<string | null>(null);

  const [loaded, setLoaded] = useState<WorkerSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState(builtInDriveCode);

  // Mientras escribe el nombre ya se lee la lista de Drive: al tocar «Conectar» casi todo está listo.
  useEffect(() => {
    if (!ready && !loaded) prefetchRoster(code);
  }, [ready, loaded, code]);

  if (ready) return <>{children}</>;

  const save = async (setup: WorkerSetup) => {
    setBusy(true);
    setError(null);
    try {
      await claimWorkerId(setup.worker.id);
      saveWorkerProfile(setup.worker.id, setup.worker.name);
      if (setup.adminEmail) saveAdminEmail(setup.adminEmail);
      saveMobileBusiness({ name: setup.businessName, phone: setup.businessPhone });
      setReady(true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const registerByName = async () => {
    setBusy(true);
    setError(null);
    try {
      await registerWorker(name, code);
      setReady(true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      // Un archivo que el selector entrega vacío se rechaza con su propio aviso.
      setLoaded(parseWorkerSetup(file.size === 0 ? '' : await file.text()));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  return (
    <main className="worker-setup">
      {loaded ? (
        <form
          onSubmit={event => {
            event.preventDefault();
            void save(loaded);
          }}
        >
          <img src={brandLogo} alt="Mundo de Sabores" />
          <h1>Revisa tus datos</h1>
          <dl>
            {loaded.businessName && (<><dt>Negocio</dt><dd>{loaded.businessName}</dd></>)}
            {loaded.businessPhone && (<><dt>Teléfono del negocio</dt><dd>{loaded.businessPhone}</dd></>)}
            <dt>Tu nombre</dt>
            <dd>{loaded.worker.name}</dd>
            <dt>Tu ID de vendedor</dt>
            <dd>{loaded.worker.id}</dd>
            <dt>Correo del administrador</dt>
            <dd>{loaded.adminEmail ?? 'No viene en el archivo'}</dd>
          </dl>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={busy}>Son correctos, guardar</button>
          <button type="button" className="worker-setup-secondary" onClick={() => { setLoaded(null); setError(null); }}>
            Cancelar
          </button>
        </form>
      ) : (
        <form
          onSubmit={event => {
            event.preventDefault();
            void registerByName();
          }}
        >
          <img src={brandLogo} alt="Mundo de Sabores" />
          <h1>Configura tu celular</h1>
          <p>Pega el código de vinculación que te dio el administrador: tu celular queda listo solo, sin escribir nada más.</p>
          <LinkCodeForm onLinked={() => setReady(hasWorkerProfile())} />
          <details className="worker-setup-alt">
            <summary>No tengo código de vinculación</summary>
          <p>{builtInDriveCode() ? 'Escribe tu nombre. Tu ID se asigna solo.' : 'Escribe tu nombre y pega el código de conexión que te envió el administrador. Tu ID se asigna solo.'}</p>
          <label>
            <span>Tu nombre</span>
            <input
              type="text"
              autoComplete="name"
              maxLength={100}
              value={name}
              onChange={event => setName(event.target.value)}
            />
          </label>
          {!builtInDriveCode() && (
            <label>
              <span>Código de conexión</span>
              <input
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={code}
                onChange={event => setCode(event.target.value)}
              />
            </label>
          )}
          <button type="submit" disabled={busy || name.trim() === '' || code.trim() === ''}>
            {busy ? 'Conectando con Drive…' : 'Conectar con Drive'}
          </button>
          {busy && <p role="status">Esto puede tardar unos segundos. Si Drive no responde, te lo diremos y podrás reintentar.</p>}
          {error && <p role="alert">{error}</p>}
          <label className="worker-setup-file">
            <span>Tengo un archivo de configuración</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={event => {
                void loadFile(event.currentTarget.files?.[0]);
                event.currentTarget.value = '';
              }}
            />
          </label>
          </details>
        </form>
      )}
    </main>
  );
}
