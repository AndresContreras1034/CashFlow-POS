import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMockStoreAssignments } from '../../context/MockStoreAssignments';
import { useSettings } from '../../context/AppContext';
import type { NoSaleReason, VisitOutcome } from '../../types/workforce';
import { getWorkerProfile } from '../../utils/workerProfile';
import { saveJsonFile } from '../../utils/saveFile';
import { isMobileApp } from '../../utils/mobileMode';
import {
  getAssignedStores,
  type MockStore,
} from '../../utils/mockStores';
import {
  filterWorkerStoreReports,
  parseWorkerStoreReports,
  parseWorkerStoreReportExport,
  type WorkerStoreReport,
} from '../../utils/workerStoreReports';
import { formatMoney } from '../../utils/format';
import { buildGoogleMapsRouteSegments } from '../../utils/googleMapsRoute';
import { WorkerStoreLocationMap } from './WorkerStoreLocationMap';
import { WorkerDayPanel } from './WorkerDayPanel';
import { getPendingSummary } from '../../services/mobileApp.service';
import './WorkerMobilePortal.css';

const reportsStorageKey = () => `cashflow-worker-store-reports:${getWorkerProfile().id}`;
const OUTCOME_LABEL: Record<VisitOutcome, string> = {
  invoiced: 'Venta realizada',
  closed: 'Local cerrado',
  no_sale: 'Sin venta',
  not_found: 'No encontrado',
  rescheduled: 'Reagendar visita',
};
const REPORT_OUTCOMES: Exclude<VisitOutcome, 'invoiced'>[] = [
  'closed',
  'no_sale',
  'not_found',
  'rescheduled',
];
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

