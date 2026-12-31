import { MoneyInput } from '../ui/MoneyInput';
import { useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import { Modal } from '../ui/Modal';
import { previewCustomerFiadoPayment, registerCustomerFiadoPayment } from '../../services/fiados.service';
import type { CustomerPaymentPlan } from '../../types/fiados';
import { formatDay } from '../../utils/debts';
import { formatMoney, minorToInput, parseMoneyInput } from '../../utils/format';
import { createOrderKey } from '../../utils/orderKey';
import { actorField } from '../../utils/preferences';

interface Props {
  customerId: number;
  customerName: string;
  /** Lo que el cliente debe según la lista (el servidor vuelve a calcularlo). */
  balance: number;
  decimals: number;
  onClose: () => void;
  onApplied: (plan: CustomerPaymentPlan) => void;
}

/** Texto de una línea del reparto: «Fiado #3 del 5 dic: paga 40.000 (queda 9.999)». */
export const allocationText = (a: CustomerPaymentPlan['allocations'][number]): string =>
  `Fiado #${a.fiado_id} del ${formatDay(a.credit_date)}: ${a.balance_after === 0 ? 'se salda' : 'queda en ' + formatMoney(a.balance_after)} (abona ${formatMoney(a.applied)})`;

/**
 * ADM-09: un solo abono por cliente. Se reparte al fiado MÁS VIEJO primero (cada fiado se salda por
 * completo antes del siguiente), así que la suma de las partes es exactamente lo que se cobró.
 */
export function CustomerPaymentModal({ customerId, customerName, balance, decimals, onClose, onApplied }: Props) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'transfer' | 'card'>('cash');
  const [note, setNote] = useState('');
  const [plan, setPlan] = useState<CustomerPaymentPlan | null>(null);
  const [seen, setSeen] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [order] = useState(() => createOrderKey());

  const minor = parseMoneyInput(amount, decimals);
  const valid = minor != null && minor > 0;
  const canApply = valid && plan !== null && !plan.applied && seen === minor;

  const preview = async (): Promise<string> => {
    setError(null);
    if (!valid || minor == null) throw new Error('Escribe un importe válido.');
    const found = await previewCustomerFiadoPayment(customerId, minor);
    setPlan(found);
    setSeen(minor);
    return 'Reparto listo: revísalo y registra el abono';
  };

  const apply = async (): Promise<string> => {
    if (!valid || minor == null) throw new Error('Escribe un importe válido.');
    const done = await registerCustomerFiadoPayment(customerId, {
      amount: minor, method, note: note.trim() || undefined, ...actorField('performed_by'),
      idempotency_key: order.keyFor(customerId, minor, method),
    });
    order.done();
    setPlan(done);
    onApplied(done);
    return `Abono de ${formatMoney(done.amount)} registrado en ${done.allocations.length} fiado(s)`;
  };

  return (
    <Modal title={`Abono de ${customerName}`} onClose={onClose} width={640}>
      <div className="fiados-customer-payment">
        <p className="form-hint">
          Debe {formatMoney(balance)}. El abono se reparte al fiado más viejo primero: cada fiado se salda
          por completo antes de pasar al siguiente.
        </p>
        <div className="form-field">
          <label className="form-label" htmlFor="cust-pay-amount">Importe del abono</label>
          <MoneyInput id="cust-pay-amount" className="form-input" value={amount}
            disabled={plan?.applied === true}
            onValueChange={raw => { setAmount(raw); setPlan(null); setError(null); }} />
          <button type="button" className="btn btn-ghost" disabled={plan?.applied === true}
            onClick={() => { setAmount(minorToInput(balance, decimals)); setPlan(null); }}>Todo lo que debe</button>
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="cust-pay-method">Forma de pago</label>
          <select id="cust-pay-method" className="form-input" value={method} disabled={plan?.applied === true}
            onChange={event => setMethod(event.target.value as typeof method)}>
            <option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="card">Tarjeta</option>
          </select>
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="cust-pay-note">Nota (opcional)</label>
          <input id="cust-pay-note" className="form-input" maxLength={270} value={note} onChange={event => setNote(event.target.value)} />
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {plan && (
          <section aria-label="Reparto del abono">
            <strong>{plan.applied ? 'Así quedó repartido' : 'Así se repartiría'}</strong>
            <ul>{plan.allocations.map(a => <li key={a.fiado_id}>{allocationText(a)}</li>)}</ul>
            <p role="status">Después del abono queda debiendo {formatMoney(plan.balance_after)}.</p>
          </section>
        )}
        <div className="deliveries-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>{plan?.applied ? 'Cerrar' : 'Cancelar'}</button>
          {!plan?.applied && (
            <>
              <ActionButton className="btn" disabled={!valid} pendingLabel="Calculando…" errorPrefix="No se pudo calcular el reparto" action={preview}>Ver reparto</ActionButton>
              <ActionButton className="btn btn-primary" disabled={!canApply} pendingLabel="Registrando…" errorPrefix="No se registró el abono" action={apply}>Registrar abono</ActionButton>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
