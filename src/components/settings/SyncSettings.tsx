import { useCallback, useEffect, useState } from 'react';
import type { ToastData } from '../ui/Toast';
import { runIfConfirmed } from '../../utils/confirm';
import {
  clearRelay, describeExpiry, describeQuota, dismissRelayEpochAlert, enrollRelay, getRelayPhones, getRelayStatus,
  issueRelayCode, minutesLeft, revokeRelayPhone, rotateRelayKeys, saveRelayUrl, setTransportMode, sortAlerts,
  testRelay, TRANSPORT_LABELS, validateRelayUrl,
  type IssuedCode, type RelayPhone, type RelayStatus, type TransportMode,
} from '../../services/relay.service';
import './SyncSettings.css';

interface Props {
  onToast: (message: string, type: ToastData['type']) => void;
}

const text = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }) : '—');

const MODES: { id: TransportMode; hint: string }[] = [
  { id: 'drive', hint: 'Los celulares dejan sus jornadas en Google Drive. Es lo de siempre.' },
  { id: 'relay', hint: 'Los celulares usan el relé en internet. Drive no se toca.' },
  { id: 'both', hint: 'Se reciben jornadas por los dos medios; si una llega por ambos, no se duplica.' },
];

/**
 * Ajustes → Sincronización. Vive dentro del <form> de Ajustes: todos los botones son
 * `type="button"`. Las claves del PC nunca llegan aquí; el código de arranque se escribe solo la
 * primera vez, no se guarda y se borra del campo al terminar.
 */
