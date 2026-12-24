import { useEffect, useMemo, useState } from 'react';
import { leaveStore, listReports, listSales } from '../../services/mobileApp.service';
import { arrive, currentVisit, departedStoreIds, setNoSaleReason } from '../../utils/visitLog';
import type { NoSaleReason } from '../../types/workforce';
import { useRouteScope } from '../../hooks/useRouteScope';
import { RouteScopeToggle } from './RouteScopeToggle';
import { nextRouteStore } from '../../utils/routeOrder';
import { clockTime } from '../../utils/workday';
import { bogotaIso } from '../../utils/mobileWorkday';
import { colombiaDay } from '../../utils/liveDay';
import type { RouteStore } from '../../utils/routeStores';
import { pickStores } from '../../utils/storePicker';
import { ActionButton } from '../ui/ActionButton';
import { playFeedback } from '../../utils/actionFeedback';
import { useStoreDebts } from '../../hooks/useStoreDebts';
import { StoreDebtChip } from './StoreDebt';

/** Con pocas tiendas se ven todas de un vistazo y el buscador sobra. */
const SEARCH_FROM = 6;

/** Motivos de «sin venta» a un toque (los mismos valores que ya viajan en la visita). */
const NO_SALE_CHIPS: readonly { reason: NoSaleReason; label: string }[] = [
  { reason: 'closed', label: 'Cerrado' },
  { reason: 'has_stock', label: 'Tiene stock' },
  { reason: 'price', label: 'Precio' },
  { reason: 'owner_absent', label: 'Dueño ausente' },
  { reason: 'other', label: 'Otro' },
];

interface Props {
  stores: RouteStore[];
  workerId: string;
  onSelect: (storeId: string) => void;
}

