import { useEffect, useRef, useState, type ReactNode } from 'react';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import { canAskPinReset, consumePinReset } from '../../services/driveSync.service';
import { errorMessage } from '../../utils/audit';
import { ActionButton } from '../ui/ActionButton';
import { playFeedback } from '../../utils/actionFeedback';
import { isMobileApp } from '../../utils/mobileMode';
import { PIN_LENGTH, clearPin, hasPin, pinLockRemaining, savePin, verifyPin } from '../../utils/pin';
import { getWorkerProfile } from '../../utils/workerProfile';
import { parseWorkerSetup } from '../../utils/workerSetupFile';
import './LoginGate.css';

/** Fuera más de este tiempo, se vuelve a pedir el PIN. */
const RELOCK_MS = 5 * 60_000;

const lockMessage = (ms: number) => {
  const seconds = Math.ceil(ms / 1000);
  return `Demasiados intentos. Intenta de nuevo en ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back'];

/**
 * Nada de la app se monta hasta entrar con el PIN. Al volver tras un rato se
 * tapa sin desmontar, para no perder una venta a medias.
 */
export function LoginGate({ children }: { children: ReactNode }) {
  const [entered, setEntered] = useState(() => !isMobileApp());
  const [locked, setLocked] = useState(() => isMobileApp());
  const hiddenAt = useRef<number | null>(null);

  useEffect(() => {
    if (!isMobileApp()) return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt.current = Date.now();
      } else if (hiddenAt.current !== null && Date.now() - hiddenAt.current > RELOCK_MS) {
        setLocked(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  return (
    <>
      {entered && <div style={{ display: locked ? 'none' : 'contents' }}>{children}</div>}
      {locked && <PinScreen onUnlock={() => { setEntered(true); setLocked(false); }} />}
    </>
  );
}

function PinScreen({ onUnlock }: { onUnlock: () => void }) {
  const [creating, setCreating] = useState(() => !hasPin());
  const [first, setFirst] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(() => pinLockRemaining());
  const waiting = remaining > 0;
  const [busy, setBusy] = useState(false);
  const profile = getWorkerProfile();

  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setInterval(() => {
      const left = pinLockRemaining();
      setRemaining(left);
      if (left <= 0) setError(null);
    }, 500);
    return () => window.clearInterval(timer);
  }, [waiting]);

  const complete = async (value: string) => {
    setBusy(true);
    setError(null);
    try {
      if (creating) {
        if (first === null) {
          setFirst(value);
        } else if (first !== value) {
          setFirst(null);
          setError('No coinciden. Escríbelo otra vez.');
        } else {
          await savePin(value);
          onUnlock();
          return;
        }
      } else if (await verifyPin(value)) {
        onUnlock();
        return;
      } else {
        navigator.vibrate?.(120);
        setRemaining(pinLockRemaining());
        setError('PIN incorrecto.');
      }
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setPin('');
    setBusy(false);
  };

  const press = (key: string) => {
    if (busy || waiting) return;
    if (key === 'back') {
      setPin(current => current.slice(0, -1));
      return;
    }
    const next = (pin + key).slice(0, PIN_LENGTH);
    setPin(next);
    if (next.length === PIN_LENGTH) void complete(next).finally(() => { setPin(''); setBusy(false); });
  };

  /* Sin PIN se entra cargando otra vez la configuración del mismo vendedor. */
  const recover = async (file: File | undefined) => {
    if (!file) return;
    try {
      const setup = parseWorkerSetup(file.size === 0 ? '' : await file.text());
      if (setup.worker.id !== profile.id) throw new Error('Esa configuración es de otro vendedor.');
      restart();
      playFeedback('success');
    } catch (cause) {
      setError(errorMessage(cause));
      playFeedback('error');
    }
  };

  const restart = () => {
    clearPin();
    setCreating(true);
    setFirst(null);
    setRemaining(0);
    setError(null);
  };

  const askAdmin = async (): Promise<string | { message: string; failed: boolean }> => {
    setBusy(true);
    setError(null);
    let outcome: string | { message: string; failed: boolean };
    try {
      if (await consumePinReset()) {
        restart();
        // El botón desaparece al reiniciar: el sonido se da aquí.
        playFeedback('success');
        outcome = 'El administrador lo autorizó: crea tu nuevo PIN.';
      } else {
        const message = 'El administrador todavía no lo ha autorizado.';
        setError(message);
        outcome = { message, failed: true };
      }
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      outcome = { message, failed: true };
    }
    setBusy(false);
    return outcome;
  };

  const title = !creating ? `Hola, ${profile.name}` : first === null ? 'Crea tu PIN' : 'Repite tu PIN';

  return (
    <main className="login-gate">
      <img src={brandLogo} alt="Mundo de Sabores" />
      <h1>{title}</h1>
      <p>{creating ? 'Cuatro números que solo tú sepas.' : 'Escribe tu PIN para entrar.'}</p>
      <div className="login-gate__dots" role="status" aria-label={`${pin.length} de ${PIN_LENGTH} números`}>
        {Array.from({ length: PIN_LENGTH }, (_, index) => <i key={index} className={index < pin.length ? 'is-on' : ''} />)}
      </div>
      <p className="login-gate__error" role="alert">{waiting ? lockMessage(remaining) : error}</p>
      <div className="login-gate__pad">
        {KEYS.map(key => key === '' ? <span key="empty" /> : (
          <button key={key} type="button" onClick={() => press(key)} disabled={busy || waiting} aria-label={key === 'back' ? 'Borrar' : key}>
            {key === 'back' ? (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M9 5h11v14H9l-6-7zM12 9l5 6M17 9l-5 6" />
              </svg>
            ) : key}
          </button>
        ))}
      </div>
      {!creating && canAskPinReset() && (
        <ActionButton
          className="login-gate__forgot"
          disabled={busy}
          inlineMessage={false}
          label="Olvidé mi PIN: ya lo autorizó el administrador"
          pendingLabel="Preguntando al administrador…"
          onAction={askAdmin}
        />
      )}
      {!creating && (
        <label className="login-gate__forgot">
          Olvidé mi PIN: cargar mi configuración
          <input
            type="file"
            accept=".json,application/json"
            onChange={event => {
              void recover(event.currentTarget.files?.[0]);
              event.currentTarget.value = '';
            }}
          />
        </label>
      )}
    </main>
  );
}
