import { askConfirm } from '../../utils/askConfirm';
import { MoneyInput } from '../../components/ui/MoneyInput';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { ActionButton } from '../../components/ui/ActionButton';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import {
  ACTIVITY_EVENT, CREDITS_CHANGED, allStoreNames, listCredits, listStores, registerCreditPayment,
} from '../../services/mobileApp.service';
import { useCapabilities } from '../../hooks/useCapabilities';
import {
  CREDIT_STATUS_LABEL, creditPaymentError, groupCreditsByStore, type CreditRow, type StoreCredits,
} from '../../utils/credits';
import { errorMessage } from '../../utils/audit';
import { formatMoney, minorToInput, parseMoneyInput } from '../../utils/format';
import { colombiaDay } from '../../utils/liveDay';
import { isMobileApp } from '../../utils/mobileMode';
import { NO_FIADO_NOTICE } from '../../utils/pcCapabilities';
import { matchesQuery, storeSearchText } from '../../utils/storePicker';
import type { RouteStore } from '../../utils/routeStores';
import { getWorkerProfile } from '../../utils/workerProfile';
import '../../components/informes/informes.css';
import './Fiados.css';

export type CreditFilter = 'open' | 'overdue' | 'paid' | 'all';
const FILTERS: { id: CreditFilter; label: string }[] = [
  { id: 'open', label: 'Con saldo' }, { id: 'overdue', label: 'Vencidos' }, { id: 'paid', label: 'Pagados' }, { id: 'all', label: 'Todos' },
];

export const filterCredits = (rows: readonly CreditRow[], filter: CreditFilter): CreditRow[] =>
  rows.filter(row => filter === 'all' || (filter === 'open' ? row.balance > 0 : filter === 'overdue' ? row.status === 'vencido' : row.status === 'pagado'));

const dayLabel = (day: string) => {
  const [year, month, date] = day.split('-');
  return `${date}/${month}/${year}`;
};

/** Formulario de abono: monto (tope = saldo), fecha y nota. El botón es la primitiva de feedback. */
export function PaymentForm({ row, today, onPay }: {
  row: CreditRow; today: string; onPay: (input: { creditId: string; amount: number; date: string; note: string; method?: 'cash' | 'transfer' }) => Promise<void>;
}) {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [method, setMethod] = useState<'cash' | 'transfer'>('cash');
  const parsed = amount.trim() === '' ? null : parseMoneyInput(amount);
  const problem = amount.trim() === ''
    ? null
    : parsed === null ? 'Escribe el abono solo con números.' : creditPaymentError({ creditId: row.creditId, amount: parsed, date, note }, row, today);
  return (
    <form className="informes-stack" onSubmit={event => event.preventDefault()} aria-label="Registrar abono">
      <label className="informes-field">
        <span>Monto del abono (máx. {formatMoney(row.balance)})</span>
        <MoneyInput inputMode="numeric" value={amount} onValueChange={raw => setAmount(raw)} placeholder="0" />
      </label>
      <button type="button" className="informes-link" onClick={() => setAmount(minorToInput(row.balance))}>Abonar todo el saldo</button>
      <label className="informes-field">
        <span>Cómo pagó</span>
        <select value={method} onChange={event => setMethod(event.target.value as 'cash' | 'transfer')}>
          <option value="cash">Efectivo</option>
          <option value="transfer">Transferencia (Nequi, banco)</option>
        </select>
      </label>
      <details className="fiados-more">
        <summary>Más opciones (fecha: {date === today ? 'hoy' : dayLabel(date)}, nota)</summary>
        <label className="informes-field">
          <span>Fecha</span>
          <input type="date" value={date} min={row.date} max={today} onChange={event => setDate(event.target.value)} />
        </label>
        <label className="informes-field">
          <span>Nota (opcional)</span>
          <input value={note} maxLength={300} onChange={event => setNote(event.target.value)} />
        </label>
      </details>
      {problem && <p className="informes-message informes-message--error" role="alert">{problem}</p>}
      <ActionButton
        className="informes-btn informes-btn--primary"
        label="Registrar abono"
        pendingLabel="Guardando…"
        disabled={parsed === null || Boolean(problem)}
        onAction={async () => {
          if (parsed === null) throw new Error('Escribe el valor del abono.');
          // Un abono no se puede deshacer en el celular: se confirma con la cifra a la vista.
          if (!(await askConfirm(`¿Registrar un abono de ${formatMoney(parsed)}?`, 'Registrar'))) {
            return { message: 'Abono sin registrar', silent: true };
          }
          await onPay({ creditId: row.creditId, amount: parsed, date, note, ...(method === 'cash' ? {} : { method }) });
          setAmount(''); setNote(''); setMethod('cash');
          return `Abono de ${formatMoney(parsed)} registrado.`;
        }}
      />
    </form>
  );
}