export default function WorkerMobilePortal() {
  const { pathname } = useLocation();
  const { assignments, stores, addStore } = useMockStoreAssignments();
  const { settings } = useSettings();
  const [worker] = useState(getWorkerProfile);
  const [reports, setReports] = useState<WorkerStoreReport[]>([]);
  const [storeQuery, setStoreQuery] = useState('');
  const [municipalityFilter, setMunicipalityFilter] = useState('Todas');
  const [openStoreMapId, setOpenStoreMapId] = useState<string | null>(null);
  const assignedStores = useMemo(
    () => getAssignedStores(stores, assignments, worker.id),
    [stores, assignments],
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
  const routeSegments = useMemo(
    () => buildGoogleMapsRouteSegments(assignedStores),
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
  const [outcome, setOutcome] = useState<Exclude<VisitOutcome, 'invoiced'> | ''>('');
  const [noSaleReason, setNoSaleReason] = useState<NoSaleReason | ''>('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [createStoreOpen, setCreateStoreOpen] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreAddress, setNewStoreAddress] = useState('');
  const [newStoreMunicipality, setNewStoreMunicipality] = useState('');
  const [newStoreCoordinates, setNewStoreCoordinates] = useState<[number, number]>([4.59, -74.49]);
  const [newStoreLocationMarked, setNewStoreLocationMarked] = useState(false);
  const [createStoreError, setCreateStoreError] = useState<string | null>(null);
  const selectNewStoreLocation = useCallback((coordinates: [number, number]) => {
    setNewStoreCoordinates(coordinates);
    setNewStoreLocationMarked(true);
  }, []);
  const locationPreview = useMemo<MockStore>(() => ({
    id: 'new-store-location-preview',
    name: 'Nueva tienda',
    address: 'Ubicación seleccionada en el mapa',
    municipality: 'Colombia',
    coordinates: newStoreCoordinates,
  }), [newStoreCoordinates]);

  useEffect(() => {
    setSelectedStoreId(current =>
      assignedStores.some(store => store.id === current)
        ? current
        : assignedStores[0]?.id ?? '',
    );
  }, [assignedStores]);

  useEffect(() => {
    try {
      const loaded = parseWorkerStoreReports(window.localStorage.getItem(reportsStorageKey()));
      setReports(filterWorkerStoreReports(loaded, worker.id, assignedStoreIds));
    } catch (cause) {
      setError(`No se pudieron cargar los informes guardados: ${String(cause)}`);
    }
  }, [assignedStoreIds]);

  const selectedStore = assignedStores.find(store => store.id === selectedStoreId) ?? null;
  const ownReports = useMemo(
    () => filterWorkerStoreReports(reports, worker.id, assignedStoreIds),
    [reports, worker.id, assignedStoreIds],
  );
  const todayReports = ownReports.filter(report => report.report_date === todayInBogota());
  const [pending, setPending] = useState<Awaited<ReturnType<typeof getPendingSummary>> | null>(null);
  useEffect(() => {
    if (!isMobileApp()) return;
    void getPendingSummary(ownReports)
      .then(setPending)
      .catch(cause => setError(String(cause)));
  }, [ownReports]);
  const section = pathname === '/worker-stores'
    ? 'stores'
    : pathname === '/worker-report'
      ? 'report'
      : pathname === '/worker-json'
        ? 'json'
        : 'profile';

  const persistReports = (nextReports: WorkerStoreReport[]) => {
    try {
      window.localStorage.setItem(reportsStorageKey(), JSON.stringify(nextReports));
      setReports(nextReports);
      return true;
    } catch (cause) {
      setError(`No se pudieron guardar los informes: ${String(cause)}`);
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
      sales_total: null,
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
    setNotes('');
  };

  const submitNewStore = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreateStoreError(null);
    const name = newStoreName.trim();
    const address = newStoreAddress.trim();
    const municipality = newStoreMunicipality.trim();
    if (!name || !address || !municipality) {
      setCreateStoreError('Completa el nombre, la dirección y el municipio.');
      return;
    }
    if (!newStoreLocationMarked) {
      setCreateStoreError('Marca la ubicación de la tienda en el mapa.');
      return;
    }

    const store: MockStore = {
      id: `store-${crypto.randomUUID()}`,
      name,
      address,
      municipality,
      coordinates: newStoreCoordinates,
    };
    addStore(store, worker.id);
    setSelectedStoreId(store.id);
    setCreateStoreOpen(false);
    setNewStoreName('');
    setNewStoreAddress('');
    setNewStoreMunicipality('');
    setNewStoreLocationMarked(false);
    setNotice(`${store.name} se creó y quedó asignada a tu ruta.`);
  };

  const exportReports = async () => {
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
      await saveJsonFile(`informes-${worker.id}-${todayInBogota()}.json`, payload);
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
          <header className="worker-portal-heading worker-portal-home-heading">
            <span className="worker-portal-eyebrow">RESUMEN DE RUTA</span>
            <h1>Hola, {worker.name.split(/\s+/)[0]}</h1>
            <p>Este es tu avance de hoy.</p>
          </header>
          <section className="worker-portal-card worker-portal-profile">
            <span className="worker-portal-avatar" aria-hidden="true">
              {worker.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toLocaleUpperCase()}
            </span>
            <div className="worker-portal-profile-info">
              <h2>{worker.name}</h2>
              <p>{worker.role}</p>
              <span className="worker-portal-id">ID de vendedor <strong>{worker.id}</strong></span>
            </div>
          </section>
          {pending && (pending.sales > 0 || pending.reports > 0) && (
            <Link to="/worker-json" className="worker-portal-pending">
              <span>
                <strong>Tienes información sin enviar</strong>
                <small>
                  {pending.sales} venta(s) · {formatMoney(pending.total)} · {pending.reports} informe(s)
                </small>
              </span>
              <b>Cerrar jornada ›</b>
            </Link>
          )}
          <div className="worker-portal-stats">
            <article>
              <span className="worker-portal-stat-icon" aria-hidden="true">⌖</span>
              <span className="worker-portal-stat-label">Tiendas asignadas</span>
              <strong>{assignedStores.length}</strong>
              <small>Puntos en tu ruta</small>
            </article>
            <article>
              <span className="worker-portal-stat-icon worker-portal-stat-icon--report" aria-hidden="true">✓</span>
              <span className="worker-portal-stat-label">Visitas de hoy</span>
              <strong>{todayReports.length}</strong>
              <small>Informes registrados</small>
            </article>
          </div>
          <section className="worker-portal-quick-actions" aria-label="Accesos rápidos">
            <Link to="/sales" className="worker-portal-quick-action worker-portal-quick-action--primary">
              <span className="worker-portal-quick-icon" aria-hidden="true">$</span>
              <span><strong>Nueva venta</strong><small>Registrar una venta</small></span>
              <span className="worker-portal-quick-arrow" aria-hidden="true">→</span>
            </Link>
            <Link to="/worker-report" className="worker-portal-quick-action">
              <span className="worker-portal-quick-icon worker-portal-quick-icon--report" aria-hidden="true">✓</span>
              <span><strong>Registrar visita</strong><small>Actualizar tu recorrido</small></span>
              <span className="worker-portal-quick-arrow" aria-hidden="true">→</span>
            </Link>
          </section>
          <Link to="/worker-stores" className="worker-portal-card worker-portal-stores-link">
            <span className="worker-portal-stores-copy">
              <span className="worker-portal-stores-icon" aria-hidden="true">⌖</span>
              <span>
                <strong>Mis tiendas</strong>
                <small>Explora tus {assignedStores.length} puntos asignados</small>
              </span>
            </span>
            <span className="worker-portal-stores-arrow" aria-hidden="true">›</span>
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
                <div className="worker-portal-store-overview-copy">
                  <strong>{assignedStores.length} tiendas</strong>
                  <span>
                    {assignedStores.filter(store => !store.approximate).length} verificadas
                    {routeSegments.length > 0 && ` · ${routeSegments.length} etapas`}
                  </span>
                </div>
                {routeSegments[0] && (
                  <a
                    className="worker-portal-route-button"
                    href={routeSegments[0].url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Abrir etapa 1 de ${routeSegments.length} en Google Maps`}
                  >
                    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path d="M5 19.5 9.5 18l5 2 4.5-1.5V5.5L14.5 7l-5-2L5 6.5v13Z" />
                      <path d="M9.5 5v13M14.5 7v13M7.2 9.2h.1M7.2 12.2h.1" />
                    </svg>
                    Hacer ruta · 1/{routeSegments.length}
                  </a>
                )}
              </div>
              {routeSegments.length === 0 && (
                <p className="worker-portal-route-error" role="status">
                  No se pudo crear la ruta. Revisa las coordenadas de las tiendas asignadas.
                </p>
              )}
              {routeSegments.length > 1 && (
                <details className="worker-portal-route-stages">
                  <summary>
                    <span>Ruta completa · abre cada etapa en orden</span>
                    <strong>{routeSegments.length} etapas</strong>
                  </summary>
                  <ol>
                    {routeSegments.map((segment, index) => (
                      <li key={`${segment.destination.name}-${index}`}>
                        <div>
                          <strong>Etapa {index + 1}</strong>
                          <span>{segment.origin?.name ?? 'Tu ubicación'} → {segment.destination.name}</span>
                          <small>{segment.stores.length} tiendas en este tramo</small>
                        </div>
                        <a href={segment.url} target="_blank" rel="noopener noreferrer">
                          Abrir
                        </a>
                      </li>
                    ))}
                  </ol>
                  <p>
                    En Google Maps móvil cada tramo admite 5 ubicaciones. Abre estas etapas en orden
                    para recorrer las {assignedStores.length} tiendas.
                  </p>
                </details>
              )}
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
            <p>Registra el resultado de la visita. Las ventas se capturan desde Ventas.</p>
          </header>
          {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
          {notice && <p className="worker-portal-message" role="status">{notice}</p>}
          <button
            type="button"
            className="worker-portal-primary worker-portal-create-store-toggle"
            aria-expanded={createStoreOpen}
            onClick={() => {
              setCreateStoreOpen(current => !current);
              setCreateStoreError(null);
            }}
          >
            {createStoreOpen ? 'Cancelar nueva tienda' : '+ Crear tienda'}
          </button>
          {createStoreOpen && (
            <section className="worker-portal-card">
              <div className="worker-portal-section-heading">
                <h2>Nueva tienda</h2>
                <span>Se asignará a tu ruta.</span>
              </div>
              <form className="worker-portal-report-form" onSubmit={submitNewStore}>
                <label>
                  <span>Nombre</span>
                  <input
                    value={newStoreName}
                    onChange={event => setNewStoreName(event.target.value)}
                    maxLength={100}
                    required
                  />
                </label>
                <label>
                  <span>Dirección</span>
                  <input
                    value={newStoreAddress}
                    onChange={event => setNewStoreAddress(event.target.value)}
                    maxLength={160}
                    required
                  />
                </label>
                <label>
                  <span>Municipio</span>
                  <input
                    value={newStoreMunicipality}
                    onChange={event => setNewStoreMunicipality(event.target.value)}
                    maxLength={80}
                    required
                  />
                </label>
                <div className="worker-portal-location-picker">
                  <strong>Ubicación</strong>
                  <p>Toca el mapa para marcar dónde está la tienda.</p>
                  <WorkerStoreLocationMap
                    store={locationPreview}
                    onLocationSelect={selectNewStoreLocation}
                  />
                  <small>
                    {newStoreLocationMarked
                      ? `${newStoreCoordinates[0].toFixed(6)}, ${newStoreCoordinates[1].toFixed(6)}`
                      : 'Ubicación sin marcar'}
                  </small>
                </div>
                {createStoreError && (
                  <p className="worker-portal-message worker-portal-message--error" role="alert">
                    {createStoreError}
                  </p>
                )}
                <button className="worker-portal-primary" type="submit">
                  Crear y asignar a mi ruta
                </button>
              </form>
            </section>
          )}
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
                    setOutcome(event.target.value as Exclude<VisitOutcome, 'invoiced'> | '');
                    if (event.target.value !== 'no_sale') setNoSaleReason('');
                  }} required>
                    <option value="">Selecciona el resultado</option>
                    {REPORT_OUTCOMES.map(value => (
                      <option key={value} value={value}>{OUTCOME_LABEL[value]}</option>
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
            <h1>Mi jornada</h1>
            <p>Envía tus ventas y visitas, y recibe el inventario actualizado.</p>
          </header>
          <WorkerDayPanel worker={worker} reports={ownReports} stores={stores} />
          {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
          {notice && <p className="worker-portal-message" role="status">{notice}</p>}
          <section className="worker-portal-card worker-portal-transfer">
            <div className="worker-portal-section-heading">
              <h2>Copia de mis informes</h2>
              <span>Opcional</span>
            </div>
            <strong>{ownReports.length} informe(s) propios disponibles</strong>
            <button type="button" className="worker-portal-primary" onClick={() => void exportReports()} disabled={ownReports.length === 0}>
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