export function StorePicker({ stores, workerId, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [municipality, setMunicipality] = useState('');
  const debts = useStoreDebts();
  const { routeIds, today, scope, noToday, setScope } = useRouteScope(workerId, stores);
  // Tiendas de las que ya se salió hoy (con o sin venta): «siguiente negocio» las salta.
  const [departedTick, setDepartedTick] = useState(0);
  const [reasonAsk, setReasonAsk] = useState<{ storeId: string; arrivedAt: string; name: string } | null>(null);
  const [visited, setVisited] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let current = true;
    const today = colombiaDay(Date.now());
    void Promise.all([
      listSales({ status: 'completed', date_from: today, date_to: today, page_size: 500 }),
      listReports(workerId, today),
    ]).then(([sales, reports]) => {
      if (!current) return;
      setVisited(new Set([
        ...sales.data.flatMap(sale => sale.store_id ? [sale.store_id] : []),
        ...reports.filter(report => report.report_date === today).map(report => report.store_id),
      ]));
    }).catch(() => { /* La marca es informativa; se puede vender igual. */ });
    return () => { current = false; };
  }, [workerId]);

  const [open, setOpen] = useState(() => currentVisit());
  const [leftNotice, setLeftNotice] = useState<string | null>(null);
  const openStore = stores.find(store => store.id === open?.storeId);

  const select = (storeId: string) => {
    arrive(storeId);
    onSelect(storeId);
  };

  const leave = async (storeId: string): Promise<string> => {
    const today = colombiaDay(Date.now());
    // Se consulta al salir: la venta puede haberse registrado hace un momento.
    const [sales, reports] = await Promise.all([
      listSales({ status: 'completed', date_from: today, date_to: today, page_size: 500 }),
      listReports(workerId, today),
    ]);
    const report = reports.find(item => item.report_date === today && item.store_id === storeId);
    // Solo lo vendido en esta visita: pudo haber comprado en una anterior.
    const since = Date.parse(open?.arrivedAt ?? '');
    const sold = sales.data.some(sale => sale.store_id === storeId && Date.parse(sale.created_at) >= since);
    const outcome = sold ? 'invoiced' : report?.outcome ?? 'no_sale';
    leaveStore(storeId, { outcome, noSaleReason: outcome === 'no_sale' ? report?.no_sale_reason ?? 'other' : null });
    setOpen(currentVisit());
    setDepartedTick(tick => tick + 1);
    // Sin venta y sin informe: se pregunta el motivo con chips (se queda «otro» si no se contesta).
    setReasonAsk(outcome === 'no_sale' && !report && open
      ? { storeId, arrivedAt: open.arrivedAt, name: stores.find(store => store.id === storeId)?.name ?? 'la tienda' }
      : null);
    // El botón desaparece al salir: el resultado y el sonido se dan aquí.
    const message = `Saliste de ${stores.find(store => store.id === storeId)?.name ?? 'la tienda'}: ${outcome === 'invoiced' ? 'con venta' : 'sin venta'}.`;
    setLeftNotice(message);
    playFeedback('success');
    return message;
  };

  const municipalities = useMemo(
    () => [...new Set(stores.map(store => store.municipality).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es')),
    [stores],
  );
  const todayIds = useMemo(() => new Set(today.map(store => store.id)), [today]);
  const scoped = scope === 'today' ? today : stores;
  const shown = useMemo(
    () => pickStores(stores, { query, municipality, visited, routeIds, onlyIds: scope === 'today' ? todayIds : undefined }),
    [stores, query, municipality, visited, routeIds, scope, todayIds],
  );
  const next = useMemo(() => {
    const attended = new Set([...visited, ...departedStoreIds(colombiaDay(Date.now()), colombiaDay)]);
    return nextRouteStore(stores, routeIds, attended, open?.storeId);
    // departedTick fuerza releer el registro de visitas tras «Ya salí».
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stores, routeIds, visited, open, departedTick]);
  const done = scoped.filter(store => visited.has(store.id)).length;

  return (
    <>
      {open && openStore && (
        <div className="sales-where-open">
          <span>Estás en <strong>{openStore.name}</strong> desde las {clockTime(bogotaIso(open.arrivedAt))}</span>
          <ActionButton label="Ya salí" pendingLabel="Saliendo…" onAction={() => leave(open.storeId)} />
        </div>
      )}
      {reasonAsk && !open && (
        <div className="sales-where-reason" role="group" aria-label="Motivo de la visita sin venta">
          <strong>¿Por qué no hubo venta en {reasonAsk.name}?</strong>
          <div className="sales-where-reason-chips">
            {NO_SALE_CHIPS.map(chip => (
              <ActionButton
                key={chip.reason}
                className="sales-where-reason-chip"
                label={chip.label}
                pendingLabel="Guardando…"
                inlineMessage={false}
                onAction={() => {
                  const saved = setNoSaleReason(reasonAsk.storeId, reasonAsk.arrivedAt, chip.reason);
                  setReasonAsk(null);
                  if (!saved) {
                    const message = 'No se pudo guardar el motivo: la visita ya se envió.';
                    setLeftNotice(message);
                    return { message, failed: true };
                  }
                  setLeftNotice(`${leftNotice ?? 'Saliste'} Motivo: ${chip.label}.`);
                  return `Motivo guardado: ${chip.label}`;
                }}
              />
            ))}
          </div>
        </div>
      )}
      {!open && next && (
        <ActionButton
          className="sales-where-next"
          label={`Siguiente negocio: ${next.name}`}
          pendingLabel="Abriendo…"
          inlineMessage={false}
          onAction={() => { select(next.id); return `Abriendo ${next.name}`; }}
        />
      )}
      {!open && leftNotice && <p className="sales-where-count" role="status"><span aria-hidden="true">✓ </span>{leftNotice}</p>}
      <RouteScopeToggle scope={scope} todayCount={today.length} allCount={stores.length} noToday={noToday} onChange={setScope} />
      {stores.length >= SEARCH_FROM && (
        <div className="sales-where-tools">
          <input
            type="search"
            className="form-input"
            placeholder="Buscar tienda, teléfono o barrio"
            aria-label="Buscar tienda, teléfono o barrio"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          {municipalities.length > 1 && (
            <div className="sales-where-chips" role="group" aria-label="Filtrar por municipio">
              {['', ...municipalities].map(name => (
                <button type="button" key={name} aria-pressed={municipality === name} onClick={() => setMunicipality(name)}>
                  {name || 'Todos'}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <p className="sales-where-count" aria-live="polite">
        {shown.length === scoped.length ? `${scoped.length} tiendas` : `${shown.length} de ${scoped.length}`}
        {done > 0 && ` · ${done} atendidas hoy`}
      </p>
      <ul className="sales-where-list">
        {shown.map(store => (
          <li key={store.id}>
            <button type="button" onClick={() => select(store.id)}>
              <strong>{store.name}</strong>
              {visited.has(store.id) && <em>Atendida</em>}
              {debts.get(store.id) && <StoreDebtChip debt={debts.get(store.id)!} />}
              <span>{[store.address, store.municipality].filter(Boolean).join(' · ')}</span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p>No hay tiendas con esa búsqueda.</p>}
    </>
  );
}