function CreditDetail({ row, canPay, today, onPay }: {
  row: CreditRow; canPay: boolean; today: string; onPay: Parameters<typeof PaymentForm>[0]['onPay'];
}) {
  return (
    <div className="informes-stack fiados-detail">
      <p className="informes-hint">
        Venta #{row.saleId} · {dayLabel(row.date)} · Fiado {formatMoney(row.amount)} · Abonado {formatMoney(row.paid)}{row.adjusted !== 0 && ` · Ajuste del PC ${row.adjusted > 0 ? '−' : '+'}${formatMoney(Math.abs(row.adjusted))}`}
        {row.note ? ` · ${row.note}` : ''}
      </p>
      <h3 className="informes-label">Abonos</h3>
      {row.payments.length === 0
        ? <p className="informes-hint">Todavía no hay abonos.</p>
        : (
          <ul className="informes-list informes-list--plain">
            {row.payments.map(payment => (
              <li key={payment.id}>
                <span className="informes-row__main">
                  <strong className="informes-num">{formatMoney(payment.amount)}</strong>
                  <small>{dayLabel(payment.paidAt.slice(0, 10))}{payment.note ? ` · ${payment.note}` : ''} · {payment.sentExportId ? 'Enviado' : 'Pendiente de envío'}</small>
                </span>
              </li>
            ))}
          </ul>
        )}
      {row.balance > 0 && canPay && <PaymentForm row={row} today={today} onPay={onPay} />}
      {row.balance > 0 && !canPay && <p className="informes-note informes-note--warn" role="status">{NO_FIADO_NOTICE}</p>}
    </div>
  );
}

