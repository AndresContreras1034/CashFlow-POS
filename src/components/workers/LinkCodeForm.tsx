import { useEffect, useRef, useState } from 'react';
import { syncCycle } from '../../services/driveSync.service';
import { LinkNeedsConfirmation, linkFromCode, type LinkResult } from '../../services/relaySync.service';
import { errorMessage } from '../../utils/audit';
import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import './LinkCodeForm.css';

type Options = { confirmOtherRelay?: boolean; confirmOtherWorker?: boolean };

/** Texto para el vendedor cuando el celular quedó vinculado. */
export const linkedText = (result: LinkResult): string => {
  const who = result.workerName ? ` como ${result.workerName}` : '';
  return result.autoApproved
    ? `Listo: este celular quedó vinculado${who}. Tus ventas guardadas se envían ahora.`
    : `Este celular quedó vinculado${who}.`;
};

/**
 * «Pega aquí tu código de vinculación»: el celular se vincula solo con el relé, sin pasar por el PC.
 * Un doble toque no repite el alta (el servicio comparte la misma). Sin internet conserva lo pegado y reintenta al volver la señal.
 */
export function LinkCodeForm({ onLinked, title = 'Pega aquí tu código de vinculación', cta = 'Vincular este celular' }: {
  onLinked?: (result: LinkResult) => void;
  title?: string;
  cta?: string;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ message: string; options: Options } | null>(null);
  const [retryOnline, setRetryOnline] = useState(false);
  const working = useRef(false);

  const submit = async (options: Options = {}) => {
    if (working.current || text.trim() === '') return;
    working.current = true;
    primeFeedback();
    setBusy(true);
    setError(null);
    setNotice(null);
    setConfirm(null);
    setRetryOnline(false);
    try {
      const result = await linkFromCode(text, options);
      setText('');
      setNotice(linkedText(result));
      playFeedback('success');
      // La cola ya guardada sale sola: una vuelta completa envía y baja lo que el PC haya publicado.
      void syncCycle(true).catch(() => undefined);
      onLinked?.(result);
    } catch (cause) {
      if (cause instanceof LinkNeedsConfirmation) {
        playFeedback('error');
        setConfirm({ message: cause.message, options: { ...options, ...(cause.kind === 'other_relay' ? { confirmOtherRelay: true } : { confirmOtherWorker: true }) } });
      } else {
        const message = errorMessage(cause);
        setError(message);
        playFeedback('error');
        // Sin internet (o el relé dormido): lo pegado se conserva y se reintenta al volver la señal.
        setRetryOnline(/sin internet|sin conexión|tardó demasiado|no responde/i.test(message));
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  // Reintento automático al volver la señal, una sola vez por fallo de red.
  useEffect(() => {
    if (!retryOnline) return undefined;
    const retry = () => { void submit(); };
    window.addEventListener('online', retry, { once: true });
    return () => window.removeEventListener('online', retry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryOnline]);

  const paste = async () => {
    setError(null);
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) { setError('El portapapeles está vacío. Copia primero el código que te envió el administrador.'); return; }
      setText(clip);
    } catch {
      setError('No pude leer el portapapeles. Mantén presionado el campo y elige «Pegar».');
    }
  };

  return (
    <div className="link-form">
      <label>
        <span>{title}</span>
        <textarea
          rows={3}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="CFP1.…"
          value={text}
          onChange={event => { setText(event.target.value); setError(null); }}
        />
      </label>
      <div className="link-form__row">
        <button type="button" className="link-form__secondary" disabled={busy} onClick={() => void paste()}>Pegar</button>
        <button type="button" className="link-form__primary" disabled={busy || text.trim() === ''} onClick={() => void submit()}>
          {busy ? 'Vinculando…' : cta}
        </button>
      </div>
      {busy && <p role="status" className="link-form__hint">Conectando con el relé. Si estaba dormido puede tardar hasta 1 minuto; no cierres la app.</p>}
      {error && <p role="alert" className="link-form__error">{error}{retryOnline ? ' Se reintentará solo cuando vuelva la señal.' : ''}</p>}
      {notice && <p role="status" className="link-form__ok">✓ {notice}</p>}
      {confirm && (
        <div role="alertdialog" aria-label="Confirmar" className="link-form__confirm">
          <p>{confirm.message}</p>
          <div className="link-form__row">
            <button type="button" className="link-form__secondary" onClick={() => setConfirm(null)}>No, cancelar</button>
            <button type="button" className="link-form__primary" onClick={() => void submit(confirm.options)}>Sí, continuar</button>
          </div>
        </div>
      )}
    </div>
  );
}
