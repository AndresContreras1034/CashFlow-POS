import { loadSyncState } from '../../utils/driveSync';
import { isDriveLink } from '../../utils/driveLink';
import { useBackToClose } from '../../hooks/useBackToClose';
import { StoreSearchSelect } from '../sales/StoreSearchSelect';
import { SyncDot } from './SyncDot';
import { ActionButton } from '../ui/ActionButton';
import { SubmitActionButton, useSubmitAction } from '../ui/SubmitActionButton';
import { newIdempotencyKey } from '../../utils/debts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { errorMessage } from '../../utils/audit';
import { useStoreAssignments } from '../../context/StoreAssignments';
import { useSettings } from '../../context/AppContext';
import type { NoSaleReason, VisitOutcome } from '../../types/workforce';
import { getWorkerProfile } from '../../utils/workerProfile';
import { saveJsonFile } from '../../utils/saveFile';
import { isMobileApp } from '../../utils/mobileMode';
import { useRouteScope } from '../../hooks/useRouteScope';
import { RouteScopeToggle } from '../sales/RouteScopeToggle';
import { orderByRoute } from '../../utils/routeOrder';
import { storeKey,
  BUSINESS_TYPES,
  getAssignedStores,
  type RouteStore,
} from '../../utils/routeStores';
import {
  filterWorkerStoreReports,
  latestReports,
  parseWorkerStoreReports,
  parseWorkerStoreReportExport,
  type WorkerStoreReport,
} from '../../utils/workerStoreReports';
import { formatMoney } from '../../utils/format';
import { parseStorePhone } from '../../utils/whatsappShare';
import { buildGoogleMapsRouteSegments } from '../../utils/googleMapsRoute';
import { WorkerStoreLocationMap } from './WorkerStoreLocationMap';
import { useToday } from './useToday';
import { WorkerDayPanel } from './WorkerDayPanel';
import { staleWarning, staleWorkdays } from '../../utils/unconfirmed';
import { canSpeak } from '../../training/narration';
import { Icon } from '../../training/icons';
import {
  CLAVE_ULTIMO_MUNICIPIO, MUNICIPIOS, OTRO_MUNICIPIO, municipioFinal, municipioInicial, valorSelector,
} from '../../utils/municipios';
import { readStored, writeStored } from '../../utils/mobileStorage';
import { countReports, getPendingSummary, listReports, listSales, saveReports } from '../../services/mobileApp.service';
import { MobileBackupCard } from './MobileBackupCard';
import { NavModeSetting } from '../layout/NavModeSetting';
import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import { FeedbackSoundSetting } from '../layout/FeedbackSoundSetting';
import { AccessibilitySettings } from '../layout/AccessibilitySettings';
import { exportName, unusedName } from '../../utils/exportName';
import { EmptyState } from '../ui/EmptyState';
import { InformesTabs, parseInformesSection } from '../informes/InformesTabs';
import { ReturnsSection } from '../informes/ReturnsSection';
import { WeekSection } from '../informes/WeekSection';
import { SummarySection } from '../informes/SummarySection';
import { TodaySection } from '../informes/TodaySection';
import { AgendaSection } from '../informes/AgendaSection';
import { useTodayRole } from '../informes/useTodayRole';
import '../informes/informes.css';
import './WorkerMobilePortal.css';