/** Pantalla sin estado propio de datos: la usa la página y las pruebas. */
export function FiadosView({ rows, storeName, storeText, canPay, today, filter, onFilter, openId, onOpen, onPay }: {
  rows: CreditRow[]; storeName: (storeId: string | null) => string;
  /** Texto donde se busca (nombre, teléfono, barrio…); sin él se busca solo por el nombre. */
  storeText?: (storeId: string | null) => string; canPay: boolean; today: string;
  filter: CreditFilter; onFilter: (filter: CreditFilter) => void; openId: string | null; onOpen: (creditId: string | null) => void;
  onPay: Parameters<typeof PaymentForm>[0]['onPay'];
}) {
  const totals = useMemo(() => ({
    balance: rows.reduce((sum, row) => sum + row.balance, 0),
    overdue: rows.filter(row => row.status === 'vencido').reduce((sum, row) => sum + row.balance, 0),
  }), [rows]);
  const [search, setSearch] = useState('');
  const allGroups: StoreCredits[] = useMemo(() => groupCreditsByStore(filterCredits(rows, filter)), [rows, filter]);
  const groups = useMemo(() => allGroups.filter(group => matchesQuery((storeText ?? storeName)(group.storeId), search)), [allGroups, search, storeName, storeText]);
  return (
    <div className="informes-stack fiados-page">
      <h1 className="fiados-title">Fiados</h1>
      {!canPay && <p className="informes-note informes-note--warn" role="status">{NO_FIADO_NOTICE}</p>}
      <section className="informes-card" aria-label="Resumen de fiados">
        <span className="informes-label">Por cobrar</span>
        <strong className="informes-num fiados-total">{formatMoney(totals.balance)}</strong>
        {totals.overdue > 0 && <span className="fiados-overdue">Vencido: {formatMoney(totals.overdue)}</span>}
      </section>
      <div className="informes-tabs" role="tablist" aria-label="Filtro de fiados">
        {FILTERS.map(item => (
          <button
            key={item.id} type="button" role="tab" aria-selected={filter === item.id}
            className={`informes-tab${filter === item.id ? ' is-active' : ''}`} onClick={() => onFilter(item.id)}
          >{item.label}</button>
        ))}
      </div>
      {rows.length > 0 && (
        <input
          type="search"
          className="form-input fiados-search"
          placeholder="Buscar por tienda, teléfono o barrio"
          aria-label="Buscar tienda, teléfono o barrio"
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
      )}
      {search.trim() !== '' && allGroups.length > 0 && (
        <p className="informes-hint" aria-live="polite">{groups.length} de {allGroups.length} tiendas</p>
      )}
      {groups.length === 0 && search.trim() !== '' && allGroups.length > 0 && (
        <EmptyState icon="🔍" title="Ninguna tienda con esa búsqueda" hint="Revisa el nombre o borra la búsqueda." role="status" />
      )}
      {groups.length === 0 && (search.trim() === '' || allGroups.length === 0) && (
        <EmptyState icon="🧾" title="No hay fiados aquí" hint={rows.length === 0 ? 'Cuando vendas fiado, aparecerá en esta lista.' : 'Prueba con otro filtro.'} role="status" />
      )}
      {groups.map(group => (
        <section key={group.storeId ?? 'sin-tienda'} className="informes-card" aria-label={storeName(group.storeId)}>
          <div className="fiados-store">
            <h2>{storeName(group.storeId)}</h2>
            <strong className="informes-num">{formatMoney(group.balance)}</strong>
          </div>
          <ul className="informes-list">
            {group.credits.map(row => (
              <li key={row.creditId}>
                <button
                  type="button" className="informes-row" aria-expanded={openId === row.creditId}
                  onClick={() => onOpen(openId === row.creditId ? null : row.creditId)}
                >
                  <span className="informes-row__main">
                    <strong className="informes-num">{formatMoney(row.balance)}</strong>
                    <small>
                      Fiado {formatMoney(row.amount)} · {dayLabel(row.date)}
                      {row.dueDate ? ` · vence ${dayLabel(row.dueDate)}` : ' · sin vencimiento'}
                      {row.status === 'vencido' ? ` (${row.daysOverdue} d)` : ''}
                    </small>
                  </span>
                  <span className={`informes-badge fiados-badge fiados-badge--${row.status}`}>{CREDIT_STATUS_LABEL[row.status]}</span>
                </button>
                {openId === row.creditId && <CreditDetail row={row} canPay={canPay} today={today} onPay={onPay} />}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export default function Fiados() {
  const canPay = useCapabilities().fiados;
  const [rows, setRows] = useState<CreditRow[] | null>(null);
  const [stores, setStores] = useState<Map<string, RouteStore>>(new Map());
  // Una tienda que salió de la ruta puede seguir debiendo: su nombre no se pierde.
  const [oldNames, setOldNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [filter, setFilter] = useState<CreditFilter>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const today = colombiaDay(Date.now());

  const load = useCallback(async () => {
    try {
      setRows(await listCredits());
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    void load();
    allStoreNames().then(list => setOldNames(new Map(list.map(store => [store.id, store.name])))).catch(() => undefined);
    listStores(getWorkerProfile().id)
      .then(list => setStores(new Map(list.map(store => [store.id, store]))))
      .catch(() => undefined);
    globalThis.addEventListener(CREDITS_CHANGED, load);
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    return () => {
      globalThis.removeEventListener(CREDITS_CHANGED, load);
      globalThis.removeEventListener(ACTIVITY_EVENT, load);
    };
  }, [load]);

  if (!isMobileApp()) return <Navigate to="/" replace />;
  if (error) return <p className="informes-message informes-message--error" role="alert">{error}</p>;
  if (!rows) return <Skeleton rows={4} label="Cargando fiados" />;
  return (
    <FiadosView
      rows={rows}
      storeName={id => (id ? stores.get(id)?.name ?? oldNames.get(id) : undefined) ?? 'Tienda eliminada'}
      storeText={id => { const store = id ? stores.get(id) : undefined; return store ? storeSearchText(store) : (id ? oldNames.get(id) : undefined) ?? 'Tienda eliminada'; }}
      canPay={canPay}
      today={today}
      filter={filter}
      onFilter={setFilter}
      openId={openId}
      onOpen={setOpenId}
      onPay={async input => { await registerCreditPayment(input); await load(); }}
    />
  );
}
