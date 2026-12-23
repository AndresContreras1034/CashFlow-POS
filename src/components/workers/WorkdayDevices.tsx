import { ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { useCallback, useEffect, useState } from 'react';
import {
  getWorkdaySyncPolicy, listWorkdayDevices, revokeWorkdayDevice, setWorkdaySyncPolicy,
  type WorkdayDevice, type WorkdaySyncPolicy,
} from '../../services/workdayImport.service';

const when = (value: string) =>
  new Date(value).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' });

const text = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Celulares vinculados y si se exige firma. Se recarga cuando cambia `version`. */
export function WorkdayDevices({ version }: { version: number }) {
  const [devices, setDevices] = useState<WorkdayDevice[]>([]);
  const [policy, setPolicy] = useState<WorkdaySyncPolicy | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = useAction();

  const load = useCallback(async () => {
    try {
      const [nextDevices, nextPolicy] = await Promise.all([listWorkdayDevices(), getWorkdaySyncPolicy()]);
      setDevices(nextDevices);
      setPolicy(nextPolicy);
      setProblem(null);
    } catch (cause) {
      setProblem(`No se pudieron cargar los celulares: ${text(cause)}`);
    }
  }, []);

  useEffect(() => { void load(); }, [load, version]);

  const run = async (action: () => Promise<unknown>, done: string, failure: string) => {
    setBusy(true);
    try {
      await act.run(async () => {
        await action();
        await load();
        return done;
      }, { errorPrefix: failure });
    } finally {
      setBusy(false);
    }
  };

  const active = devices.filter(device => !device.revoked_at);

  return (
    <section className="sync-card">
      <header>
        <div>
          <h2>Celulares vinculados</h2>
          <p>Solo se aceptan jornadas firmadas por estos celulares. La huella debe coincidir con la que muestra el celular.</p>
        </div>
      </header>
      {problem && <p className="sync-error" role="alert">{problem}</p>}
      <ActionStatus state={act.state} message={act.message} banner />
      {policy && (
        <label className="sync-policy">
          <input
            type="checkbox"
            checked={policy.require_signature}
            disabled={busy}
            onChange={event => void run(() => setWorkdaySyncPolicy(event.target.checked), event.target.checked ? 'Ahora se exige firma en todas las jornadas' : 'Ya no se exige firma', 'No se pudo guardar')}
          />
          <span>
            <strong>Exigir firma en todas las jornadas</strong>
            <small>
              {policy.require_signature
                ? 'Los archivos sin firma se rechazan.'
                : 'Se aceptan archivos sin firma, marcados como tales. Actívalo cuando todos los celulares tengan la app que firma.'}
            </small>
          </span>
        </label>
      )}
      {devices.length === 0 ? (
        <p className="sync-muted">Aún no hay celulares vinculados. Se vinculan al recibir su primera jornada firmada.</p>
      ) : (
        <ul className="sync-list">
          {devices.map(device => (
            <li key={device.device_id}>
              <span className={`sync-pill sync-pill--${device.revoked_at ? 'invalid' : 'ready'}`}>
                {device.revoked_at ? 'Revocado' : 'Vinculado'}
              </span>
              <div>
                <strong>{device.label ?? device.device_id}</strong>
                <small>{device.device_id} · huella {device.fingerprint}</small>
                <small>
                  {device.revoked_at
                    ? `Revocado por ${device.revoked_by} el ${when(device.revoked_at)}`
                    : `Vinculado por ${device.paired_by} el ${when(device.paired_at)}`}
                </small>
              </div>
              {!device.revoked_at && (confirmRevoke === device.device_id ? (
                <div className="sync-actions">
                  <button type="button" className="workers-button" disabled={busy} onClick={() => setConfirmRevoke(null)}>Cancelar</button>
                  <button
                    type="button"
                    className="workers-button workers-button--primary"
                    disabled={busy}
                    aria-busy={busy}
                    onClick={() => void run(async () => {
                      await revokeWorkdayDevice(device.device_id);
                      setConfirmRevoke(null);
                    }, `Celular ${device.label ?? device.device_id} revocado`, 'No se pudo revocar')}
                  >
                    {busy ? 'Revocando…' : 'Sí, revocar'}
                  </button>
                </div>
              ) : (
                <button type="button" className="workers-button" disabled={busy} onClick={() => setConfirmRevoke(device.device_id)}>
                  Revocar
                </button>
              ))}
            </li>
          ))}
        </ul>
      )}
      {active.length > 0 && policy && !policy.require_signature && (
        <p className="sync-muted">Hay {active.length} celular(es) vinculado(s), pero todavía se aceptan jornadas sin firma.</p>
      )}
    </section>
  );
}