const storeCount = (count: number) => `${count} ${count === 1 ? 'tienda' : 'tiendas'}`;
const stageCount = (count: number) => `${count} ${count === 1 ? 'etapa' : 'etapas'}`;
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
  const [searchParams] = useSearchParams();
  // ROL-04: el rol de HOY (con `rolePerDay` apagada = el `role` de la agenda de siempre). `both` ve todo: sin filtro de pestañas.
  const todayRole = useTodayRole();
  const agendaRole = todayRole === 'both' ? undefined : todayRole;
  const informesSection = parseInformesSection(searchParams.get('s'), agendaRole);
  const { assignments, stores, addStore } = useStoreAssignments();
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
    // Una tienda sin ubicación llega en 0,0: no entra en la ruta del mapa.
    () => buildGoogleMapsRouteSegments(assignedStores.filter(store => store.coordinates[0] !== 0 || store.coordinates[1] !== 0)),
    [assignedStores],
  );
  const { routeIds, today: routeToday, scope: routeScope, noToday: noRouteToday, setScope: setRouteScope } = useRouteScope(worker.id, assignedStores);
  const scopedStores = routeScope === 'today' ? routeToday : assignedStores;
  const visibleStores = useMemo(() => {
    const query = storeQuery.trim().toLocaleLowerCase('es');
    // Con agenda del día, «Mis tiendas» sigue el orden de la ruta; sin agenda, el de siempre.
    return orderByRoute(scopedStores, routeIds).filter(store => {
      const matchesQuery = !query
        || `${store.name} ${store.address} ${store.municipality}`
          .toLocaleLowerCase('es')
          .includes(query);
      return matchesQuery
        && (municipalityFilter === 'Todas' || store.municipality === municipalityFilter);
    });
  }, [scopedStores, municipalityFilter, storeQuery, routeIds]);
  const [selectedStoreId, setSelectedStoreId] = useState(assignedStores[0]?.id ?? '');
  // Vacía = hoy, calculado al guardar: la pantalla abierta de un día para otro no se queda en ayer.
  const [pickedDate, setReportDate] = useState('');
  const reportDate = pickedDate || todayInBogota();
  const [outcome, setOutcome] = useState<Exclude<VisitOutcome, 'invoiced'> | ''>('');
  const [noSaleReason, setNoSaleReason] = useState<NoSaleReason | ''>('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importingReports, setImportingReports] = useState(false);
  const [createStoreOpen, setCreateStoreOpen] = useState(false);
  useBackToClose(createStoreOpen && isMobileApp(), () => setCreateStoreOpen(false));
  const [newStoreName, setNewStoreName] = useState('');
  const [newStoreAddress, setNewStoreAddress] = useState('');
  const [newStoreMunicipality, setNewStoreMunicipality] = useState('');
  const [newStoreMunicipalityOther, setNewStoreMunicipalityOther] = useState('');
  const [newStoreCoordinates, setNewStoreCoordinates] = useState<[number, number]>([4.59, -74.49]);
  const [newStorePhone, setNewStorePhone] = useState('');
  const [newStoreContact, setNewStoreContact] = useState('');
  const [newStoreNeighborhood, setNewStoreNeighborhood] = useState('');
  const [newStoreType, setNewStoreType] = useState('');
  const [newStoreLocationMarked, setNewStoreLocationMarked] = useState(false);
  const [createStoreError, setCreateStoreError] = useState<string | null>(null);
  const selectNewStoreLocation = useCallback((coordinates: [number, number]) => {
    setNewStoreCoordinates(coordinates);
    setNewStoreLocationMarked(true);
  }, []);
  const locationPreview = useMemo<RouteStore>(() => ({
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
    const load = async () => isMobileApp()
      ? listReports(worker.id, todayInBogota())
      : parseWorkerStoreReports(window.localStorage.getItem(reportsStorageKey()));
    let cancelled = false;
    void load()
      .then(loaded => {
        if (!cancelled) setReports(filterWorkerStoreReports(loaded, worker.id, assignedStoreIds));
      })
      .catch(cause => {
        if (!cancelled) setError(`No se pudieron cargar los informes guardados: ${errorMessage(cause)}`);
      });
    return () => { cancelled = true; };
  }, [assignedStoreIds]);

  const selectedStore = assignedStores.find(store => store.id === selectedStoreId) ?? null;
  const ownReports = useMemo(
    () => filterWorkerStoreReports(reports, worker.id, assignedStoreIds),
    [reports, worker.id, assignedStoreIds],
  );
  // En el celular `ownReports` no trae todo el historial; el total se cuenta aparte.
  const [storedReports, setStoredReports] = useState(0);
  useEffect(() => {
    if (!isMobileApp()) return;
    let cancelled = false;
    void countReports(worker.id)
      .then(total => { if (!cancelled) setStoredReports(total); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [reports, worker.id]);
  const reportCount = isMobileApp() ? storedReports : ownReports.length;
  /** Todos los informes propios, para exportarlos o combinarlos. */
  const allOwnReports = async () => isMobileApp()
    ? filterWorkerStoreReports(await listReports(worker.id), worker.id, assignedStoreIds)
    : ownReports;
  // La fecha se calcula una vez: hacerlo por informe tardaba segundos con un año de visitas.
  const today = todayInBogota();
  const todayReports = useMemo(
    () => ownReports.filter(report => report.report_date === today),
    [ownReports, today],
  );
  const [pending, setPending] = useState<Awaited<ReturnType<typeof getPendingSummary>> | null>(null);
  useEffect(() => {
    if (!isMobileApp()) return;
    let cancelled = false;
    void getPendingSummary(ownReports)
      .then(summary => { if (!cancelled) setPending(summary); })
      .catch(cause => { if (!cancelled) setError(errorMessage(cause)); });
    return () => { cancelled = true; };
  }, [ownReports]);
  const soldToday = useToday();
  const staleCount = staleWorkdays(pending?.unconfirmed ?? []).length;
  const section = pathname === '/worker-stores'
    ? 'stores'
    : pathname === '/worker-report'
      ? 'report'
      : pathname === '/worker-json'
        ? 'json'
        : 'profile';

  const [onlyPending, setOnlyPending] = useState(false);
  const [soldTodayIds, setSoldTodayIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!isMobileApp() || (section !== 'stores' && section !== 'report')) return;
    let cancelled = false;
    const today = todayInBogota();
    void listSales({ status: 'completed', date_from: today, date_to: today, page_size: 500 })
      .then(result => {
        if (cancelled) return;
        setSoldTodayIds(new Set(result.data.flatMap(sale => sale.store_id ? [sale.store_id] : [])));
      })
      .catch(() => { /* El estado de visita es informativo; la lista sigue funcionando. */ });
    return () => { cancelled = true; };
  }, [section]);

  // Estado de cada tienda hoy: venta registrada, informe de visita o pendiente.
  const visitStatus = useMemo(() => {
    const status = new Map<string, { label: string; tone: 'done' | 'report' | 'pending' }>();
    for (const store of assignedStores) status.set(store.id, { label: 'Pendiente', tone: 'pending' });
    for (const report of todayReports) {
      if (status.has(report.store_id)) {
        status.set(report.store_id, { label: OUTCOME_LABEL[report.outcome], tone: 'report' });
      }
    }
    for (const id of soldTodayIds) {
      if (status.has(id)) status.set(id, { label: 'Venta hoy', tone: 'done' });
    }
    return status;
  }, [assignedStores, todayReports, soldTodayIds]);
  const visitedToday = [...visitStatus.values()].filter(item => item.tone !== 'pending').length;
  const shownStores = onlyPending
    ? visibleStores.filter(store => visitStatus.get(store.id)?.tone === 'pending')
    : visibleStores;

  /** En el celular solo se escriben los informes que cambiaron. */
  const persistReportsOrThrow = async (nextReports: WorkerStoreReport[], changed: WorkerStoreReport[]) => {
    try {
      if (isMobileApp()) await saveReports(changed);
      else window.localStorage.setItem(reportsStorageKey(), JSON.stringify(nextReports));
    } catch (cause) {
      throw new Error(`No se pudieron guardar los informes: ${errorMessage(cause)}`);
    }
    setReports(nextReports);
  };
  const persistReports = async (nextReports: WorkerStoreReport[], changed: WorkerStoreReport[]) => {
    try {
      await persistReportsOrThrow(nextReports, changed);
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    }
  };

  // Ambos envíos usan useSubmitAction: un solo envío a la vez, «Guardando…» y el resultado/error junto al botón.
  const submitReport = async (): Promise<string> => {
    setError(null);
    setNotice(null);
    if (!selectedStore || !assignedStoreIds.has(selectedStore.id)) throw new Error('Selecciona una tienda que tengas asignada.');
    if (!outcome) throw new Error('Selecciona el resultado de la visita.');
    if (outcome === 'no_sale' && !noSaleReason) throw new Error('Selecciona el motivo de la visita sin venta.');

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
    await persistReportsOrThrow(next, [report]);
    setOutcome('');
    setNoSaleReason('');
    setNotes('');
    return `Informe guardado para ${selectedStore.name}.`;
  };

  /** Un id por formulario abierto: reintentar o tocar dos veces no crea otra tienda (addStore es idempotente por id). */
  const newStoreIdRef = useRef<string | null>(null);

  const submitNewStore = async (): Promise<string> => {
    setCreateStoreError(null);
    const name = newStoreName.trim();
    const address = newStoreAddress.trim();
    const municipality = municipioFinal(newStoreMunicipality, newStoreMunicipalityOther);
    if (!name || !address) throw new Error('Completa el nombre y la dirección.');
    const phone = parseStorePhone(newStorePhone);
    if (!phone.ok) throw new Error(newStorePhone.trim() ? phone.error : 'Escribe el teléfono del cliente (obligatorio).');
    if (!newStoreLocationMarked) throw new Error('Marca la ubicación de la tienda en el mapa.');
    const contactName = newStoreContact.trim();
    const neighborhood = newStoreNeighborhood.trim();

    // Con el mismo nombre y municipio la app la toma por la misma tienda y la esconde.
    const twin = storeKey({ name, municipality });
    if (assignedStores.some(item => item.id !== newStoreIdRef.current && storeKey(item) === twin)) {
      throw new Error('Ya tienes una tienda con ese nombre en ese municipio. Agrégale el barrio al nombre.');
    }
    newStoreIdRef.current ??= `store-${newIdempotencyKey()}`;
    const store: RouteStore = {
      id: newStoreIdRef.current,
      name,
      address,
      municipality,
      coordinates: newStoreCoordinates,
      phone: phone.stored,
      ...(contactName ? { contactName } : {}),
      ...(neighborhood ? { neighborhood } : {}),
      ...(newStoreType ? { businessType: newStoreType } : {}),
    };
    try {
      await addStore(store, worker.id);
    } catch (cause) {
      throw new Error(`No se pudo guardar la tienda: ${errorMessage(cause)}`);
    }
    newStoreIdRef.current = null;
    setSelectedStoreId(store.id);
    setCreateStoreOpen(false);
    setNewStoreName('');
    setNewStoreAddress('');
    setNewStorePhone('');
    setNewStoreContact('');
    setNewStoreNeighborhood('');
    setNewStoreType('');
    writeStored(CLAVE_ULTIMO_MUNICIPIO, municipality);
    setNewStoreMunicipality('');
    setNewStoreMunicipalityOther('');
    setNewStoreLocationMarked(false);
    const done = `${store.name} se creó y quedó asignada a tu ruta.`;
    setNotice(done);
    return done;
  };
  const reportForm = useSubmitAction(submitReport);
  const newStoreForm = useSubmitAction(submitNewStore);

  const exportReports = async () => {
    try {
      const payload: WorkerReportExport = {
        schema_version: 1,
        business_name: settings.business_name,
        exported_at: new Date().toISOString(),
        worker: { id: worker.id, name: worker.name },
        reports: (await allOwnReports()).map(report => {
          const store = assignedStores.find(item => item.id === report.store_id)!;
          return {
            ...report,
            store_name: store.name,
            store_address: `${store.address}, ${store.municipality}`,
          };
        }),
      };
      await saveJsonFile(unusedName(exportName('Informes', todayInBogota(), new Date(), worker.name, 'json')), payload);
      return `Informes exportados: ${payload.reports.length}.`;
    } catch (cause) {
      throw new Error(`No se pudieron exportar los informes: ${errorMessage(cause)}`);
    }
  };

  const importReports = async (file: File | undefined) => {
    if (!file || importingReports) return;
    setError(null);
    setNotice(null);
    setImportingReports(true);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const imported = parseWorkerStoreReportExport(parsed, worker.id, assignedStoreIds);
      const byDayAndStore = new Map(
        (await allOwnReports()).map(report => [`${report.report_date}:${report.store_id}`, report]),
      );
      imported.forEach(report => byDayAndStore.set(
        `${report.report_date}:${report.store_id}`,
        report,
      ));
      const next = [...byDayAndStore.values()];
      if (!(await persistReports(next, imported))) { playFeedback('error'); return; }
      setNotice(`${imported.length} informe(s) propios importados.`);
      playFeedback('success');
    } catch (cause) {
      setError(`No se pudo importar el archivo: ${errorMessage(cause)}`);
      playFeedback('error');
    } finally {
      setImportingReports(false);
    }
  };

  const renderedReports = useMemo(() => latestReports(ownReports, 10), [ownReports]);

  return (
    <div className="worker-portal-page">
      {section === 'profile' && (
        <>
          <section className="m-hero">
            <h1>Hola, {worker.name.split(/\s+/)[0]}</h1>
            <span className="m-hero-label">Vendido hoy</span>
            <strong className="m-hero-total">{formatMoney(soldToday.total)}</strong>
            <p>{soldToday.count} venta(s)</p>
            <div className="m-hero-actions">
              {todayRole === 'deliverer'
                ? <Link to="/worker-report?s=agenda" className="m-hero-primary">Mis entregas de hoy</Link>
                : <Link to="/sales" className="m-hero-primary">+ Nueva venta</Link>}
              {todayRole === 'both' && <Link to="/worker-report?s=agenda" className="m-hero-primary">Mis entregas de hoy</Link>}
            </div>
          </section>
          {staleCount > 0 && (
            <Link to="/worker-json" className="worker-portal-message worker-portal-message--error" role="alert">
              {staleWarning(staleCount)}
            </Link>
          )}
          <div className="m-tiles">
            <Link to="/worker-stores" className="m-tile">
              <strong>{assignedStores.length}</strong>
              <span>Tiendas en tu ruta</span>
            </Link>
            <Link to="/worker-report?s=visita" className="m-tile">
              <strong>{todayReports.length}</strong>
              <span>Visitas de hoy</span>
            </Link>
          </div>
          <nav className="m-list" aria-label="Accesos rápidos">
            <Link to="/worker-report?s=agenda">
              <span className="m-list-icon m-list-icon--green" aria-hidden="true"><Icon name="check" /></span>
              <span><strong>Agenda</strong><small>{todayRole === 'deliverer' ? 'Tus entregas por día' : 'Lo que toca hoy y esta semana'}</small></span>
              <b aria-hidden="true">›</b>
            </Link>
            {agendaRole !== 'deliverer' && (
              <Link to="/worker-report?s=visita">
                <span className="m-list-icon m-list-icon--green" aria-hidden="true"><Icon name="check" /></span>
                <span><strong>Registrar visita</strong><small>Anota cómo te fue en una tienda</small></span>
                <b aria-hidden="true">›</b>
              </Link>
            )}
            <Link to="/worker-report?s=semana">
              <span className="m-list-icon" aria-hidden="true"><Icon name="chart" /></span>
              <span><strong>Informes</strong><small>Mi semana y devoluciones</small></span>
              <b aria-hidden="true">›</b>
            </Link>
            <Link to="/fiados">
              <span className="m-list-icon" aria-hidden="true"><Icon name="chart" /></span>
              <span><strong>Fiados</strong><small>Lo que te deben y sus abonos</small></span>
              <b aria-hidden="true">›</b>
            </Link>
            <Link to="/worker-stores">
              <span className="m-list-icon" aria-hidden="true"><Icon name="pin" /></span>
              <span><strong>Mis tiendas</strong><small>Ubicaciones y ruta del día</small></span>
              <b aria-hidden="true">›</b>
            </Link>
            <Link to="/training">
              <span className="m-list-icon" aria-hidden="true"><Icon name="cap" /></span>
              <span><strong>Capacitación</strong><small>{canSpeak() ? 'Recorridos, práctica y voz' : 'Recorridos y práctica'}</small></span>
              <b aria-hidden="true">›</b>
            </Link>
          </nav>
          <p className="m-footnote">{worker.name} · {worker.role} · ID {worker.id}</p>
        </>
      )}

      {section === 'stores' && (
        <>
          <header className="worker-portal-heading worker-portal-stores-heading">
            <h1>Mis tiendas</h1>
            <p>Encuentra un punto de tu ruta y consulta su ubicación.</p>
          </header>
          {assignedStores.length === 0 ? (
            <EmptyState className="worker-portal-empty" role="status" icon="🏪" title="Aún no tienes tiendas en tu ruta" hint="Crea la primera desde Informes › Visitas con “+ Crear tienda”; luego aparecerá aquí con su mapa.">
              <Link className="worker-portal-reset-filters" to="/worker-report?s=visita">Ir a Visitas</Link>
            </EmptyState>
          ) : (
            <>
              <div className="worker-portal-store-overview">
                <div className="worker-portal-store-overview-copy">
                  <strong>{storeCount(assignedStores.length)}</strong>
                  <span>
                    {visitedToday} de {assignedStores.length} atendidas hoy
                    {routeSegments.length > 0 && ` · ${stageCount(routeSegments.length)}`}
                  </span>
                  <span
                    className="worker-portal-progress"
                    role="progressbar"
                    aria-label="Tiendas atendidas hoy"
                    aria-valuemin={0}
                    aria-valuemax={assignedStores.length}
                    aria-valuenow={visitedToday}
                  >
                    <i style={{ width: `${Math.round((visitedToday / Math.max(assignedStores.length, 1)) * 100)}%` }} />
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
                    <strong>{stageCount(routeSegments.length)}</strong>
                  </summary>
                  <ol>
                    {routeSegments.map((segment, index) => (
                      <li key={`${segment.destination.name}-${index}`}>
                        <div>
                          <strong>Etapa {index + 1}</strong>
                          <span>{segment.origin?.name ?? 'Tu ubicación'} → {segment.destination.name}</span>
                          <small>{storeCount(segment.stores.length)} en este tramo</small>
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
              <RouteScopeToggle scope={routeScope} todayCount={routeToday.length} allCount={assignedStores.length} noToday={noRouteToday} onChange={setRouteScope} />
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
                <button
                  type="button"
                  className={`worker-portal-pending-chip${onlyPending ? ' is-selected' : ''}`}
                  aria-pressed={onlyPending}
                  onClick={() => setOnlyPending(current => !current)}
                >
                  Pendientes · {scopedStores.filter(store => visitStatus.get(store.id)?.tone === 'pending').length}
                </button>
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
                Mostrando {shownStores.length} de {scopedStores.length}
              </p>
              {shownStores.length === 0 ? (
                <div className="worker-portal-empty" role="status">
                  <span>No encontramos tiendas con esos filtros.</span>
                  <button
                    type="button"
                    className="worker-portal-reset-filters"
                    onClick={() => {
                      setStoreQuery('');
                      setMunicipalityFilter('Todas');
                      setOnlyPending(false);
                    }}
                  >
                    Limpiar búsqueda y filtros
                  </button>
                </div>
              ) : (
                <div className="worker-portal-store-list">
                  {shownStores.map(store => (
                    <StoreCard
                      key={store.id}
                      store={store}
                      status={visitStatus.get(store.id)}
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
            <h1>Informes</h1>
            <p>Tu día, tu semana, devoluciones y visitas.</p>
          </header>
          <InformesTabs active={informesSection} role={agendaRole} />
          {informesSection === 'resumen' && <SummarySection worker={worker} stores={assignedStores} />}
          {informesSection === 'agenda' && <AgendaSection worker={worker} stores={assignedStores} />}
          {informesSection === 'hoy' && (
            <TodaySection stores={assignedStores} status={visitStatus} sold={soldToday} workerId={worker.id} />
          )}
          {informesSection === 'semana' && <WeekSection workerId={worker.id} />}
          {informesSection === 'devoluciones' && <ReturnsSection worker={worker} stores={assignedStores} />}
          {informesSection === 'visita' && (
            <>
          {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
          {notice && <p className="worker-portal-message" role="status">{notice}</p>}
          <button
            type="button"
            className="worker-portal-primary worker-portal-create-store-toggle"
            aria-expanded={createStoreOpen}
            onClick={() => {
              if (!createStoreOpen) {
                const inicial = municipioInicial(readStored<string>(CLAVE_ULTIMO_MUNICIPIO), assignedStores);
                const valor = valorSelector(inicial);
                setNewStoreMunicipality(valor);
                setNewStoreMunicipalityOther(valor === OTRO_MUNICIPIO ? inicial : '');
              }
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
              <form className="worker-portal-report-form" onSubmit={newStoreForm.onSubmit}>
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
                  <span>Teléfono del cliente (WhatsApp)</span>
                  <input
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="314 280 2480"
                    value={newStorePhone}
                    onChange={event => setNewStorePhone(event.target.value)}
                    maxLength={40}
                    aria-required="true"
                  />
                </label>
                <label>
                  <span>Nombre del contacto (opcional)</span>
                  <input
                    value={newStoreContact}
                    onChange={event => setNewStoreContact(event.target.value)}
                    maxLength={100}
                  />
                </label>
                <label>
                  <span>Barrio o punto de referencia (opcional)</span>
                  <input
                    value={newStoreNeighborhood}
                    onChange={event => setNewStoreNeighborhood(event.target.value)}
                    maxLength={120}
                  />
                </label>
                <label>
                  <span>Tipo de negocio (opcional)</span>
                  <select value={newStoreType} onChange={event => setNewStoreType(event.target.value)}>
                    <option value="">Sin especificar</option>
                    {BUSINESS_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
                  </select>
                </label>
                <label>
                  <span>Municipio</span>
                  <select
                    value={newStoreMunicipality}
                    onChange={event => setNewStoreMunicipality(event.target.value)}
                  >
                    {MUNICIPIOS.map(item => (
                      <option key={item.nombre} value={item.nombre}>{item.nombre}</option>
                    ))}
                    <option value={OTRO_MUNICIPIO}>Otro…</option>
                  </select>
                </label>
                {newStoreMunicipality === OTRO_MUNICIPIO && (
                  <label>
                    <span>Nombre del municipio</span>
                    <input
                      value={newStoreMunicipalityOther}
                      onChange={event => setNewStoreMunicipalityOther(event.target.value)}
                      maxLength={80}
                    />
                  </label>
                )}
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
                <SubmitActionButton form={newStoreForm} className="worker-portal-primary" label="Crear y asignar a mi ruta" pendingLabel="Creando…" />
              </form>
            </section>
          )}
          {assignedStores.length === 0 ? (
            <EmptyState className="worker-portal-empty" icon="🏪" hint="Todavía no tienes tiendas. Crea una con «+ Crear tienda»." />
          ) : (
            <section className="worker-portal-card">
              <form className="worker-portal-report-form" onSubmit={reportForm.onSubmit}>
                <StoreSearchSelect
                  label="Tienda asignada"
                  stores={assignedStores}
                  value={selectedStoreId}
                  onChange={setSelectedStoreId}
                />
                {selectedStore && (
                  <p className="worker-portal-selected-store">
                    {selectedStore.address}, {selectedStore.municipality}
                  </p>
                )}
                <details className="worker-portal-more">
                  <summary>Fecha de visita: {reportDate === todayInBogota() ? 'hoy' : reportDate} (cambiar)</summary>
                  <label>
                    <span>Fecha de visita</span>
                    <input type="date" max={todayInBogota()} value={reportDate} onChange={event => setReportDate(event.target.value)} required />
                  </label>
                </details>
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
                <SubmitActionButton form={reportForm} className="worker-portal-primary" label="Guardar informe" pendingLabel="Guardando…" />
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
        </>
      )}

      {section === 'json' && (
        <>
          <header className="worker-portal-heading">
            <h1>Hoy</h1>
            <p>Lo que vendes le llega solo al administrador.</p>
            {isMobileApp() && <SyncDot />}
            {isMobileApp() && isDriveLink(loadSyncState().folderUri ?? '') && <p className="worker-portal-hint">Tu ubicación se comparte con el administrador, también con la app cerrada. Verás un aviso fijo mientras pase.</p>}
          </header>
          <WorkerDayPanel worker={worker} reports={ownReports} stores={stores} onSummary={setPending} />
          {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
          {notice && <p className="worker-portal-message" role="status">{notice}</p>}
          {isMobileApp() && <MobileBackupCard pendingSales={pending?.sales ?? 0} />}
          <NavModeSetting />
          <FeedbackSoundSetting />
          <AccessibilitySettings />
          <section className="worker-portal-card worker-portal-transfer">
            <div className="worker-portal-section-heading">
              <h2>Copia de mis informes</h2>
              <span>Opcional</span>
            </div>
            <strong>{reportCount} informe(s) propios disponibles</strong>
            <ActionButton
              className="worker-portal-primary"
              label="Exportar mis informes"
              pendingLabel="Exportando…"
              disabled={reportCount === 0}
              onAction={exportReports}
            />
            <label className="worker-portal-file">
              <span>{importingReports ? 'Importando informes…' : 'Importar mis informes'}</span>
              <input
                type="file"
                accept=".json,application/json"
                disabled={importingReports}
                aria-busy={importingReports}
                onClick={primeFeedback}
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
  status,
  mapOpen,
  onToggleMap,
}: {
  store: RouteStore;
  status?: { label: string; tone: 'done' | 'report' | 'pending' };
  mapOpen: boolean;
  onToggleMap: () => void;
}) {
  return (
    <article className="worker-portal-card worker-portal-store">
      <div className="worker-portal-store-info">
        <h2>{store.name}</h2>
        {status && <span className={`worker-portal-visit-badge is-${status.tone}`}>{status.label}</span>}
        <p>{store.address}, {store.municipality}</p>
        {store.notes && <p className="store-note">{store.notes}</p>}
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
        <span aria-hidden="true"><Icon name="pin" /></span>
        {mapOpen ? 'Ocultar' : 'Ver mapa'}
      </button>
      {mapOpen && <WorkerStoreLocationMap store={store} />}
    </article>
  );
}
