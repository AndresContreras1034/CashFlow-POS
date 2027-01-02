import { useDebounce } from '../../hooks/useDebounce';
import { MoneyInput } from '../../components/ui/MoneyInput';
import { dismissRows } from '../../utils/dismissed';
import { localDay } from '../../utils/localDay';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { CustomerPicker, type CustomerRef } from '../../components/customers/CustomerPicker';
import { CustomerPaymentModal } from '../../components/fiados/CustomerPaymentModal';
import { DebtField } from '../../components/debts/DebtField';
import { EmptyState } from '../../components/ui/EmptyState';
import { Modal } from '../../components/ui/Modal';
import { ActionButton, ActionSpinner, ActionStatus } from '../../components/ui/ActionButton';
import { Skeleton } from '../../components/ui/Skeleton';
import { useAction } from '../../hooks/useAction';
import { useSettings } from '../../context/AppContext';
import {
  createFiado,
  getFiado,
  listFiados,
  listRejectedFiadoImports,
  registerFiadoPayment,
  voidFiado,
  writeOffFiado,
  voidFiadoPayment,
} from '../../services/fiados.service';
import { saveReportCsv } from '../../services/reports.service';
import type { FiadoDetail, FiadoList, FiadoRow, RejectedFiadoImport } from '../../types/fiados';
import { ReadError } from '../../components/ui/ReadError';
import { useRead } from '../../hooks/useRead';
import { lastValue } from '../../utils/readState';
import { errorMessage } from '../../utils/audit';
import { todayInTimeZone, formatDay } from '../../utils/debts';
import { fileName } from '../../utils/fileNames';
import {
  AGING_BUCKETS,
  METHOD_LABELS,
  NO_MUNICIPALITY,
  STATUS_LABELS,
  debtorName,
  fiadosToCsv,
  groupByDebtor,
  municipalityOf,
  summarize,
} from '../../utils/fiados';
import { formatMoney, minorToInput, parseMoneyInput } from '../../utils/format';
import { cargarExtras } from '../../utils/municipios';
import { createOrderKey } from '../../utils/orderKey';
import { actorField } from '../../utils/preferences';
import '../Debts/Debts.css';
import '../../components/debts/DebtSummaryCards.css';
import '../../components/debts/DebtFilters.css';
import '../../components/debts/DebtForm.css';
import '../../components/debts/DebtList.css';
import './Fiados.css';

type StatusFilter = 'pending' | 'overdue' | 'paid' | 'voided' | '';
type View = 'fiados' | 'clientes';

const Badge: React.FC<{ row: Pick<FiadoRow, 'status' | 'days_overdue' | 'awaiting_delivery'> }> = ({ row }) => {
  // Lo que aún no se ha entregado no se le cobra a la tienda: que no parezca una deuda atrasada.
  const pending = row.awaiting_delivery && row.status !== 'paid';
  return (
    <span className={`fiados-badge fiados-badge--${pending ? 'open' : row.status}`}>
      {pending ? 'Por entregar' : STATUS_LABELS[row.status]}
      {!pending && row.status === 'overdue' ? ` · ${row.days_overdue} d` : ''}
    </span>
  );
};

interface FiadosProps {
  /** Aviso a la página «Cuentas» de que cambió algún saldo (para refrescar su resumen). */
  onChanged?: () => void;
}

