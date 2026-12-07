import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMockStoreAssignments } from '../../context/MockStoreAssignments';
import { useSettings } from '../../context/AppContext';
import type { NoSaleReason, VisitOutcome } from '../../types/workforce';
import {
  getMobileWorkerProfile,
  MOBILE_WORKER_ID,
} from '../../utils/mockWorkforce';
import {
  getAssignedStores,
  MOCK_STORES,
  type MockStore,
} from '../../utils/mockStores';
import {
  filterWorkerStoreReports,
  parseWorkerStoreReports,
  parseWorkerStoreReportExport,
  type WorkerStoreReport,
} from '../../utils/workerStoreReports';
import { formatMoney } from '../../utils/format';
import { WorkerStoreLocationMap } from './WorkerStoreLocationMap';
import './WorkerMobilePortal.css';

const REPORTS_STORAGE_KEY = `cashflow-worker-store-reports:${MOBILE_WORKER_ID}`;
const OUTCOME_LABEL: Record<VisitOutcome, string> = {
  invoiced: 'Venta realizada',
  closed: 'Local cerrado',
  no_sale: 'Sin venta',
  not_found: 'No encontrado',
  rescheduled: 'Reagendar visita',
};
const NO_SALE_REASON_LABEL: Record<NoSaleReason, string> = {
  closed: 'Local cerrado',
  has_stock: 'Tiene inventario',
  price: 'Precio',
  owner_absent: 'Dueño ausente',
  other: 'Otro motivo',
};
const NO_SALE_REASONS = Object.keys(NO_SALE_REASON_LABEL) as NoSaleReason[];

interface WorkerReportExport {
  schema_version: 1;
  business_name: string;
  exported_at: string;
  worker: { id: string; name: string };
  reports: (WorkerStoreReport & { store_name: string; store_address: string })[];
}

function todayInBogota(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function saveJson(value: unknown, fileName: string) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1_000);
}

