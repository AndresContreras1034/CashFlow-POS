import { useState, type ReactNode } from 'react';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import { claimWorkerId } from '../../services/mobileApp.service';
import { errorMessage } from '../../utils/audit';
import { isMobileApp } from '../../utils/mobileMode';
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
        <form onSubmit={event => event.preventDefault()}>
          <img src={brandLogo} alt="Mundo de Sabores" />
          <h1>Configura tu celular</h1>
          <p>
            La app empieza a funcionar cuando tu administrador te crea como vendedor y te manda
            tu archivo de configuración.
          </p>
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
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </main>
  );
}
