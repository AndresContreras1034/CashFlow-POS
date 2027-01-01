import { StoreSearchSelect } from '../sales/StoreSearchSelect';
import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import { ConfirmActionButton } from '../ui/ConfirmActionButton';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';
import { errorMessage } from '../../utils/audit';
import { askConfirm } from '../../utils/askConfirm';
import { colombiaDay } from '../../utils/liveDay';
import { isMobileApp } from '../../utils/mobileMode';
import type { RouteStore } from '../../utils/routeStores';
import type { ReturnReason } from '../../types/workforce';
import {
  deleteReturnReport, getPcDecimals, listReturnReports, listSalesForReturn, saveReturnReport, searchCatalog, ACTIVITY_EVENT,
} from '../../services/mobileApp.service';
import {
  ITEM_NAME_MAX, MAX_QUANTITY, NOTE_MAX, RETURN_REASONS, RETURN_REASON_LABEL, kindOfReason, longDate, mergeItems,
  newReturnId, rejectionText, reportBadge, returnReportText, returnableByProduct, toExportReport, totalUnits, validateReturnDraft, validationLabel,
  wasRejectedOnImport,
  type ReturnDraft, type ReturnReportRecord, type SaleOption,
} from '../../utils/returnReports';
import { formatMoney } from '../../utils/format';
import { formatQty } from '../../utils/quantity';
import { addReturnMilli, firstReturnMilli, isDecimalReturn, setItemMilli } from '../../utils/returnFraction';
import { ReturnQuantityField } from './ReturnQuantityField';
import { shareText } from '../../utils/shareText';
import { useCapabilities } from '../../hooks/useCapabilities';
import { NO_REGRET_NOTICE } from '../../utils/pcCapabilities';

