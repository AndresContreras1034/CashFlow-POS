import { useCallback, useEffect, useState } from 'react';
import {
  deleteFieldWorker, listPhoneLinks, type FieldWorker, type PhoneLink,
} from '../../services/fieldTeam.service';
import type { RouteStore } from '../../utils/routes';
import './PhoneLinks.css';

interface Props {
  team: FieldWorker[];
  stores: RouteStore[];
  onChanged: () => Promise<void>;
}

const REFRESH_MS = 30_000;

/** El celular avisa cada 5 minutos con la app abierta; el margen cubre lo que tarda Drive. */
const ONLINE_MS = 12 * 60_000;

const ago = (ms: number): string => {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
};

/** Tras un día entero sin señal ya conviene llamar al vendedor. */
const LOST_MS = 24 * 60 * 60_000;

const toneOf = (phone: PhoneLink | undefined): string => {
  if (!phone) return 'none';
  const silent = Date.now() - phone.last_seen_ms;
  return silent <= ONLINE_MS ? 'on' : silent <= LOST_MS ? 'off' : 'lost';
};

const status = (phone: PhoneLink | undefined): string => {
  if (!phone) return 'Sin celular conectado';
  return Date.now() - phone.last_seen_ms <= ONLINE_MS
    ? `En línea · ${ago(phone.last_seen_ms)}`
    : `Desconectado · última conexión ${ago(phone.last_seen_ms)}`;
};

/** Qué trabajadores tienen un celular conectado, y eliminar los que sobran. */
export function PhoneLinks({ team, stores, onChanged }: Props) {
  const [phones, setPhones] = useState<PhoneLink[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);
  const [transferTo, setTransferTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setPhones(await listPhoneLinks());
    } catch (cause) {
      setMessage(`No se pudo leer la carpeta de Drive: ${String(cause)}`);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // Un celular que ya se registró en la carpeta pero aún no está en la lista.
  useEffect(() => {
    if (phones.some(phone => !team.some(worker => worker.id === phone.worker_id))) void onChanged();
  }, [phones]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = team.filter(worker => worker.is_active);
  if (active.length === 0) return null;

  const remove = async (worker: FieldWorker, storeCount: number) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await deleteFieldWorker(worker.id, storeCount > 0 ? transferTo : null);
      setMessage(
        `${worker.name} ${result.deleted ? 'se eliminó' : 'se dio de baja (tenía jornadas recibidas)'}.`
        + (result.moved_stores ? ` Tiendas traspasadas: ${result.moved_stores}.` : ''),
      );
      setRemoving(null);
    } catch (cause) {
      setMessage(String(cause));
    } finally {
      setBusy(false);
      await onChanged();
      await refresh();
    }
  };

  return (
    <section className="phone-links" aria-label="Celulares">
      <h2>Celulares</h2>
      <p className="phone-links__summary">
        {active.filter(worker => toneOf(phones.find(item => item.worker_id === worker.id)) === 'on').length}
        {' de '}{active.length} en línea
      </p>
      {message && <p role="status">{message}</p>}
      <ul>
        {active.map(worker => {
          const phone = phones.find(item => item.worker_id === worker.id);
          const storeCount = stores.filter(store => store.workerId === worker.id).length;
          const others = active.filter(item => item.id !== worker.id);
          return (
            <li key={worker.id}>
              <div className="phone-links__row">
                <span className="phone-links__who">
                  <strong>{worker.name}</strong> <small>ID {worker.id} · {storeCount} tiendas</small>
                </span>
                <span
                  className={`phone-links__state phone-links__state--${toneOf(phone)}`}
                  title={phone ? new Date(phone.last_seen_ms).toLocaleString('es-CO') : undefined}
                >
                  <i aria-hidden="true" />{status(phone)}
                </span>
                {phone?.location && (
                  <span className="phone-links__summary">
                    Ubicación {ago(phone.location.captured_at_ms)} (±{Math.round(phone.location.accuracy_m)} m)
                  </span>
                )}
                {phone && storeCount === 0 && <span className="phone-links__hint">Sin tiendas asignadas</span>}
                <button
                  type="button"
                  className="workers-button"
                  onClick={() => { setRemoving(removing === worker.id ? null : worker.id); setTransferTo(''); }}
                >
                  {removing === worker.id ? 'Cancelar' : 'Eliminar'}
                </button>
              </div>
              {removing === worker.id && (
                <div className="phone-links__confirm">
                  {storeCount > 0 && (
                    <label>
                      Pasar sus {storeCount} tiendas a{' '}
                      <select value={transferTo} onChange={event => setTransferTo(event.target.value)}>
                        <option value="">Elige…</option>
                        {others.map(item => <option key={item.id} value={item.id}>{item.name} ({item.id})</option>)}
                      </select>
                    </label>
                  )}
                  <button
                    type="button"
                    className="workers-button workers-button--primary"
                    disabled={busy || (storeCount > 0 && !transferTo)}
                    onClick={() => void remove(worker, storeCount)}
                  >
                    Sí, eliminar a {worker.name}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
