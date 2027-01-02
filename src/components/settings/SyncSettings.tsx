import { useCallback, useEffect, useState } from 'react';
import type { ToastData } from '../ui/Toast';
import { runIfConfirmed } from '../../utils/confirm';
import { listFieldWorkers, type FieldWorker } from '../../services/fieldTeam.service';
import {
  clearRelay, createInvitation, DEFAULT_RELAY_URL, describeExpiry, describeInvitationExpiry, describeQuota,
  dismissJoinedPhones, dismissRelayEpochAlert, enrollRelay, getRelayPhones, getRelayStatus, issueRelayCode,
  listInvitations, minutesLeft, revokeInvitation, revokeRelayPhone, rotateRelayKeys, saveRelayUrl, setTransportMode,
  sortAlerts, testRelay, TRANSPORT_LABELS, validateRelayUrl,
  type CreatedInvitation, type IssuedCode, type RelayInvitation, type RelayPhone, type RelayStatus, type TransportMode,
} from '../../services/relay.service';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { getDriveStatus, isDriveActive, pendingDriveFiles, publishDriveNow, scanDriveNow, describePublish, type DriveStatus } from '../../services/driveSync.service';
import { plainSyncError, useSyncAdvanced } from '../../utils/syncAdvanced';
import './SyncSettings.css';

interface Props {
  onToast: (message: string, type: ToastData['type']) => void;
}

const text = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' }) : '—');

/** Botón del relé: deshabilitado y con animación mientras trabaja ESA acción; el resultado sale arriba. */
function BusyButton({ busy, name, idle, pending, className = 'btn', disabled, onClick }: {
  busy: string | null; name: string; idle: string; pending: string; className?: string; disabled?: boolean; onClick: () => void;
}) {
  const mine = busy === name;
  return (
    <button type="button" className={`${className} action-btn`} disabled={disabled || busy !== null} aria-busy={mine} onClick={onClick}>
      {mine && <ActionSpinner />}
      <span>{mine ? pending : idle}</span>
    </button>
  );
}

const MODES: { id: TransportMode; hint: string }[] = [
  { id: 'both', hint: 'Se reciben jornadas por los dos medios y, si una llega por ambos, no se duplica. Es lo que queda al registrar este PC en el relé.' },
  { id: 'drive', hint: 'Los celulares dejan sus jornadas en Google Drive. Es lo de siempre y lo que rige mientras no registres el relé.' },
  { id: 'relay', hint: 'Los celulares usan solo el relé en internet. Drive no se toca.' },
];

/**
 * Ajustes → Sincronización. Vive dentro del <form> de Ajustes: todos los botones son
 * `type="button"`. Las claves del PC nunca llegan aquí; el código de arranque se escribe solo la
 * primera vez, no se guarda y se borra del campo al terminar.
 */