const emptyDraft = (today: string): ReturnDraft => ({
  reportDate: today, storeId: '', storeName: '', reason: '', note: '', items: [],
});

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function ReturnsSection({ worker, stores }: { worker: { id: string; name: string }; stores: RouteStore[] }) {
  const capabilities = useCapabilities();
  const canRegret = capabilities.regret;
  const [records, setRecords] = useState<ReturnReportRecord[] | null>(null);
  const [view, setView] = useState<'list' | 'form' | 'detail'>('list');
  const [selected, setSelected] = useState<ReturnReportRecord | null>(null);
  const [draft, setDraft] = useState<ReturnDraft>(() => emptyDraft(colombiaDay(Date.now())));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRecords(await listReturnReports(worker.id));
    } catch (cause) {
      setError(errorMessage(cause));
      setRecords([]);
    }
  }, [worker.id]);

  useEffect(() => {
    if (!isMobileApp()) { setRecords([]); return undefined; }
    void load();
    // Al enviarse a la oficina cambia el estado: se vuelve a leer.
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    return () => globalThis.removeEventListener(ACTIVITY_EVENT, load);
  }, [load]);

  const today = colombiaDay(Date.now());
  const startNew = () => {
    setDraft(emptyDraft(today));
    setError(null);
    setNotice(null);
    setView('form');
  };
  const startEdit = (record: ReturnReportRecord) => {
    setDraft({
      id: record.id, reportDate: record.reportDate, storeId: record.storeId ?? '', storeName: record.storeName,
      reason: record.reason, note: record.note ?? '', items: record.items.map(item => ({ ...item })),
      ...(record.saleLocalId !== undefined
        ? { saleLocalId: record.saleLocalId, saleCreatedAt: record.saleCreatedAt, saleTotal: record.saleTotal }
        : { noSale: true }),
    });
    setError(null);
    setView('form');
  };

  /** Un informe que el PC no guardó: se arma uno nuevo (otro id) con los mismos datos para corregirlo y reenviarlo. */
  const startRetry = (record: ReturnReportRecord) => {
    setDraft({
      reportDate: record.reportDate, storeId: record.storeId ?? '', storeName: record.storeName,
      reason: record.reason, note: record.note ?? '', items: record.items.map(item => ({ ...item })),
      ...(record.saleLocalId !== undefined
        ? { saleLocalId: record.saleLocalId, saleCreatedAt: record.saleCreatedAt, saleTotal: record.saleTotal }
        : { noSale: true }),
    });
    setError(null);
    setNotice(null);
    setView('form');
  };

  // Dos toques seguidos entran antes de que el botón se bloquee y saldrían dos informes.
  const saving = useRef(false);
  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    try { await saveDraft(); } finally { saving.current = false; }
  };
  const saveDraft = async () => {
    let sales: SaleOption[] = [];
    if (draft.saleLocalId !== undefined && draft.storeId) {
      try { sales = await listSalesForReturn(draft.storeId); } catch { sales = []; }
    }
    const chosen = sales.find(sale => sale.saleLocalId === draft.saleLocalId);
    const problem = validateReturnDraft(draft, today, chosen ? returnableByProduct(chosen, records ?? [], draft.id) : undefined);
    if (problem) { setError(problem); return; }
    primeFeedback();
    // Un PC sin `regret` rechazaría el informe y el celular lo daría por enviado: no se registra.
    if (draft.reason === 'regret' && !canRegret) { setError(NO_REGRET_NOTICE); return; }
    setBusy(true);
    try {
      const previous = draft.id ? records?.find(item => item.id === draft.id) : undefined;
      const record: ReturnReportRecord = {
        id: draft.id ?? newReturnId(),
        workerId: worker.id,
        createdAt: previous?.createdAt ?? new Date().toISOString(),
        reportDate: draft.reportDate,
        ...(draft.storeId ? { storeId: draft.storeId } : {}),
        storeName: draft.storeName.trim(),
        reason: draft.reason as ReturnReason,
        kind: kindOfReason(draft.reason as ReturnReason),
        ...(draft.saleLocalId !== undefined ? {
          saleLocalId: draft.saleLocalId,
          ...(draft.saleCreatedAt ? { saleCreatedAt: draft.saleCreatedAt } : {}),
          ...(draft.saleTotal !== undefined ? { saleTotal: draft.saleTotal } : {}),
        } : {}),
        ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
        items: mergeItems(draft.items),
        sentExportId: null,
      };
      await saveReturnReport(record);
      await load();
      setNotice('✓ Informe guardado en el celular. Se enviará solo a la oficina.');
      playFeedback('success');
      setError(null);
      setSelected(record);
      setView('detail');
    } catch (cause) {
      setError(errorMessage(cause));
      playFeedback('error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (record: ReturnReportRecord): Promise<string | { message: string; failed: boolean }> => {
    try {
      await deleteReturnReport(record.id);
      await load();
      const message = `Informe de ${record.storeName} eliminado.`;
      setNotice(`✓ ${message}`);
      setSelected(null);
      setView('list');
      // El botón desaparece al volver a la lista: el sonido se da aquí.
      playFeedback('success');
      return message;
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      return { message, failed: true };
    }
  };

  const share = async (record: ReturnReportRecord): Promise<string | { message: string; failed: boolean }> => {
    const result = await shareText('Informe de devolución', returnReportText(toExportReport(record), worker.name));
    const message = result === 'shared' ? 'Informe compartido.' : result === 'copied' ? 'Texto copiado: pégalo en WhatsApp o correo.' : 'No se pudo compartir en este equipo.';
    setNotice(result === 'failed' ? message : `✓ ${message}`);
    return result === 'failed' ? { message, failed: true } : message;
  };

  if (!isMobileApp()) {
    return <EmptyState className="informes-empty" icon="📱" title="Disponible en la app del celular" hint="Los informes de devolución se guardan en el celular del vendedor." />;
  }
  if (records === null) return <Skeleton rows={4} label="Cargando informes de devolución" className="informes-skeleton" />;

  if (view === 'form') {
    return (
      <ReturnForm
        draft={draft} setDraft={setDraft} stores={stores} records={records} today={today} error={error} busy={busy} canRegret={canRegret} fractionalSales={capabilities.fractionalSales}
        onSave={() => void save()}
        onCancel={() => { setError(null); setView(selected && draft.id ? 'detail' : 'list'); }}
      />
    );
  }

  if (view === 'detail' && selected) {
    const record = records.find(item => item.id === selected.id) ?? selected;
    return (
      <section className="informes-card informes-enter" aria-label="Detalle del informe de devolución">
        <button type="button" className="informes-back" onClick={() => { setView('list'); setNotice(null); }}>‹ Volver a la lista</button>
        <div className="informes-detail-head">
          <h2>{record.storeName}</h2>
          <StatusBadge state={reportBadge(record)} imported={wasRejectedOnImport(record)} />
        </div>
        <dl className="informes-facts">
          <div><dt>Fecha</dt><dd>{longDate(record.reportDate)}</dd></div>
          <div><dt>Motivo</dt><dd>{RETURN_REASON_LABEL[record.reason]}</dd></div>
          <div><dt>Venta</dt><dd>{record.saleLocalId !== undefined ? `Venta #${record.saleLocalId}` : 'Sin venta registrada'}{record.link === 'linked' && record.linkedSaleLocalId !== undefined && record.linkedSaleLocalId !== record.saleLocalId ? ` · la oficina la vinculó a la venta #${record.linkedSaleLocalId}` : ''}</dd></div>
          <div>
            <dt>Validación de la oficina</dt>
            <dd data-testid="validation-status">
              {validationLabel(record)}{record.validationStatus && record.acceptedQty !== undefined ? ` · ${plural(record.acceptedQty, 'unidad aceptada', 'unidades aceptadas')}` : ''}
            </dd>
          </div>
          <div><dt>Total</dt><dd className="informes-num">{plural(totalUnits(record), 'unidad', 'unidades')}</dd></div>
        </dl>
        <ul className="informes-items">
          {record.items.map((item, index) => (
            <li key={`${item.productId ?? item.name}-${index}`}><span>{item.name}</span><b className="informes-num">× {item.quantity_milli !== undefined ? formatQty(item.quantity_milli) : item.quantity}</b></li>
          ))}
        </ul>
        {record.note && <p className="informes-note">Nota: {record.note}</p>}
        {record.validationNote && <p className="informes-note">Nota de la oficina: {record.validationNote}</p>}
        {record.moneyReturned && <p className="informes-note" data-testid="money-returned">La oficina ya devolvió el dinero de este informe.</p>}
        {record.validationStatus === 'rejected' && <p className="informes-message informes-message--error" data-testid="rejection-text">{rejectionText(record)}</p>}
        <p className="informes-hint">Este informe solo avisa a la oficina: no cambia el inventario del celular.</p>
        {notice && <p className="informes-message" role="status">{notice}</p>}
        {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
        <div className="informes-actions">
          <ActionButton className="informes-btn" label="Compartir" pendingLabel="Compartiendo…" inlineMessage={false} onAction={() => share(record)} />
          {wasRejectedOnImport(record) && (
            <button type="button" className="informes-btn informes-btn--primary" data-testid="retry-report" onClick={() => startRetry(record)}>Levantar uno nuevo con estos datos</button>
          )}
          {record.sentExportId ? (
            <p className="informes-hint">Ya llegó a la oficina, por eso no se puede editar ni eliminar.</p>
          ) : (
            <>
              <button type="button" className="informes-btn" onClick={() => startEdit(record)}>Editar</button>
              <ConfirmActionButton
                className="informes-btn informes-btn--danger"
                label="Eliminar"
                pendingLabel="Eliminando…"
                inlineMessage={false}
                confirm={() => askConfirm(`¿Eliminar el informe de ${record.storeName}?`, 'Eliminar')}
                onAction={() => remove(record)}
              />
            </>
          )}
        </div>
      </section>
    );
  }

  return (
    <div className="informes-stack informes-enter">
      <p className="informes-hint">Avisa a la oficina de producto que regresa de una tienda. No descuenta ni repone inventario.</p>
      <button type="button" className="informes-btn informes-btn--primary" onClick={startNew}>+ Nuevo informe de devolución</button>
      {notice && <p className="informes-message" role="status">{notice}</p>}
      {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
      {records.length === 0 ? (
        <EmptyState className="informes-empty" icon="↩️" title="Aún no has hecho informes de devolución" hint="Cuando una tienda te devuelva producto, regístralo aquí." />
      ) : (
        <ul className="informes-list" aria-label="Mis informes de devolución">
          {records.map(record => (
            <li key={record.id}>
              <button type="button" className="informes-row" onClick={() => { setSelected(record); setNotice(null); setError(null); setView('detail'); }}>
                <span className="informes-row__main">
                  <strong>{record.storeName}</strong>
                  <small>{longDate(record.reportDate)} · {RETURN_REASON_LABEL[record.reason]} · {validationLabel(record)}</small>
                  <small className="informes-num">{plural(totalUnits(record), 'unidad', 'unidades')} · {plural(record.items.length, 'producto', 'productos')}</small>
                  {record.validationStatus === 'rejected' && (
                    <small data-testid="rejection-reason">{rejectionText(record)}</small>
                  )}
                </span>
                <StatusBadge state={reportBadge(record)} imported={wasRejectedOnImport(record)} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StatusBadge({ state, imported = false }: { state: 'rejected' | 'sent' | 'local'; imported?: boolean }) {
  const label = state === 'rejected' ? (imported ? 'Rechazado por el PC' : 'Rechazado por la oficina') : state === 'sent' ? 'Enviado a la oficina' : 'Guardado en el celular';
  return (
    <span className={`informes-badge ${state === 'local' ? 'informes-badge--local' : 'informes-badge--sent'}`} data-testid="report-badge" data-state={state}>
      {label}
    </span>
  );
}

function ReturnForm({ draft, setDraft, stores, records, today, error, busy, canRegret, fractionalSales, onSave, onCancel }: {
  canRegret: boolean; fractionalSales: boolean;
  draft: ReturnDraft; setDraft: (update: (current: ReturnDraft) => ReturnDraft) => void; stores: RouteStore[]; records: ReturnReportRecord[];
  today: string; error: string | null; busy: boolean; onSave: () => void; onCancel: () => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ barcode: string; name: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const sorted = useMemo(() => [...stores].sort((a, b) => a.name.localeCompare(b.name, 'es')), [stores]);
  const [sales, setSales] = useState<SaleOption[]>([]);
  // Decimales de la moneda del PC: solo se leen si hay devolución fraccionaria posible.
  const [decimals, setDecimals] = useState(0);
  useEffect(() => {
    if (!fractionalSales) return undefined;
    let cancelled = false;
    void getPcDecimals().then(value => { if (!cancelled) setDecimals(value); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [fractionalSales]);

  useEffect(() => {
    if (!draft.storeId) { setSales([]); return undefined; }
    let cancelled = false;
    void listSalesForReturn(draft.storeId)
      .then(rows => { if (!cancelled) setSales(rows); })
      .catch(() => { if (!cancelled) setSales([]); });
    return () => { cancelled = true; };
  }, [draft.storeId]);

  const chosenSale = sales.find(sale => sale.saleLocalId === draft.saleLocalId);
  const returnable = useMemo(
    () => (chosenSale ? returnableByProduct(chosenSale, records, draft.id) : undefined),
    [chosenSale, records, draft.id],
  );
  const saleChoice = draft.saleLocalId !== undefined ? String(draft.saleLocalId) : draft.noSale ? 'none' : '';
  const chooseSale = (value: string) => setDraft(current => {
    const base = { ...current, items: [], saleLocalId: undefined, saleCreatedAt: undefined, saleTotal: undefined, noSale: false };
    if (value === 'none') return { ...base, noSale: true };
    const sale = sales.find(option => String(option.saleLocalId) === value);
    return sale ? { ...base, saleLocalId: sale.saleLocalId, saleCreatedAt: sale.createdAt, saleTotal: sale.total } : base;
  });
  const addFromSale = (productId: string) => {
    const line = chosenSale?.lines.find(item => item.productId === productId);
    if (!line) return;
    add({ barcode: line.productId, name: line.name }, true);
  };

  useEffect(() => {
    if (query.trim().length < 2) { setFound([]); return undefined; }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchCatalog(query)
        .then(rows => { if (!cancelled) setFound(rows); })
        .catch(() => { if (!cancelled) setFound([]); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query]);

  const add = (product: { barcode: string; name: string }, fromSale = false) => {
    setDraft(current => {
      const index = current.items.findIndex(item => item.productId === product.barcode);
      const limit = returnable?.get(product.barcode);
      const cap = limit?.max ?? MAX_QUANTITY;
      // Línea fraccionaria con la capacidad encendida: se suma en milésimas (primero una unidad o lo que quede, p. ej. 0,75).
      const decimal = fromSale && isDecimalReturn(limit, fractionalSales);
      const fresh = { productId: product.barcode, name: product.name.slice(0, ITEM_NAME_MAX), quantity: 1 };
      const items = index >= 0
        ? current.items.map((item, at) => {
          if (at !== index) return item;
          return decimal ? addReturnMilli(item, limit) : { ...item, quantity: Math.min(cap, item.quantity + 1) };
        })
        : [...current.items, decimal ? setItemMilli(fresh, firstReturnMilli(limit)) : fresh];
      return { ...current, items };
    });
    setQuery('');
    setFound([]);
  };
  const setQuantity = (index: number, quantity: number) =>
    setDraft(current => ({ ...current, items: current.items.map((item, at) => (at === index ? { ...item, quantity } : item)) }));
  const setItem = (index: number, next: ReturnDraft['items'][number]) =>
    setDraft(current => ({ ...current, items: current.items.map((item, at) => (at === index ? next : item)) }));
  const removeItem = (index: number) =>
    setDraft(current => ({ ...current, items: current.items.filter((_, at) => at !== index) }));

  const needsNote = draft.reason === 'other' || (draft.saleLocalId === undefined && draft.noSale === true);
  const capOf = (productId?: string) => (productId ? returnable?.get(productId)?.max : undefined) ?? MAX_QUANTITY;

  return (
    <form className="informes-card informes-enter" onSubmit={event => { event.preventDefault(); onSave(); }} noValidate>
      <button type="button" className="informes-back" onClick={onCancel}>‹ Cancelar</button>
      <h2>{draft.id ? 'Editar informe de devolución' : 'Nuevo informe de devolución'}</h2>
      <StoreSearchSelect
        stores={sorted}
        value={draft.storeId}
        emptyText="Aún no tienes tiendas en el celular. Crea una desde «Visitas»."
        onChange={storeId => {
          const store = sorted.find(item => item.id === storeId);
          setDraft(current => (current.storeId === (store?.id ?? '')
            ? current
            : { ...current, storeId: store?.id ?? '', storeName: store?.name ?? '', items: [], saleLocalId: undefined, saleCreatedAt: undefined, saleTotal: undefined, noSale: false }));
        }}
      />
      <label className="informes-field">
        <span>Fecha</span>
        <input type="date" max={today} value={draft.reportDate} onChange={event => setDraft(current => ({ ...current, reportDate: event.target.value }))} />
      </label>
      <label className="informes-field">
        <span>Venta de origen</span>
        <select value={saleChoice} disabled={!draft.storeId} onChange={event => chooseSale(event.target.value)}>
          <option value="">{draft.storeId ? 'Elige la venta' : 'Primero elige la tienda'}</option>
          {draft.saleLocalId !== undefined && !chosenSale && (
            <option value={String(draft.saleLocalId)}>Venta #{draft.saleLocalId}</option>
          )}
          {sales.map(sale => (
            <option key={sale.saleLocalId} value={String(sale.saleLocalId)}>
              {`Venta #${sale.saleLocalId} · ${longDate(colombiaDay(sale.createdAt))} · ${formatMoney(sale.total)}`}
            </option>
          ))}
          <option value="none">Sin venta registrada</option>
        </select>
      </label>
      <label className="informes-field">
        <span>Motivo</span>
        <select value={draft.reason} onChange={event => setDraft(current => ({ ...current, reason: event.target.value as ReturnReason | '' }))}>
          <option value="">Elige el motivo</option>
          {RETURN_REASONS.filter(reason => reason !== 'regret' || canRegret || draft.reason === 'regret')
            .map(reason => <option key={reason} value={reason}>{RETURN_REASON_LABEL[reason]}</option>)}
        </select>
        {!canRegret && <small role="status" data-testid="no-regret-notice">{NO_REGRET_NOTICE}</small>}
      </label>

      {chosenSale && returnable && (
        <div className="informes-field">
          <span>Productos de la venta #{chosenSale.saleLocalId}</span>
          <ul className="informes-results" aria-label="Productos de la venta">
            {[...returnable.entries()].map(([productId, line]) => (
              <li key={productId}>
                <button type="button" disabled={isDecimalReturn(line, fractionalSales) ? (line.maxMilli ?? line.max * 1000) === 0 : line.max === 0} onClick={() => addFromSale(productId)}>
                  <span>{line.name} · se pueden devolver {isDecimalReturn(line, fractionalSales) ? formatQty(line.maxMilli ?? line.max * 1000) : line.max}</span><b aria-hidden="true">+</b>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!chosenSale && draft.saleLocalId === undefined && (
      <div className="informes-field">
        <span id="inf-prod-label">Productos devueltos</span>
        <input
          type="search" inputMode="search" autoComplete="off" aria-labelledby="inf-prod-label"
          placeholder="Busca por nombre o código" value={query} onChange={event => setQuery(event.target.value)}
        />
        {searching && <small className="informes-hint">Buscando…</small>}
        {found.length > 0 && (
          <ul className="informes-results" aria-label="Resultados">
            {found.map(product => (
              <li key={product.barcode}>
                <button type="button" onClick={() => add(product)}><span>{product.name}</span><b aria-hidden="true">+</b></button>
              </li>
            ))}
          </ul>
        )}
        {!searching && query.trim().length >= 2 && found.length === 0 && <small className="informes-hint">No hay productos con ese nombre en el catálogo del celular.</small>}
      </div>
      )}

      {draft.items.length > 0 && (
        <ul className="informes-items informes-items--edit" aria-label="Productos del informe">
          {draft.items.map((item, index) => (
            <li key={`${item.productId ?? item.name}-${index}`}>
              <span className="informes-items__name">{item.name}</span>
              {isDecimalReturn(item.productId ? returnable?.get(item.productId) : undefined, fractionalSales) ? (
                <ReturnQuantityField item={item} index={index} limit={returnable?.get(item.productId!)} decimals={decimals} onChange={next => setItem(index, next)} />
              ) : item.quantity_milli !== undefined ? (
                <b className="informes-num">× {formatQty(item.quantity_milli)}</b>
              ) : (
              <div className="informes-stepper">
                <button type="button" aria-label={`Menos ${item.name}`} disabled={item.quantity <= 1} onClick={() => setQuantity(index, Math.max(1, item.quantity - 1))}>−</button>
                <input
                  type="number" inputMode="numeric" min={1} step={1} aria-label={`Cantidad de ${item.name}`}
                  value={Number.isFinite(item.quantity) ? item.quantity : ''}
                  onChange={event => setQuantity(index, event.target.value === '' ? Number.NaN : Number(event.target.value))}
                />
                <button type="button" aria-label={`Más ${item.name}`} onClick={() => setQuantity(index, Math.min(capOf(item.productId), (Number.isFinite(item.quantity) ? item.quantity : 0) + 1))}>+</button>
              </div>
              )}
              <button type="button" className="informes-remove" aria-label={`Quitar ${item.name}`} onClick={() => removeItem(index)}>✕</button>
            </li>
          ))}
        </ul>
      )}

      <label className="informes-field">
        <span>Nota {needsNote ? '(obligatoria)' : '(opcional)'}</span>
        <textarea maxLength={NOTE_MAX} rows={3} value={draft.note} onChange={event => setDraft(current => ({ ...current, note: event.target.value }))} placeholder={needsNote ? 'Explica el motivo' : 'Detalles de la devolución'} />
      </label>
      <p className="informes-hint">No descuenta ni repone inventario: solo avisa a la oficina.</p>
      {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
      <button type="submit" className="informes-btn informes-btn--primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar informe'}</button>
    </form>
  );
}