export default function WorkerMobilePortal() {
  const { pathname } = useLocation();
  const { assignments } = useMockStoreAssignments();
  const { settings } = useSettings();
  const worker = getMobileWorkerProfile();
  const [reports, setReports] = useState<WorkerStoreReport[]>([]);
  const [storeQuery, setStoreQuery] = useState('');
  const [municipalityFilter, setMunicipalityFilter] = useState('Todas');
  const [openStoreMapId, setOpenStoreMapId] = useState<string | null>(null);
  const assignedStores = useMemo(
    () => getAssignedStores(MOCK_STORES, assignments, MOBILE_WORKER_ID),
    [assignments],
  );
  const assignedStoreIds = useMemo(
    () => new Set(assignedStores.map(store => store.id)),
    [assignedStores],
  );
  const municipalities = useMemo(
    () => [...new Set(assignedStores.map(store => store.municipality))]
      .sort((a, b) => a.localeCompare(b, 'es')),
    [assignedStores],
  );
  const visibleStores = useMemo(() => {
    const query = storeQuery.trim().toLocaleLowerCase('es');
    return assignedStores.filter(store => {
      const matchesQuery = !query
        || `${store.name} ${store.address} ${store.municipality}`
          .toLocaleLowerCase('es')
          .includes(query);
      return matchesQuery
        && (municipalityFilter === 'Todas' || store.municipality === municipalityFilter);
    });
  }, [assignedStores, municipalityFilter, storeQuery]);
  const [selectedStoreId, setSelectedStoreId] = useState(assignedStores[0]?.id ?? '');
  const [reportDate, setReportDate] = useState(todayInBogota);
  const [outcome, setOutcome] = useState<VisitOutcome | ''>('');
  const [noSaleReason, setNoSaleReason] = useState<NoSaleReason | ''>('');
  const [salesTotal, setSalesTotal] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setSelectedStoreId(current =>
      assignedStores.some(store => store.id === current)
        ? current
        : assignedStores[0]?.id ?? '',
    );
  }, [assignedStores]);

  useEffect(() => {
    try {
      const loaded = parseWorkerStoreReports(window.sessionStorage.getItem(REPORTS_STORAGE_KEY));
      setReports(filterWorkerStoreReports(loaded, MOBILE_WORKER_ID, assignedStoreIds));
    } catch (cause) {
      setError(`No se pudieron cargar los informes guardados: ${String(cause)}`);
    }
  }, [assignedStoreIds]);

  const selectedStore = assignedStores.find(store => store.id === selectedStoreId) ?? null;
  const ownReports = filterWorkerStoreReports(reports, worker.id, assignedStoreIds);
  const todayReports = ownReports.filter(report => report.report_date === todayInBogota());
  const section = pathname === '/worker-stores'
    ? 'stores'
    : pathname === '/worker-report'
      ? 'report'
      : pathname === '/worker-json'
        ? 'json'
        : 'profile';

  const persistReports = (nextReports: WorkerStoreReport[]) => {
    try {
      window.sessionStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify(nextReports));
      setReports(nextReports);
      return true;
    } catch (cause) {
      setError(`No se pudieron guardar los informes de esta sesión: ${String(cause)}`);
      return false;
    }
  };

  const submitReport = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!selectedStore || !assignedStoreIds.has(selectedStore.id)) {
      setError('Selecciona una tienda que tengas asignada.');
      return;
    }
    if (!outcome) {
      setError('Selecciona el resultado de la visita.');
      return;
    }
    const parsedTotal = salesTotal.trim() === '' ? null : Number(salesTotal);
    if (outcome === 'invoiced' && (parsedTotal === null || !Number.isFinite(parsedTotal) || parsedTotal <= 0)) {
      setError('Ingresa el total vendido para registrar una venta.');
      return;
    }
    if (outcome === 'no_sale' && !noSaleReason) {
      setError('Selecciona el motivo de la visita sin venta.');
      return;
    }

    const report: WorkerStoreReport = {
      worker_id: worker.id,
      store_id: selectedStore.id,
      report_date: reportDate,
      outcome,
      no_sale_reason: outcome === 'no_sale' ? noSaleReason as NoSaleReason : null,
      sales_total: outcome === 'invoiced' ? parsedTotal : null,
      notes: notes.trim(),
      submitted_at: new Date().toISOString(),
    };
    const next = [
      ...ownReports.filter(item =>
        item.store_id !== report.store_id || item.report_date !== report.report_date,
      ),
      report,
    ];
    if (!persistReports(next)) return;
    setNotice(`Informe guardado para ${selectedStore.name}.`);
    setOutcome('');
    setNoSaleReason('');
    setSalesTotal('');
    setNotes('');
  };

  const exportReports = () => {
    setError(null);
    try {
      const payload: WorkerReportExport = {
        schema_version: 1,
        business_name: settings.business_name,
        exported_at: new Date().toISOString(),
        worker: { id: worker.id, name: worker.name },
        reports: ownReports.map(report => {
          const store = assignedStores.find(item => item.id === report.store_id)!;
          return {
            ...report,
            store_name: store.name,
            store_address: `${store.address}, ${store.municipality}`,
          };
        }),
      };
      saveJson(payload, `informes-${worker.id}-${todayInBogota()}.json`);
    } catch (cause) {
      setError(`No se pudieron exportar los informes: ${String(cause)}`);
    }
  };

  const importReports = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const imported = parseWorkerStoreReportExport(parsed, worker.id, assignedStoreIds);
      const byDayAndStore = new Map(
        ownReports.map(report => [`${report.report_date}:${report.store_id}`, report]),
      );
      imported.forEach(report => byDayAndStore.set(
        `${report.report_date}:${report.store_id}`,
        report,
      ));
      const next = [...byDayAndStore.values()];
      if (!persistReports(next)) return;
      setNotice(`${imported.length} informe(s) propios importados.`);
    } catch (cause) {
      setError(`No se pudo importar el JSON: ${String(cause)}`);
    }
  };

  const renderedReports = [...ownReports]
    .sort((a, b) => b.report_date.localeCompare(a.report_date)
      || b.submitted_at.localeCompare(a.submitted_at))
    .slice(0, 10);

  return (
    <div className="worker-portal-page">
      {section === 'profile' && (
        <>
          <header className="worker-portal-heading">
            <h1>Mi perfil</h1>
            <p>Tu información y el resumen de tu ruta.</p>
          </header>
          <section className="worker-portal-card worker-portal-profile">
            <span className="worker-portal-avatar" aria-hidden="true">
              {worker.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toLocaleUpperCase()}
            </span>
            <div>
              <h2>{worker.name}</h2>
              <p>{worker.role}</p>
              <small>ID · {worker.id}</small>
            </div>
          </section>
          <div className="worker-portal-stats">
            <article><span>Tiendas asignadas</span><strong>{assignedStores.length}</strong></article>
            <article><span>Informes de hoy</span><strong>{todayReports.length}</strong></article>
          </div>
          <Link to="/worker-stores" className="worker-portal-card worker-portal-stores-link">
            <span>
              <strong>Mis tiendas</strong>
              <small>Ver las {assignedStores.length} tiendas asignadas</small>
            </span>
            <span className="worker-portal-stores-arrow" aria-hidden="true">→</span>
          </Link>
        </>
      )}

      {section === 'stores' && (
        <>
          <header className="worker-portal-heading worker-portal-stores-heading">
            <h1>Mis tiendas</h1>
            <p>Encuentra un punto de tu ruta y consulta su ubicación.</p>
          </header>
          {assignedStores.length === 0 ? (
            <p className="worker-portal-empty">No tienes tiendas asignadas.</p>
          ) : (
            <>
              <div className="worker-portal-store-overview">
                <strong>{assignedStores.length} tiendas</strong>
                <span>
                  {assignedStores.filter(store => !store.approximate).length} ubicaciones verificadas
                </span>
              </div>
              <label className="worker-portal-store-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  placeholder="Buscar tienda o municipio"
                  value={storeQuery}
                  onChange={event => setStoreQuery(event.target.value)}
                  aria-label="Buscar tienda o municipio"
                />
              </label>
              <div className="worker-portal-store-filters" role="group" aria-label="Filtrar por municipio">
                {['Todas', ...municipalities].map(municipality => (
                  <button
                    key={municipality}
                    type="button"
                    className={municipalityFilter === municipality ? 'is-selected' : ''}
                    aria-pressed={municipalityFilter === municipality}
                    onClick={() => setMunicipalityFilter(municipality)}
                  >
                    {municipality}
                  </button>
                ))}
              </div>
              <p className="worker-portal-store-result-count" aria-live="polite">
                Mostrando {visibleStores.length} de {assignedStores.length}
              </p>
              {visibleStores.length === 0 ? (
                <div className="worker-portal-empty" role="status">
                  <span>No encontramos tiendas con esos filtros.</span>
                  <button
                    type="button"
                    className="worker-portal-reset-filters"
                    onClick={() => {
                      setStoreQuery('');
                      setMunicipalityFilter('Todas');
                    }}
                  >
                    Limpiar búsqueda y filtros
                  </button>
                </div>
              ) : (
                <div className="worker-portal-store-list">
                  {visibleStores.map(store => (
                    <StoreCard
                      key={store.id}
                      store={store}
                      mapOpen={openStoreMapId === store.id}
                      onToggleMap={() => setOpenStoreMapId(current =>
                        current === store.id ? null : store.id,
                      )}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}

      {section === 'report' && (
        <>
          <header className="worker-portal-heading">
            <h1>Informe por tienda</h1>
            <p>Registra el resultado de la visita y las ventas, sin datos de costos.</p>
          </header>
          {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
          {notice && <p className="worker-portal-message" role="status">{notice}</p>}
          {assignedStores.length === 0 ? (
            <p className="worker-portal-empty">No tienes tiendas asignadas para reportar.</p>
          ) : (
            <section className="worker-portal-card">
              <form className="worker-portal-report-form" onSubmit={submitReport}>
                <label>
                  <span>Tienda asignada</span>
                  <select value={selectedStoreId} onChange={event => setSelectedStoreId(event.target.value)}>
                    {assignedStores.map(store => <option key={store.id} value={store.id}>{store.name} · {store.municipality}</option>)}
                  </select>
                </label>
                {selectedStore && (
                  <p className="worker-portal-selected-store">
                    {selectedStore.address}, {selectedStore.municipality}
                  </p>
                )}
                <label>
                  <span>Fecha de visita</span>
                  <input type="date" max={todayInBogota()} value={reportDate} onChange={event => setReportDate(event.target.value)} required />
                </label>
                <label>
                  <span>Resultado</span>
                  <select value={outcome} onChange={event => {
                    setOutcome(event.target.value as VisitOutcome | '');
                    if (event.target.value !== 'no_sale') setNoSaleReason('');
                    if (event.target.value !== 'invoiced') setSalesTotal('');
                  }} required>
                    <option value="">Selecciona el resultado</option>
                    {Object.entries(OUTCOME_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
                {outcome === 'no_sale' && (
                  <label>
                    <span>Motivo</span>
                    <select value={noSaleReason} onChange={event => setNoSaleReason(event.target.value as NoSaleReason | '')} required>
                      <option value="">Selecciona el motivo</option>
                      {NO_SALE_REASONS.map(reason => (
                        <option key={reason} value={reason}>{NO_SALE_REASON_LABEL[reason]}</option>
                      ))}
                    </select>
                  </label>
                )}
                {outcome === 'invoiced' && (
                  <label>
                    <span>Total vendido (COP)</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={salesTotal}
                      onChange={event => setSalesTotal(event.target.value)}
                      required
                    />
                  </label>
                )}
                <label>
                  <span>Observaciones</span>
                  <textarea maxLength={500} value={notes} onChange={event => setNotes(event.target.value)} placeholder="Detalles de la visita (opcional)" />
                </label>
                <button className="worker-portal-primary" type="submit">Guardar informe</button>
              </form>
            </section>
          )}
          {renderedReports.length > 0 && (
            <section className="worker-portal-card">
              <div className="worker-portal-section-heading">
                <h2>Mis informes recientes</h2>
                <span>Últimos {renderedReports.length}</span>
              </div>
              <div className="worker-portal-report-list">
                {renderedReports.map(report => {
                  const store = assignedStores.find(item => item.id === report.store_id)!;
                  return (
                    <article key={`${report.report_date}:${report.store_id}`}>
                      <div>
                        <strong>{store.name}</strong>
                        <small>{report.report_date} · {OUTCOME_LABEL[report.outcome]}</small>
                        {report.no_sale_reason && <small>Motivo: {NO_SALE_REASON_LABEL[report.no_sale_reason]}</small>}
                        {report.notes && <small>{report.notes}</small>}
                      </div>
                      {report.sales_total !== null && <b>{formatMoney(report.sales_total * 100)}</b>}
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      {section === 'json' && (
        <>
          <header className="worker-portal-heading">
            <h1>Importar / exportar JSON</h1>
            <p>Solo se aceptan informes de tu perfil y de tus tiendas asignadas.</p>
          </header>
          {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
          {notice && <p className="worker-portal-message" role="status">{notice}</p>}
          <section className="worker-portal-card worker-portal-transfer">
            <strong>{ownReports.length} informe(s) propios disponibles</strong>
            <button type="button" className="worker-portal-primary" onClick={exportReports} disabled={ownReports.length === 0}>
              Exportar mis informes
            </button>
            <label className="worker-portal-file">
              <span>Importar JSON de mis informes</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={event => {
                  void importReports(event.currentTarget.files?.[0]);
                  event.currentTarget.value = '';
                }}
              />
            </label>
          </section>
        </>
      )}
      {section !== 'report' && section !== 'json' && error && (
        <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>
      )}
    </div>
  );
}

function StoreCard({
  store,
  mapOpen,
  onToggleMap,
}: {
  store: MockStore;
  mapOpen: boolean;
  onToggleMap: () => void;
}) {
  return (
    <article className="worker-portal-card worker-portal-store">
      <div className="worker-portal-store-info">
        <h2>{store.name}</h2>
        <p>{store.address}, {store.municipality}</p>
        <span className={`worker-portal-location-badge${store.approximate ? ' is-approximate' : ''}`}>
          {store.approximate ? 'Ubicación aproximada' : 'Ubicación verificada'}
        </span>
      </div>
      <button
        type="button"
        className="worker-portal-map-button"
        aria-expanded={mapOpen}
        aria-label={`${mapOpen ? 'Ocultar' : 'Ver'} mapa de ${store.name}`}
        onClick={onToggleMap}
      >
        <span aria-hidden="true">⌖</span>
        {mapOpen ? 'Ocultar' : 'Ver mapa'}
      </button>
      {mapOpen && <WorkerStoreLocationMap store={store} />}
    </article>
  );
}
