import { useState } from 'react';
import { PaymentForm } from '../../pages/Fiados/Fiados';
import { listCredits, registerCreditPayment } from '../../services/mobileApp.service';
import { useCapabilities } from '../../hooks/useCapabilities';
import { colombiaDay } from '../../utils/liveDay';
import { formatMoney } from '../../utils/format';
import { NO_FIADO_NOTICE } from '../../utils/pcCapabilities';
import { debtAsCreditRow, debtChipText, payStoreDebt, type StoreDebt } from '../../utils/storeDebt';
import './StoreDebt.css';

/** «Debe $X · vencido N d». Rojo si hay algo vencido. */
export function StoreDebtChip({ debt }: { debt: StoreDebt }) {
  return (
    <span className={`store-debt-chip${debt.maxDaysOverdue > 0 ? ' store-debt-chip--overdue' : ''}`}>
      {debtChipText(debt)}
    </span>
  );
}

/** Vista sin estado de datos: chip + botón grande «Cobrar abono» + formulario del abono de ESE negocio. */
export function StoreDebtPanelView({ debt, open, onToggle, canPay, today, onPay }: {
  debt: StoreDebt; open: boolean; onToggle: () => void; canPay: boolean; today: string;
  onPay: Parameters<typeof PaymentForm>[0]['onPay'];
}) {
  return (
    <div className="store-debt" role="group" aria-label="Deuda del negocio">
      <div className="store-debt__head">
        <StoreDebtChip debt={debt} />
        <small>
          {debt.openCount === 1 ? '1 fiado abierto' : `${debt.openCount} fiados abiertos`}
          {debt.overdueBalance > 0 ? ` · vencido ${formatMoney(debt.overdueBalance)}` : ''}
        </small>
      </div>
      {canPay
        ? <button type="button" className="store-debt__btn" aria-expanded={open} onClick={onToggle}>{open ? 'Cerrar abono' : 'Cobrar abono'}</button>
        : <p className="informes-note informes-note--warn" role="status">{NO_FIADO_NOTICE}</p>}
      {open && canPay && (
        <div className="store-debt__form">
          <p className="informes-hint">El abono se reparte al fiado más viejo primero.</p>
          <PaymentForm row={debtAsCreditRow(debt)} today={today} onPay={onPay} />
        </div>
      )}
    </div>
  );
}

/** Panel de la cabecera de la venta: solo aparece si el negocio debe algo. */
export function StoreDebtPanel({ debt }: { debt: StoreDebt | undefined }) {
  const canPay = useCapabilities().fiados;
  const [open, setOpen] = useState(false);
  if (!debt) return null;
  return (
    <StoreDebtPanelView
      debt={debt}
      open={open}
      onToggle={() => setOpen(value => !value)}
      canPay={canPay}
      today={colombiaDay(Date.now())}
      onPay={async input => {
        // Idéntico a Fiados: cada parte pasa por `registerCreditPayment` (tope = saldo, fecha, capacidad).
        await payStoreDebt(
          { listCredits, registerPayment: registerCreditPayment },
          { storeId: debt.storeId, amount: input.amount, date: input.date, note: input.note, method: input.method },
        );
      }}
    />
  );
}
