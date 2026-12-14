import { useState, type FormEvent, type ReactNode } from 'react';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import { claimWorkerId } from '../../services/mobileApp.service';
import { errorMessage } from '../../utils/audit';
import { isMobileApp } from '../../utils/mobileMode';
import { hasWorkerProfile, saveMobileBusiness, saveWorkerProfile } from '../../utils/workerProfile';
import { MAX_WORKER_ID, MAX_WORKER_NAME, parseWorkerSetup, type WorkerSetup } from '../../utils/workerSetupFile';
import { saveAdminEmail } from '../../utils/workdayFile';
import './WorkerSetupGate.css';

/** La primera vez, el celular pregunta quién es el vendedor. */
export function WorkerSetupGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(() => !isMobileApp() || hasWorkerProfile());
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [loaded, setLoaded] = useState<WorkerSetup | null>(null);
  const [busy, setBusy] = useState(false);

  if (ready) return <>{children}</>;

  const save = async (workerId: string, workerName: string, setup: WorkerSetup | null = null) => {
    setBusy(true);
    setError(null);
    try {
      await claimWorkerId(workerId.trim());
      saveWorkerProfile(workerId, workerName);
      if (setup?.adminEmail) saveAdminEmail(setup.adminEmail);
      if (setup) saveMobileBusiness({ name: setup.businessName, phone: setup.businessPhone });
      setReady(true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!id.trim() || !name.trim()) {
      setError('Escribe tu ID y tu nombre.');
      return;
    }
    void save(id, name);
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
            void save(loaded.worker.id, loaded.worker.name, loaded);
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
        <form onSubmit={submit}>
          <img src={brandLogo} alt="Mundo de Sabores" />
          <h1>Configura tu celular</h1>
          <p>Carga el archivo que te mandó el administrador, o escribe tus datos.</p>
          <label className="worker-setup-file">
            <span>Cargar archivo de configuración</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={event => {
                void loadFile(event.currentTarget.files?.[0]);
                event.currentTarget.value = '';
              }}
            />
          </label>
          <label>
            <span>Tu nombre</span>
            <input value={name} onChange={event => setName(event.target.value)} maxLength={MAX_WORKER_NAME} required />
          </label>
          <label>
            <span>Tu ID de vendedor</span>
            <input
              value={id}
              onChange={event => setId(event.target.value)}
              maxLength={MAX_WORKER_ID}
              autoCapitalize="none"
              placeholder="Ej. w1"
              required
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={busy}>Empezar</button>
        </form>
      )}
    </main>
  );
}
