import { useState, type FormEvent, type ReactNode } from 'react';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import { isMobileApp } from '../../utils/mobileMode';
import { hasWorkerProfile, saveWorkerProfile } from '../../utils/workerProfile';
import './WorkerSetupGate.css';

/** La primera vez, el celular pregunta quién es el vendedor. */
export function WorkerSetupGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(() => !isMobileApp() || hasWorkerProfile());
  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (ready) return <>{children}</>;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      saveWorkerProfile(id, name);
      setReady(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <main className="worker-setup">
      <form onSubmit={submit}>
        <img src={brandLogo} alt="Mundo de Sabores" />
        <h1>Configura tu celular</h1>
        <p>Pide tu ID al administrador. Debe ser igual al que él creó para ti.</p>
        <label>
          <span>Tu nombre</span>
          <input value={name} onChange={event => setName(event.target.value)} maxLength={120} required />
        </label>
        <label>
          <span>Tu ID de vendedor</span>
          <input
            value={id}
            onChange={event => setId(event.target.value)}
            maxLength={60}
            autoCapitalize="none"
            placeholder="Ej. w1"
            required
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit">Empezar</button>
      </form>
    </main>
  );
}