export function SyncSettings({ onToast }: Props) {
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [phones, setPhones] = useState<RelayPhone[]>([]);
  const [url, setUrl] = useState('');
  const [bootstrap, setBootstrap] = useState('');
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await getRelayStatus();
      setStatus(next);
      setUrl(current => (current === '' ? next.url ?? '' : current));
    } catch (cause) {
      setProblem(text(cause));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      setNow(new Date());
      void refresh();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (!issued) return;
    const timer = window.setInterval(() => setNow(new Date()), 5_000);
    return () => window.clearInterval(timer);
  }, [issued]);

  useEffect(() => {
    if (!status?.enrolled) {
      setPhones([]);
      return;
    }
    void getRelayPhones().then(setPhones).catch(() => undefined);
  }, [status?.enrolled, status?.deviceId]);

  const run = async (name: string, action: () => Promise<void>) => {
    setBusy(name);
    setProblem(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setProblem(text(cause));
    } finally {
      setBusy(null);
    }
  };

  const urlProblem = url.trim() === '' ? null : validateRelayUrl(url);
  const effectiveUrl = (url.trim() || status?.url) ?? '';

  const test = () => run('test', async () => {
    const check = validateRelayUrl(effectiveUrl);
    if (check) throw new Error(check);
    const result = await testRelay(effectiveUrl);
    setNotice(result.message);
    await refresh();
  });

  const saveUrl = () => run('url', async () => {
    const check = validateRelayUrl(effectiveUrl);
    if (check) throw new Error(check);
    setStatus(await saveRelayUrl(effectiveUrl));
    onToast('Dirección del relé guardada', 'success');
  });

  const enroll = () => run('enroll', async () => {
    const check = validateRelayUrl(effectiveUrl);
    if (check) throw new Error(check);
    // Puede tardar hasta ~1,5 min si el relé estaba dormido (arranque en frío).
    setNotice('Conectando con el relé… si estaba dormido puede tardar hasta un minuto y medio.');
    try {
      setStatus(await enrollRelay(effectiveUrl, bootstrap));
      onToast('Este PC quedó registrado en el relé. Quita el código de arranque de las variables del servidor.', 'success');
    } finally {
      setBootstrap('');
    }
  });

  const changeMode = (mode: TransportMode) => run('mode', async () => {
    setStatus(await setTransportMode(mode));
    onToast(`Transporte: ${TRANSPORT_LABELS[mode]}`, 'success');
  });

  const newCode = () => run('code', async () => {
    const code = await issueRelayCode(label.trim() || null, 600);
    setIssued(code);
    setNow(new Date());
    setLabel('');
  });

  const revoke = (phone: RelayPhone) => runIfConfirmed(
    `¿Revocar el celular «${phone.name}»? Dejará de poder enviar y recibir. Sus jornadas ya guardadas en el relé siguen disponibles. Para reactivarlo, usa «Nuevo código de celular» y que el celular repita el alta con la misma clave.`,
    () => run('revoke', async () => {
      setPhones(await revokeRelayPhone(phone.deviceId));
      onToast(`Celular «${phone.name}» revocado`, 'success');
    }),
  );

  const rotate = () => runIfConfirmed(
    'Se generan claves nuevas para este PC. Los celulares deben volver a consultar la clave de cifrado del PC (lo hacen solos). ¿Continuar?',
    () => run('rotate', async () => {
      setStatus(await rotateRelayKeys());
      onToast('Claves del PC rotadas', 'success');
    }),
  );

  const remove = () => runIfConfirmed(
    'Se quita la conexión con el relé y se borra la clave de este PC. Volverás a Google Drive. Para usar el relé otra vez tendrás que registrar el PC de nuevo. ¿Continuar?',
    () => run('clear', async () => {
      setStatus(await clearRelay());
      setPhones([]);
      setIssued(null);
      setUrl('');
    }),
  );

  const dismissEpoch = () => run('epoch', async () => setStatus(await dismissRelayEpochAlert()));

  const alerts = status ? sortAlerts(status.alerts) : [];
  const expiry = status ? describeExpiry(status, now) : null;
  const remaining = issued ? minutesLeft(issued, now) : 0;

  return (
    <section className="settings-section sync-settings" aria-label="Sincronización con los celulares">
      <h2 className="settings-section-title">Sincronización</h2>
      <p className="settings-hint">
        Elige por dónde viajan las jornadas y la configuración entre los celulares y este PC. Google Drive sigue siendo
        lo predeterminado: no cambia nada hasta que elijas otra cosa.
      </p>

      {alerts.length > 0 && (
        <ul className="sync-alerts" aria-label="Alertas del relé">
          {alerts.map(alert => (
            <li key={alert.code} className={`sync-alert sync-alert--${alert.level}`} role={alert.level === 'critical' ? 'alert' : 'status'}>
              <strong>{alert.level === 'critical' ? 'Atención' : 'Aviso'}</strong>
              <span>{alert.message}</span>
              {alert.code === 'epoch_changed' && (
                <button type="button" className="btn" disabled={busy !== null} onClick={() => void dismissEpoch()}>Entendido</button>
              )}
            </li>
          ))}
        </ul>
      )}

      <fieldset className="sync-modes" disabled={busy !== null}>
        <legend>Transporte</legend>
        {MODES.map(mode => (
          <label key={mode.id} className="sync-mode">
            <input
              type="radio"
              name="transport-mode"
              checked={(status?.mode ?? 'drive') === mode.id}
              onChange={() => void changeMode(mode.id)}
            />
            <span>
              <strong>{TRANSPORT_LABELS[mode.id]}{mode.id === 'drive' ? ' (predeterminado)' : ''}</strong>
              <small>{mode.hint}</small>
            </span>
          </label>
        ))}
        <small className="settings-hint">
          Con el relé o ambos hace falta registrar este PC más abajo. Para Drive, la conexión se configura en Trabajadores.
        </small>
      </fieldset>

      <div className="form-field">
        <label className="form-label" htmlFor="relay-url">Dirección del relé</label>
        <input
          id="relay-url"
          className="form-input"
          type="url"
          autoComplete="off"
          placeholder="https://mi-rele.onrender.com"
          value={url}
          onChange={event => setUrl(event.target.value)}
        />
        {urlProblem && <span className="sync-field-error" role="alert">{urlProblem}</span>}
        <span className="settings-hint">Solo https. Sin barra al final.</span>
      </div>
      <div className="sync-row">
        <button type="button" className="btn" disabled={busy !== null || !effectiveUrl} onClick={() => void test()}>
          {busy === 'test' ? 'Probando…' : 'Probar conexión'}
        </button>
        <button type="button" className="btn" disabled={busy !== null || !effectiveUrl || (status?.url ?? '') === effectiveUrl} onClick={() => void saveUrl()}>
          Guardar dirección
        </button>
      </div>

      {status && !status.enrolled && (
        <div className="form-field">
          <label className="form-label" htmlFor="relay-bootstrap">Código de arranque del relé</label>
          <div className="settings-inline-field">
            <input
              id="relay-bootstrap"
              className="form-input"
              type="password"
              autoComplete="off"
              placeholder="El que pusiste en OFFICE_BOOTSTRAP_CODE"
              value={bootstrap}
              onChange={event => setBootstrap(event.target.value)}
            />
            <button type="button" className="btn btn-primary" disabled={busy !== null || bootstrap.trim() === '' || !effectiveUrl} onClick={() => void enroll()}>
              {busy === 'enroll' ? 'Registrando…' : 'Registrar este PC'}
            </button>
          </div>
          <span className="settings-hint">
            Solo se usa esta vez y no se guarda. Cuando termine, borra esa variable en el servidor del relé.
          </span>
        </div>
      )}

      {status?.enrolled && (
        <>
          <dl className="sync-facts">
            <div><dt>Este PC</dt><dd>Registrado ({status.deviceId?.slice(0, 8)}…)</dd></div>
            <div><dt>Última respuesta del relé</dt><dd>{when(status.lastOkAt)}</dd></div>
            <div><dt>Sondeos de hoy</dt><dd>{describeQuota(status)}</dd></div>
            <div><dt>Base del relé</dt><dd>{status.storeKind === 'memory' ? 'En memoria (se olvida al reiniciar)' : status.storeKind ?? '—'}{expiry ? ` · ${expiry}` : ''}</dd></div>
          </dl>
          {status.lastError && <p className="sync-field-error">{status.lastError}</p>}

          <h3 className="sync-subtitle">Celulares</h3>
          <div className="settings-inline-field">
            <input
              className="form-input"
              type="text"
              maxLength={60}
              placeholder="Nombre del vendedor (opcional)"
              aria-label="Nombre para el código de alta"
              value={label}
              onChange={event => setLabel(event.target.value)}
            />
            <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void newCode()}>
              Nuevo código de celular
            </button>
          </div>
          {issued && (
            <div className="sync-code" role="status">
              <span className="sync-code-value">{issued.code}</span>
              <small>
                {remaining > 0 ? `Un solo uso. Caduca en ${remaining} min.` : 'Este código ya caducó; genera otro.'}{' '}
                Escríbelo en el celular ahora: no se vuelve a mostrar.
              </small>
              <button type="button" className="btn" onClick={() => setIssued(null)}>Ocultar</button>
            </div>
          )}
          {phones.length === 0 ? (
            <p className="settings-hint">Todavía no hay celulares registrados en el relé.</p>
          ) : (
            <ul className="sync-phones">
              {phones.map(phone => (
                <li key={phone.deviceId}>
                  <div>
                    <strong>{phone.name}</strong>
                    <small>
                      {phone.workerRef ? `Vendedor: ${phone.workerRef}` : 'Sin vendedor asignado: no recibirá agenda ni configuración'}
                      {phone.encrypted ? ' · cifrado' : ''}
                      {phone.status === 'revoked' ? ' · revocado (para reactivar: nuevo código)' : ''}
                    </small>
                  </div>
                  {phone.status === 'active' && (
                    <button type="button" className="btn" disabled={busy !== null} onClick={() => void revoke(phone)}>Revocar</button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="sync-row">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => void rotate()}>Rotar claves del PC</button>
            <button type="button" className="btn" disabled={busy !== null} onClick={() => void remove()}>Quitar el relé</button>
          </div>
        </>
      )}

      {notice && <p className="settings-notice" role="status">{notice}</p>}
      {problem && <p className="reports-error" role="alert">{problem}</p>}
    </section>
  );
}