export function SyncSettings({ onToast }: Props) {
  const { advanced, onTitleClick } = useSyncAdvanced();
  const [drive, setDrive] = useState<DriveStatus | null>(null);
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [phones, setPhones] = useState<RelayPhone[]>([]);
  const [phonesFailed, setPhonesFailed] = useState(false);
  const [invitationsFailed, setInvitationsFailed] = useState(false);
  const [readRound, setReadRound] = useState(0);
  const [url, setUrl] = useState(DEFAULT_RELAY_URL);
  const [workers, setWorkers] = useState<FieldWorker[]>([]);
  const [workerId, setWorkerId] = useState('');
  const [invitation, setInvitation] = useState<CreatedInvitation | null>(null);
  const [invitations, setInvitations] = useState<RelayInvitation[]>([]);
  const [copied, setCopied] = useState(false);
  const [bootstrap, setBootstrap] = useState('');
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const act = useAction();

  const refresh = useCallback(async () => {
    try {
      const next = await getRelayStatus();
      setStatus(next);
      // Mientras el administrador no haya cambiado la dirección, se muestra la guardada (o la del negocio).
      setUrl(current => (current === '' || current === DEFAULT_RELAY_URL ? next.url ?? next.defaultUrl ?? DEFAULT_RELAY_URL : current));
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

  // Vista del tendero: estado y pendientes (la vista avanzada no los necesita).
  useEffect(() => {
    if (advanced) return;
    void getDriveStatus().then(setDrive).catch(() => undefined);
  }, [advanced]);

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
    void getRelayPhones().then(list => { setPhones(list); setPhonesFailed(false); }).catch(() => setPhonesFailed(true));
  }, [status?.enrolled, status?.deviceId, readRound]);

  useEffect(() => {
    if (!status?.enrolled) {
      setInvitations([]);
      return;
    }
    void listFieldWorkers().then(list => {
      const active = list.filter(worker => worker.is_active);
      setWorkers(active);
      setWorkerId(current => current || active[0]?.id || '');
    }).catch(() => undefined);
    void listInvitations().then(list => { setInvitations(list); setInvitationsFailed(false); }).catch(() => setInvitationsFailed(true));
  }, [status?.enrolled, status?.deviceId, readRound]);

  /** Una acción del relé: mientras corre, todo queda deshabilitado; al terminar dice qué pasó (y suena). */
  const run = async (name: string, action: () => Promise<string | void>, failure = 'No se pudo completar') => {
    setBusy(name);
    setProblem(null);
    setNotice(null);
    try {
      await act.run(action, { errorPrefix: failure });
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
    await refresh();
    return result.message;
  }, 'No se pudo probar la conexión');

  const saveUrl = () => run('url', async () => {
    const check = validateRelayUrl(effectiveUrl);
    if (check) throw new Error(check);
    setStatus(await saveRelayUrl(effectiveUrl));
    onToast('Dirección del relé guardada', 'success');
    return 'Dirección del relé guardada';
  }, 'No se pudo guardar la dirección');

  const enroll = () => run('enroll', async () => {
    const check = validateRelayUrl(effectiveUrl);
    if (check) throw new Error(check);
    // Puede tardar hasta ~1,5 min si el relé estaba dormido (arranque en frío).
    setNotice('Conectando con el relé… si estaba dormido puede tardar hasta un minuto y medio.');
    try {
      setStatus(await enrollRelay(effectiveUrl, bootstrap));
      onToast('Este PC quedó registrado en el relé. Quita el código de arranque de las variables del servidor.', 'success');
      return 'Este PC quedó registrado en el relé';
    } finally {
      setBootstrap('');
      setNotice(null);
    }
  }, 'No se pudo registrar este PC');

  const changeMode = (mode: TransportMode) => run('mode', async () => {
    setStatus(await setTransportMode(mode));
    onToast(`Transporte: ${TRANSPORT_LABELS[mode]}`, 'success');
    return `Transporte: ${TRANSPORT_LABELS[mode]}`;
  }, 'No se pudo cambiar el transporte');

  const newCode = () => run('code', async () => {
    const code = await issueRelayCode(label.trim() || null, 600);
    setIssued(code);
    setNow(new Date());
    setLabel('');
    return 'Código de celular generado (un solo uso)';
  }, 'No se pudo generar el código');

  const newInvitation = () => run('invitation', async () => {
    if (!workerId) throw new Error('Elige el trabajador al que le vas a vincular el celular.');
    setInvitation(await createInvitation(workerId));
    setCopied(false);
    setInvitations(await listInvitations());
    setNow(new Date());
    return 'Código de vinculación creado';
  }, 'No se pudo crear el código');

  const copyInvitation = async () => {
    if (!invitation) return;
    try {
      await navigator.clipboard.writeText(invitation.linkCode);
      setCopied(true);
    } catch {
      setProblem('No se pudo copiar solo: selecciona el código y cópialo con Ctrl+C.');
    }
  };

  const cancelInvitation = (item: RelayInvitation) => runIfConfirmed(
    `¿Revocar el código de vinculación de «${item.workerName ?? item.workerId ?? 'este trabajador'}»? Dejará de servir para vincular celulares nuevos. Los celulares que ya se vincularon con él siguen funcionando.`,
    () => run('revoke-invitation', async () => {
      setInvitations(await revokeInvitation(item.id));
      if (invitation?.id === item.id) setInvitation(null);
      onToast('Código de vinculación revocado', 'success');
      return 'Código de vinculación revocado';
    }, 'No se pudo revocar el código'),
  );

  const revoke = (phone: RelayPhone) => runIfConfirmed(
    `¿Revocar el celular «${phone.name}»? Dejará de poder enviar y recibir. Sus jornadas ya guardadas en el relé siguen disponibles. Para reactivarlo, usa «Crear código de vinculación» y que el celular repita el alta con la misma clave.`,
    () => run('revoke', async () => {
      setPhones(await revokeRelayPhone(phone.deviceId));
      onToast(`Celular «${phone.name}» revocado`, 'success');
      return `Celular «${phone.name}» revocado`;
    }, 'No se pudo revocar el celular'),
  );

  const rotate = () => runIfConfirmed(
    'Se generan claves nuevas para este PC. Los celulares deben volver a consultar la clave de cifrado del PC (lo hacen solos). ¿Continuar?',
    () => run('rotate', async () => {
      setStatus(await rotateRelayKeys());
      onToast('Claves del PC rotadas', 'success');
      return 'Claves del PC rotadas';
    }, 'No se pudo rotar las claves'),
  );

  const remove = () => runIfConfirmed(
    'Se quita la conexión con el relé y se borra la clave de este PC. Volverás a Google Drive. Para usar el relé otra vez tendrás que registrar el PC de nuevo. ¿Continuar?',
    () => run('clear', async () => {
      setStatus(await clearRelay());
      setPhones([]);
      setIssued(null);
      setUrl('');
      return 'Relé quitado: se vuelve a Google Drive';
    }, 'No se pudo quitar el relé'),
  );

  const dismissEpoch = () => run('epoch', async () => { setStatus(await dismissRelayEpochAlert()); return 'Aviso atendido'; });
  const dismissJoined = () => run('joined', async () => { setStatus(await dismissJoinedPhones()); return 'Aviso atendido'; });

  const syncNow = () => run('sync', async () => {
    const report = await publishDriveNow();
    const next = await scanDriveNow();
    setDrive(next);
    await refresh();
    const waiting = pendingDriveFiles(next);
    return `${describePublish(report)} ${waiting > 0 ? `Hay ${waiting} jornada(s) nueva(s) en Trabajadores.` : 'Sin jornadas nuevas de los celulares.'}`;
  }, 'No se pudo sincronizar');

  const alerts = status ? sortAlerts(status.alerts) : [];
  const expiry = status ? describeExpiry(status, now) : null;
  const remaining = issued ? minutesLeft(issued, now) : 0;

  const alertList = alerts.length > 0 && (
    <ul className="sync-alerts" aria-label="Alertas del relé">
      {alerts.map(alert => (
        <li key={alert.code} className={`sync-alert sync-alert--${alert.level}`} role={alert.level === 'critical' ? 'alert' : 'status'}>
          <strong>{alert.title || (alert.level === 'critical' ? 'Atención' : 'Aviso')}</strong>
          <span>{alert.message}</span>
          {alert.code === 'phone_joined' && (
            <BusyButton busy={busy} name="joined" idle="Entendido" pending="Guardando…" onClick={() => void dismissJoined()} />
          )}
          {alert.code === 'epoch_changed' && (
            <BusyButton busy={busy} name="epoch" idle="Entendido" pending="Guardando…" onClick={() => void dismissEpoch()} />
          )}
        </li>
      ))}
    </ul>
  );

  if (!advanced) {
    const configured = isDriveActive(drive) || status?.enrolled === true;
    const failure = status?.lastError ?? drive?.lastError ?? drive?.lastPublishError;
    const pending = pendingDriveFiles(drive);
    return (
      <section className="settings-section sync-settings" aria-label="Sincronización con los celulares">
        <h2 className="settings-section-title" onClick={onTitleClick}>Sincronización</h2>
        <p className="settings-hint">
          {configured
            ? 'La sincronización con los celulares está activa.'
            : 'La sincronización con los celulares todavía no está configurada. Llama a quien te instaló el programa.'}
        </p>
        <p className="settings-hint">Jornadas pendientes por traer: {pending}{pending > 0 ? ' (se traen en Trabajadores)' : ''}</p>
        <ActionStatus state={act.state} message={act.message} banner />
        {alertList}
        {failure && <p className="sync-field-error" role="alert">{plainSyncError(failure)}</p>}
        <div className="sync-row">
          <BusyButton busy={busy} name="sync" idle="Sincronizar ahora" pending="Sincronizando…" className="btn btn-primary" disabled={!configured} onClick={() => void syncNow()} />
        </div>
      </section>
    );
  }

  return (
    <section className="settings-section sync-settings" aria-label="Sincronización con los celulares">
      <h2 className="settings-section-title">Sincronización</h2>
      <p className="settings-hint">
        Elige por dónde viajan las jornadas y la configuración entre los celulares y este PC. Mientras no registres el
        relé sigue todo como siempre, con Google Drive; al registrarlo, se usan los dos medios a la vez.
      </p>

      <ActionStatus state={act.state} message={act.message} banner />

      {alertList}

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
              <strong>{TRANSPORT_LABELS[mode.id]}{mode.id === 'both' ? ' (recomendado)' : ''}</strong>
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
          placeholder={DEFAULT_RELAY_URL}
          value={url}
          onChange={event => setUrl(event.target.value)}
        />
        {urlProblem && <span className="sync-field-error" role="alert">{urlProblem}</span>}
        <span className="settings-hint">Solo https. Sin barra al final.</span>
      </div>
      <div className="sync-row">
        <BusyButton busy={busy} name="test" idle="Probar conexión" pending="Probando…" disabled={!effectiveUrl} onClick={() => void test()} />
        <BusyButton busy={busy} name="url" idle="Guardar dirección" pending="Guardando…" disabled={!effectiveUrl || (status?.url ?? '') === effectiveUrl} onClick={() => void saveUrl()} />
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
              placeholder="Déjalo vacío si el relé está abierto para el primer PC"
              value={bootstrap}
              onChange={event => setBootstrap(event.target.value)}
            />
            <BusyButton busy={busy} name="enroll" idle="Registrar este PC" pending="Registrando…" className="btn btn-primary" disabled={!effectiveUrl} onClick={() => void enroll()} />
          </div>
          <span className="settings-hint">
            Solo se usa esta vez y no se guarda. Si el relé está configurado para registrar al primer PC sin clave, déjalo vacío
            y pulsa «Registrar este PC». Si ya hay un PC registrado en el relé, hace falta el código de arranque.
          </span>
        </div>
      )}

      {status?.enrolled && (
        <>
          <dl className="sync-facts">
            <div><dt>Este PC</dt><dd>Registrado ({status.deviceId?.slice(0, 8)}…)</dd></div>
            {status.fingerprint && (
              <div><dt>Huella del relé</dt><dd><code>{status.fingerprint}</code> · compárala con la del relé: si no es tu PC, avisa a soporte.</dd></div>
            )}
            <div><dt>Última respuesta del relé</dt><dd>{when(status.lastOkAt)}</dd></div>
            <div><dt>Sondeos de hoy</dt><dd>{describeQuota(status)}</dd></div>
            <div><dt>Base del relé</dt><dd>{status.storeKind === 'memory' ? 'En memoria (se olvida al reiniciar)' : status.storeKind ?? '—'}{expiry ? ` · ${expiry}` : ''}</dd></div>
          </dl>
          {status.lastError && <p className="sync-field-error">{status.lastError}</p>}

          <h3 className="sync-subtitle">Vincular un celular con un código</h3>
          <p className="settings-hint">
            Crea un código para el trabajador y pégalo en su celular. El celular queda vinculado solo, aunque este PC esté
            apagado: no hay que aceptar nada. Sirve hasta para 3 celulares del mismo trabajador y, si el relé está configurado así, no caduca (puedes revocarlo cuando quieras; si no, dura 7 días).
          </p>
          <div className="settings-inline-field">
            <select
              className="form-input"
              aria-label="Trabajador del código de vinculación"
              value={workerId}
              onChange={event => setWorkerId(event.target.value)}
            >
              {workers.length === 0 && <option value="">Aún no hay trabajadores activos</option>}
              {workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}
            </select>
            <BusyButton busy={busy} name="invitation" idle="Crear código de vinculación" pending="Creando…" className="btn btn-primary" disabled={!workerId} onClick={() => void newInvitation()} />
          </div>
          {invitation && (
            <div className="sync-code sync-link" role="status">
              <strong>Código de vinculación de {invitation.workerName}</strong>
              <textarea className="form-input sync-link-value" readOnly rows={3} aria-label="Código de vinculación" value={invitation.linkCode} onFocus={event => event.currentTarget.select()} />
              <div className="sync-row">
                <button type="button" className="btn btn-primary" onClick={() => void copyInvitation()}>{copied ? 'Copiado' : 'Copiar código'}</button>
                <button type="button" className="btn" onClick={() => setInvitation(null)}>Ocultar</button>
              </div>
              <small>
                {describeInvitationExpiry(invitation.expiresAt, now, invitation.noExpiry)} · hasta {invitation.maxUses} celular(es). En el celular: Ajustes →
                Vincular con código → pegar. Envíaselo por un medio privado (WhatsApp directo): quien lo tenga puede vincular un celular.
                No se vuelve a mostrar; si lo pierdes, revócalo y crea otro.
              </small>
            </div>
          )}
          {invitationsFailed && (
            <p className="settings-hint" role="status">
              No se pudieron leer los códigos vigentes: puede haber alguno activo que no se ve aquí.{' '}
              <button type="button" className="btn" onClick={() => setReadRound(round => round + 1)}>Reintentar</button>
            </p>
          )}
          {invitations.length > 0 && (
            <ul className="sync-phones" aria-label="Códigos de vinculación vigentes">
              {invitations.map(item => (
                <li key={item.id}>
                  <div>
                    <strong>{item.workerName ?? item.workerId ?? 'Sin trabajador'}</strong>
                    <small>{describeInvitationExpiry(item.expiresAt, now, item.noExpiry)} · usado {item.uses} de {item.maxUses}{item.codeMasked ? ` · ${item.codeMasked}` : ''}</small>
                  </div>
                  <BusyButton busy={busy} name="revoke-invitation" idle="Revocar" pending="Revocando…" onClick={() => void cancelInvitation(item)} />
                </li>
              ))}
            </ul>
          )}

          <h3 className="sync-subtitle">Celulares</h3>
          <div className="settings-inline-field">
            <input
              className="form-input"
              type="text"
              maxLength={60}
              placeholder="Nombre del vendedor (opcional)"
              aria-label="Nombre para el código corto"
              value={label}
              onChange={event => setLabel(event.target.value)}
            />
            <BusyButton busy={busy} name="code" idle="Código corto de un solo uso (avanzado)" pending="Generando…" className="btn btn-primary" onClick={() => void newCode()} />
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
          {phonesFailed ? (
            <p className="settings-hint" role="status">
              No se pudo leer qué celulares están vinculados.{' '}
              <button type="button" className="btn" onClick={() => setReadRound(round => round + 1)}>Reintentar</button>
            </p>
          ) : phones.length === 0 ? (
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
                    <BusyButton busy={busy} name="revoke" idle="Revocar" pending="Revocando…" onClick={() => void revoke(phone)} />
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="sync-row">
            <BusyButton busy={busy} name="rotate" idle="Rotar claves del PC" pending="Rotando…" onClick={() => void rotate()} />
            <BusyButton busy={busy} name="clear" idle="Quitar el relé" pending="Quitando…" onClick={() => void remove()} />
          </div>
        </>
      )}

      {notice && <p className="settings-notice" role="status">{notice}</p>}
      {problem && <p className="reports-error" role="alert">{problem}</p>}
    </section>
  );
}