export default function Fiados({ onChanged }: FiadosProps = {}) {
  const { settings } = useSettings();
  const today = todayInTimeZone(settings.timezone);
  const decimals = settings.currency_decimals;
  const extras = useMemo(() => cargarExtras(), []);

  const [status, setStatus] = useState<StatusFilter>('pending');
  const [search, setSearch] = useState('');
  const [workerId, setWorkerId] = useState('');
  const [municipality, setMunicipality] = useState('');
  const [view, setView] = useState<View>('fiados');
  const [result, setResult] = useState<FiadoList | null>(null);
  const [summaryRows, setSummaryRows] = useState<FiadoRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const rejectedRead = useRead(listRejectedFiadoImports, [reload]);
  const rejected: RejectedFiadoImport[] = lastValue(rejectedRead.state) ?? [];
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [payingGroup, setPayingGroup] = useState<{ customerId: number; name: string; balance: number } | null>(null);
  const request = useRef(0);
  // Sin esperar, cada letra lanzaba dos consultas de hasta 2.000 filas.
  const debouncedSearch = useDebounce(search, 300);

  const refresh = useCallback(() => {
    setReload(value => value + 1);
    onChanged?.();
  }, [onChanged]);

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    const term = debouncedSearch.trim();
    Promise.all([
      listFiados({ today, status: status || undefined, search: term || undefined, worker_id: workerId || undefined }),
      // Totales y antigüedad: siempre sobre todo lo que tiene saldo, sin filtros de búsqueda.
      listFiados({ today, status: 'pending' }),
    ])
      .then(([list, pending]) => {
        if (id !== request.current) return;
        setResult(list);
        setSummaryRows(pending.data);
      })
      .catch(cause => { if (id === request.current) setError(errorMessage(cause)); })
      .finally(() => { if (id === request.current) setLoading(false); });
  }, [status, debouncedSearch, workerId, today, reload]);

  const municipalities = useMemo(
    () => [...new Set((result?.data ?? []).map(row => municipalityOf(row, extras)))].sort((a, b) => a.localeCompare(b, 'es')),
    [result, extras],
  );
  const rows = useMemo(
    () => (result?.data ?? []).filter(row => !municipality || municipalityOf(row, extras) === municipality),
    [result, municipality, extras],
  );
  const totals = useMemo(() => summarize(summaryRows), [summaryRows]);
  const debtors = useMemo(() => groupByDebtor(rows, extras), [rows, extras]);

  const exportCsv = async () => {
    const path = await save({
      defaultPath: fileName('Fiados', today, 'csv'),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (!path) return { message: 'Guardado cancelado', silent: true };
    await saveReportCsv(path, fiadosToCsv(rows, extras));
    return 'CSV de fiados guardado';
  };

  return (
    <div className="debts-page">
      <header className="debts-header">
        <div>
          <h2 className="debts-title">Por cobrar · Fiados</h2>
          <p className="debts-subtitle">Lo que los clientes le deben al negocio</p>
        </div>
        <div className="fiados-actions">
          <ActionButton className="btn" disabled={rows.length === 0} action={exportCsv} pendingLabel="Guardando…" errorPrefix="No se pudo guardar el CSV">
            Exportar CSV
          </ActionButton>
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            Nuevo fiado
          </button>
        </div>
      </header>

      {error && <div className="debts-error-block" role="alert"><p>{error}</p></div>}
      {notice && <p className="debts-muted" role="status">{notice}</p>}

      <section className="debts-summary" aria-label="Resumen de fiados">
        <div className="debts-card debts-card--primary">
          <span className="debts-card-label">Saldo por cobrar</span>
          <span className="debts-card-value tabular">{formatMoney(totals.balance)}</span>
          <span className="debts-card-sub">{totals.openCount} fiado{totals.openCount === 1 ? '' : 's'} con saldo</span>
        </div>
        <div className={`debts-card ${totals.overdueCount > 0 ? 'debts-card--danger' : ''}`}>
          <span className="debts-card-label">Vencido</span>
          <span className="debts-card-value tabular">{formatMoney(totals.overdueBalance)}</span>
          <span className="debts-card-sub">{totals.overdueCount} vencido{totals.overdueCount === 1 ? '' : 's'}</span>
        </div>
        <div className="debts-card">
          <span className="debts-card-label">Clientes con saldo</span>
          <span className="debts-card-value tabular">{totals.debtors}</span>
          <span className="debts-card-sub"> </span>
        </div>
        <div className="debts-card">
          <span className="debts-card-label">Abonado</span>
          <span className="debts-card-value tabular">{formatMoney(totals.collected)}</span>
          <span className="debts-card-sub">En los fiados con saldo</span>
        </div>
      </section>

      <section className="fiados-aging" aria-label="Antigüedad del saldo">
        {AGING_BUCKETS.map((bucket, index) => (
          <div key={bucket.key} className={`fiados-aging-cell ${index >= 3 ? 'fiados-aging-cell--old' : ''}`}>
            {bucket.label}
            <strong className="tabular">{formatMoney(totals.byAge[bucket.key])}</strong>
          </div>
        ))}
      </section>

      <div className="fiados-toolbar">
        <div className="form-field">
          <label htmlFor="fi-search">Cliente</label>
          <input id="fi-search" className="form-input" value={search} placeholder="Buscar por nombre"
            onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="form-field">
          <label htmlFor="fi-worker">Trabajador</label>
          <select id="fi-worker" className="form-input" value={workerId} onChange={e => setWorkerId(e.target.value)}>
            <option value="">Todos</option>
            {(result?.workers ?? []).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="fi-muni">Municipio</label>
          <select id="fi-muni" className="form-input" value={municipality} onChange={e => setMunicipality(e.target.value)}>
            <option value="">Todos</option>
            {municipalities.map(m => <option key={m} value={m}>{m === NO_MUNICIPALITY ? m : m}</option>)}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="fi-status">Estado</label>
          <select id="fi-status" className="form-input" value={status} onChange={e => setStatus(e.target.value as StatusFilter)}>
            <option value="pending">Con saldo</option>
            <option value="overdue">Vencidos</option>
            <option value="paid">Saldados</option>
            <option value="voided">Anulados</option>
            <option value="">Todos</option>
          </select>
        </div>
        <div className="fiados-tabs" role="group" aria-label="Vista">
          <button type="button" className="fiados-tab" aria-pressed={view === 'fiados'} onClick={() => setView('fiados')}>Por fiado</button>
          <button type="button" className="fiados-tab" aria-pressed={view === 'clientes'} onClick={() => setView('clientes')}>Por cliente</button>
        </div>
      </div>

      {result?.truncated && (
        <p className="debts-muted">Hay más de 2000 fiados: se muestran los primeros. Afina los filtros.</p>
      )}

      {loading && !result ? (
        <Skeleton rows={5} label="Cargando fiados…" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon="🧾"
          title="No hay fiados con esos filtros"
          text="Los fiados llegan con la jornada del vendedor o se registran con «Nuevo fiado»."
        />
      ) : view === 'fiados' ? (
        <div className="debts-table-wrap">
          <table className="debts-table">
            <thead>
              <tr>
                <th>Cliente</th><th>Municipio</th><th>Trabajador</th><th>Fecha</th><th>Vence</th>
                <th className="debts-num">Total</th><th className="debts-num">Saldo</th><th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className="fiados-row" tabIndex={0} onClick={() => setOpenId(row.id)}
                  onKeyDown={e => { if (e.key === 'Enter') setOpenId(row.id); }}>
                  <td>{debtorName(row)}</td>
                  <td>{municipalityOf(row, extras)}</td>
                  <td>{row.worker_name ?? '—'}</td>
                  <td>{formatDay(row.credit_date)} <span className="debts-muted">({row.days_old} d)</span></td>
                  <td>{row.due_date ? formatDay(row.due_date) : '—'}</td>
                  <td className="debts-num tabular">{formatMoney(row.total)}</td>
                  <td className="debts-num tabular"><strong>{formatMoney(row.balance)}</strong></td>
                  <td><Badge row={row} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="debts-table-wrap">
          <table className="debts-table">
            <thead>
              <tr>
                <th>Cliente</th><th>Municipio</th><th className="debts-num">Fiados</th>
                <th className="debts-num">Más antiguo</th><th className="debts-num">Saldo</th><th>Estado</th><th>Abono</th>
              </tr>
            </thead>
            <tbody>
              {debtors.map(group => (
                <tr key={group.key}>
                  <td>{group.name}</td>
                  <td>{group.municipality}</td>
                  <td className="debts-num">{group.count}</td>
                  <td className="debts-num">{group.oldestDays} d</td>
                  <td className="debts-num tabular"><strong>{formatMoney(group.balance)}</strong></td>
                  <td>
                    <span className={`fiados-badge fiados-badge--${group.overdue ? 'overdue' : 'open'}`}>
                      {group.overdue ? 'Con vencidos' : 'Al día'}
                    </span>
                  </td>
                  <td>
                    {group.customerId != null && (
                      <button type="button" className="btn btn-ghost" aria-label={`Registrar abono de ${group.name}`}
                        onClick={() => setPayingGroup({
                          customerId: group.customerId!,
                          name: group.name,
                          // Lo que debe en total, no solo lo que deja ver el filtro.
                          balance: groupByDebtor(summaryRows, extras).find(all => all.customerId === group.customerId)?.balance ?? group.balance,
                        })}>
                        Abonar
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {debtors.length === 0 && (
                <tr><td colSpan={7} className="debts-muted">Ningún cliente con saldo en este filtro.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <ReadError state={rejectedRead.state} label="los fiados y abonos rechazados al importar" onRetry={rejectedRead.retry} />
      {rejected.length > 0 && (
        <details>
          <summary>{rejected.length} fiado(s) o abono(s) del celular rechazados al importar</summary>
          <button type="button" onClick={() => { dismissRows('rejected-fiados', rejected); setReload(value => value + 1); }}>Entendido, ya los atendí</button>
          <p className="debts-muted">No pasaron la validación; la jornada sí se importó. Pide al vendedor que los registre de nuevo.</p>
          <ul>
            {rejected.map(item => (
              <li key={item.id}>
                {localDay(item.received_at)} · {item.worker_name ?? '—'} · {item.kind === 'payment' ? 'abono' : item.kind === 'credit' ? 'fiado' : 'campo'} {item.item_id}: {item.reason}
              </li>
            ))}
          </ul>
        </details>
      )}

      {openId != null && (
        <FiadoModal
          id={openId}
          today={today}
          decimals={decimals}
          onClose={() => setOpenId(null)}
          onChanged={refresh}
        />
      )}
      {payingGroup && (
        <CustomerPaymentModal
          customerId={payingGroup.customerId}
          customerName={payingGroup.name}
          balance={payingGroup.balance}
          decimals={decimals}
          onClose={() => setPayingGroup(null)}
          onApplied={plan => { setNotice(`Abono de ${formatMoney(plan.amount)} a ${plan.customer_name} repartido en ${plan.allocations.length} fiado(s).`); refresh(); }}
        />
      )}
      {creating && (
        <NewFiadoModal
          today={today}
          decimals={decimals}
          onClose={() => setCreating(false)}
          onCreated={id => { setCreating(false); setNotice(`Fiado #${id} registrado.`); refresh(); }}
        />
      )}
    </div>
  );
}

interface DetailProps {
  id: number;
  today: string;
  decimals: number;
  onClose: () => void;
  onChanged: () => void;
}

function FiadoModal({ id, today, decimals, onClose, onChanged }: DetailProps) {
  const [detail, setDetail] = useState<FiadoDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'transfer' | 'card'>('cash');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const act = useAction();
  const busy = act.pending;
  const [order] = useState(() => createOrderKey());

  const load = useCallback(() => {
    getFiado(id, today).then(setDetail).catch(cause => setError(errorMessage(cause)));
  }, [id, today]);
  useEffect(load, [load]);

  const run = (action: () => Promise<unknown>, okText: string, errorPrefix: string) =>
    act.run(async () => {
      setError(null);
      await action();
      onChanged();
      load();
      return okText;
    }, { errorPrefix });

  const submitPayment = (event: React.FormEvent) => {
    event.preventDefault();
    if (!detail) return;
    const minor = parseMoneyInput(amount, decimals);
    if (minor == null || minor <= 0) return setError('Escribe un importe válido.');
    if (minor > detail.balance) return setError('El abono supera el saldo del fiado.');
    void run(async () => {
      await registerFiadoPayment(id, {
        amount: minor, method, note: note.trim() || undefined, ...actorField('performed_by'),
        idempotency_key: order.keyFor(id, minor, method),
      });
      order.done();
      setAmount('');
      setNote('');
    }, `Abono de ${formatMoney(minor)} registrado`, 'No se pudo registrar el abono');
  };

  const needReason = (): string | null => {
    if (!reason.trim()) {
      setError('Escribe el motivo de la anulación.');
      return null;
    }
    return reason.trim();
  };

  return (
    <Modal title={detail ? `Fiado #${detail.id} · ${debtorName(detail)}` : 'Fiado'} onClose={onClose} width={760}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />
      {!detail ? (
        <Skeleton rows={3} label="Cargando fiado…" />
      ) : (
        <div className="fiados-detail">
          <div className="fiados-detail-head">
            <div>Total<strong className="tabular">{formatMoney(detail.total)}</strong></div>
            <div>Abonado<strong className="tabular">{formatMoney(detail.paid)}</strong></div>
            {!!detail.returned && <div>Devuelto o perdonado<strong className="tabular">{formatMoney(detail.returned)}</strong></div>}
            <div>Saldo<strong className="tabular">{formatMoney(detail.balance)}</strong></div>
            <div>Estado<Badge row={detail} /></div>
          </div>
          <p className="debts-muted">
            Fiado el {formatDay(detail.credit_date)} ({detail.days_old} d)
            {detail.due_date ? ` · vence el ${formatDay(detail.due_date)}` : ''}
            {detail.worker_name ? ` · ${detail.worker_name}` : ''}
            {detail.origin === 'movil' ? ' · del celular' : ''}
            {detail.note ? ` · ${detail.note}` : ''}
            {detail.void_reason ? ` · Anulado: ${detail.void_reason}` : ''}
          </p>

          <div className="debts-table-wrap">
            <table className="debts-table">
              <thead><tr><th>Fecha</th><th>Método</th><th>Recibió</th><th className="debts-num">Abono</th><th /></tr></thead>
              <tbody>
                {detail.payments.map(p => (
                  <tr key={p.id} className={p.status === 'voided' ? 'fiados-voided-pay' : undefined}>
                    <td>{localDay(p.paid_at)}</td>
                    <td>{METHOD_LABELS[p.method]}{p.note ? ` · ${p.note}` : ''}</td>
                    <td>{p.received_by ?? '—'}</td>
                    <td className="debts-num tabular">{formatMoney(p.amount)}</td>
                    <td>
                      {p.status === 'active' ? (
                        <button type="button" className="btn btn-ghost" disabled={busy}
                          onClick={() => { const r = needReason(); if (r) void run(() => voidFiadoPayment(p.id, { reason: r, ...actorField('performed_by') }), 'Abono anulado', 'No se pudo anular el abono'); }}>
                          {busy ? <ActionSpinner /> : null} Anular
                        </button>
                      ) : <span title={p.void_reason ?? ''}>Anulado</span>}
                    </td>
                  </tr>
                ))}
                {detail.payments.length === 0 && (
                  <tr><td colSpan={5} className="debts-muted">Aún no hay abonos.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {(detail.status === 'open' || detail.status === 'overdue') && (
            <form className="fiados-pay-form" onSubmit={submitPayment} noValidate>
              <DebtField id="fp-amount" label="Importe del abono">
                <MoneyInput decimals={decimals} id="fp-amount" className="form-input"
                  value={amount} onValueChange={raw => setAmount(raw)} />
              </DebtField>
              <DebtField id="fp-method" label="Método">
                <select id="fp-method" className="form-input" value={method} onChange={e => setMethod(e.target.value as typeof method)}>
                  <option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="card">Tarjeta</option>
                </select>
              </DebtField>
              <DebtField id="fp-note" label="Nota">
                <input id="fp-note" className="form-input" maxLength={300} value={note} onChange={e => setNote(e.target.value)} />
              </DebtField>
              <div className="fiados-actions">
                <button type="button" className="btn btn-ghost" onClick={() => setAmount(minorToInput(detail.balance, decimals))}>Saldo total</button>
                <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>{busy ? <><ActionSpinner /> Registrando…</> : 'Registrar abono'}</button>
              </div>
            </form>
          )}

          {detail.status !== 'voided' && (
            <div className="fiados-pay-form">
              <DebtField id="fp-reason" label="Motivo para anular un abono o el fiado">
                <input id="fp-reason" className="form-input" maxLength={200} value={reason} onChange={e => setReason(e.target.value)} />
              </DebtField>
              <div className="fiados-actions">
                <button type="button" className="btn" disabled={busy || detail.paid > 0}
                  title={detail.paid > 0 ? 'Anula primero los abonos' : undefined}
                  onClick={() => { const r = needReason(); if (r) void run(() => voidFiado(id, { reason: r, ...actorField('performed_by') }), `Fiado #${id} anulado`, 'No se pudo anular el fiado'); }}>
                  {busy ? <ActionSpinner /> : null} Anular fiado
                </button>
                {detail.balance > 0 && (
                  <button type="button" className="btn" disabled={busy}
                    title="Para deudas que ya no se van a cobrar: el saldo queda en cero y lo abonado se conserva"
                    onClick={() => { const r = needReason(); if (r) void run(() => writeOffFiado(id, { reason: r, ...actorField('performed_by') }), `Saldo del fiado #${id} dado por perdido`, 'No se pudo dar por perdido'); }}>
                    Dar por perdido
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function NewFiadoModal({ today, decimals, onClose, onCreated }: {
  today: string; decimals: number; onClose: () => void; onCreated: (id: number) => void;
}) {
  const [customer, setCustomer] = useState<CustomerRef | null>(null);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [due, setDue] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useAction({ soundOnUnmount: true, errorPrefix: 'No se pudo guardar el fiado' });
  const busy = act.pending;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const minor = parseMoneyInput(amount, decimals);
    if (!customer) return setError('Elige el cliente.');
    if (minor == null || minor <= 0) return setError('Escribe un importe válido.');
    if (due && due < date) return setError('El vencimiento no puede ser anterior al fiado.');
    setError(null);
    void act.run(async () => {
      const id = await createFiado({
        customer_id: customer.id,
        amount: minor,
        credit_date: date,
        due_date: due || undefined,
        note: note.trim() || undefined,
        ...actorField('performed_by'),
      }, today);
      onCreated(id);
      return `Fiado #${id} guardado`;
    });
  };

  return (
    <Modal title="Nuevo fiado" onClose={onClose} width={560}>
      <form className="debts-form" onSubmit={submit} noValidate>
        {error && <div className="form-error" role="alert">{error}</div>}
        <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />
        <div className="form-field">
          <label>Cliente *</label>
          <CustomerPicker value={customer} onChange={setCustomer} />
        </div>
        <div className="debts-form-grid">
          <DebtField id="nf-amount" label="Importe fiado *">
            <MoneyInput decimals={decimals} id="nf-amount" className="form-input"
              value={amount} onValueChange={raw => setAmount(raw)} />
          </DebtField>
          <DebtField id="nf-date" label="Fecha *">
            <input id="nf-date" className="form-input" type="date" max={today} value={date} onChange={e => setDate(e.target.value)} />
          </DebtField>
          <DebtField id="nf-due" label="Vence">
            <input id="nf-due" className="form-input" type="date" min={date} value={due} onChange={e => setDue(e.target.value)} />
          </DebtField>
          <DebtField id="nf-note" label="Nota" wide>
            <input id="nf-note" className="form-input" maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
          </DebtField>
        </div>
        <div className="fiados-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy}>{busy ? <><ActionSpinner /> Guardando…</> : 'Guardar fiado'}</button>
        </div>
      </form>
    </Modal>
  );
}
