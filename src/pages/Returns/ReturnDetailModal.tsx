import { useEffect, useState } from 'react';
import { ActionSpinner, ActionStatus } from '../../components/ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { Modal } from '../../components/ui/Modal';
import { Skeleton } from '../../components/ui/Skeleton';
import { getSaleReturn, voidSaleReturn } from '../../services/returns.service';
import type { ReturnDetail } from '../../types/returns';
import { errorMessage } from '../../utils/audit';
import { formatAttributes, formatDate, formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { DESTINATION_LABELS, REASON_LABELS, STATUS_LABELS, deliveryLabel } from '../../utils/returns';

interface Props {
  id: number;
  onClose: () => void;
  onChanged: () => void;
}

export function ReturnDetailModal({ id, onClose, onChanged }: Props) {
  const [detail, setDetail] = useState<ReturnDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const voidAct = useAction();

  useEffect(() => {
    let alive = true;
    getSaleReturn(id)
      .then(result => { if (alive) setDetail(result); })
      .catch(cause => { if (alive) setError(errorMessage(cause)); });
    return () => { alive = false; };
  }, [id]);

  const confirmVoid = async () => {
    setBusy(true);
    setError(null);
    try {
      await voidAct.run(async () => {
        setDetail(await voidSaleReturn(id, { reason: reason.trim(), ...actorField('performed_by') }));
        setVoiding(false);
        onChanged();
        return `Devolución #${id} anulada`;
      }, { errorPrefix: 'No se pudo anular la devolución' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Devolución #${id}`} onClose={onClose} width={720}>
      <div className="returns-form">
        {error && <div className="returns-error" role="alert">{error}</div>}
        <ActionStatus state={voidAct.state} message={voidAct.message} banner />
        {!detail && !error && <Skeleton rows={4} label="Cargando devolución…" />}
        {detail && (
          <>
            <p className="returns-muted">
              Venta #{detail.sale_id} · {detail.customer_name ?? 'Consumidor final'} · {detail.return_date}
            </p>
            <dl className="returns-facts">
              <div><dt>Estado</dt><dd>{STATUS_LABELS[detail.status]}</dd></div>
              <div><dt>Motivo</dt><dd>{REASON_LABELS[detail.reason_code]}{detail.reason_note ? ` — ${detail.reason_note}` : ''}</dd></div>
              <div><dt>Entregador</dt><dd>{deliveryLabel(detail)}</dd></div>
              <div><dt>Registrada</dt><dd>{formatDate(detail.created_at)} por {detail.created_by}</dd></div>
              {detail.status === 'voided' && (
                <div><dt>Anulada</dt><dd>{detail.voided_at ? formatDate(detail.voided_at) : ''} por {detail.voided_by} — {detail.void_reason}</dd></div>
              )}
            </dl>
            <table className="returns-table">
              <thead>
                <tr><th>Producto</th><th className="num">Cant.</th><th>Destino</th><th className="num">Valor</th></tr>
              </thead>
              <tbody>
                {detail.items.map(item => (
                  <tr key={item.id}>
                    <td>
                      {item.product_name}
                      {formatAttributes(item.attributes) && (
                        <span className="returns-muted"> · {formatAttributes(item.attributes)}</span>
                      )}
                    </td>
                    <td className="num">{item.quantity}</td>
                    <td>{DESTINATION_LABELS[item.destination]}</td>
                    <td className="num">{formatMoney(item.value)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="num">{detail.total_units}</td>
                  <td />
                  <td className="num">{formatMoney(detail.total_value)}</td>
                </tr>
              </tfoot>
            </table>

            {detail.status === 'confirmed' && !voiding && (
              <div className="returns-actions">
                <button type="button" className="btn returns-btn-danger" onClick={() => setVoiding(true)}>
                  Anular devolución
                </button>
              </div>
            )}
            {detail.status === 'confirmed' && voiding && (
              <div className="returns-void">
                <p className="returns-muted">
                  Se revertirá el stock repuesto por esta devolución. Si esos productos ya salieron
                  del stock, no se podrá anular. Si ya se le había descontado al vendedor en una nómina cerrada,
                  esa nómina no cambia: se le repone en la próxima que cierres.
                </p>
                <label htmlFor="ret-void-reason">Motivo de la anulación</label>
                <input id="ret-void-reason" className="form-input" maxLength={200} value={reason}
                  onChange={e => setReason(e.target.value)} />
                <div className="returns-actions">
                  <button type="button" className="btn" disabled={busy} onClick={() => setVoiding(false)}>Cancelar</button>
                  <button type="button" className="btn returns-btn-danger action-btn" disabled={busy || reason.trim() === ''} aria-busy={busy}
                    onClick={() => void confirmVoid()}>
                    {busy && <ActionSpinner />}
                    <span>{busy ? 'Anulando…' : 'Confirmar anulación'}</span>
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
