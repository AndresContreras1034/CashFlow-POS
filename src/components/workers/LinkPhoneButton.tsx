import { useState } from 'react';
import { Modal } from '../ui/Modal';
import { createInvitation, type CreatedInvitation } from '../../services/relay.service';
import { openExternal } from '../../utils/openExternal';
import { errorMessage } from '../../utils/audit';

/** «Vincular celular» desde la ficha: un código para pegar en el celular, sin entrar a ajustes técnicos. */
export function LinkPhoneButton({ workerId, workerName }: { workerId: string; workerName: string }) {
  const [invitation, setInvitation] = useState<CreatedInvitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const create = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setInvitation(await createInvitation(workerId));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invitation!.linkCode);
      setCopied(true);
    } catch {
      setError('No se pudo copiar solo: selecciona el código y cópialo con Ctrl+C.');
    }
  };

  return (
    <>
      <button type="button" className="workers-button" disabled={busy} onClick={() => void create()}>
        {busy ? 'Creando…' : 'Vincular celular'}
      </button>
      {error && !invitation && <p className="team-phone__hint" role="alert">{error}</p>}
      {invitation && (
        <Modal title={`Vincular el celular de ${workerName}`} onClose={() => setInvitation(null)} width={520}>
          <p>Envía este mensaje al vendedor. En su celular lo pega en la primera pantalla y toca «Vincular este celular».</p>
          <textarea className="form-input" readOnly rows={4} aria-label="Código de vinculación" value={invitation.linkCode}
            onFocus={event => event.currentTarget.select()} style={{ width: '100%' }} />
          {error && <p role="alert">{error}</p>}
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button type="button" className="btn btn-primary" onClick={() => void copy()}>{copied ? 'Copiado' : 'Copiar'}</button>
            <button type="button" className="btn" onClick={() => void openExternal(`https://wa.me/?text=${encodeURIComponent(invitation.linkCode)}`)
              .then(result => { if (!result.ok) setError(result.error); })}>
              Enviar por WhatsApp
            </button>
          </div>
          <p><small>Quien tenga este código puede vincular un celular: envíalo solo al vendedor.</small></p>
        </Modal>
      )}
    </>
  );
}
