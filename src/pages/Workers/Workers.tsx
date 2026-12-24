import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { workersSectionFromSearch } from '../../utils/todoInbox';
import { ActionSpinner, ActionStatus } from '../../components/ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { TeamCards } from '../../components/workers/TeamCards';
import { WORKDAYS_IMPORTED } from '../../services/autoImport';
import { WorkdaySync } from '../../components/workers/WorkdaySync';
import { PendingSales } from '../../components/workers/PendingSales';
import { UnresolvedDeliveryResults } from '../../components/workers/UnresolvedDeliveryResults';
import { SaleEditsPanel } from '../../components/workers/SaleEditsPanel';
import { countOpenSaleEdits } from '../../services/saleEdits.service';
import { listPendingSales, type PendingSale } from '../../services/workdayImport.service';
import { DailySales, type SalesView } from '../../components/workers/DailySales';
import { WeeklyCloseTab } from '../../components/workers/WeeklyClose';
import { PayrollTab } from '../../components/workers/Payroll';
import { StoreRoutes, type StoreFilter } from '../../components/workers/StoreRoutes';
import {
  assignRouteStore, assignRouteStores, listFieldWorkers, listPhoneLinks, listRouteStores, type PhoneLink, loadWorkdayBoard, saveFieldWorker,
  setFieldAbsence, type FieldWorker,
} from '../../services/fieldTeam.service';
import {
  DRIVE_NEW_EVENT, getDriveStatus, pendingDriveFiles, scanDriveNow, type DriveScanOutcome, type DriveStatus,
} from '../../services/driveSync.service';
import type { RouteStore } from '../../utils/routes';
import { dayKey, EMPTY_SYNC_STATE, type SyncState } from '../../utils/workdaySync';
import { SilentWorkersNotice } from '../../components/workers/SilentWorkersNotice';
import { useRead } from '../../hooks/useRead';
import { counterText, lastValue, READ_ERROR_TEXT } from '../../utils/readState';
import { ReadError } from '../../components/ui/ReadError';
import './Workers.css';

const EMPTY_FORM = { id: '', name: '', role: '', is_active: true };
type WorkersSection = 'sync' | 'pending' | 'saleEdits' | 'team' | 'stores' | 'consolidated' | 'weekly' | 'payroll';

const PHONES_REFRESH_MS = 30_000;

export default function Workers() {
  const [team, setTeam] = useState<FieldWorker[]>([]);
  const [stores, setStores] = useState<RouteStore[]>([]);
  const [syncState, setSyncState] = useState<SyncState>(EMPTY_SYNC_STATE);
  const [pending, setPending] = useState<PendingSale[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drive, setDrive] = useState<DriveStatus | null>(null);
  const scanDrive = useCallback(async (): Promise<DriveScanOutcome> => {
    try {
      const status = await scanDriveNow();
      setDrive(status);
      return { status };
    } catch (cause) {
      const status = await getDriveStatus().catch(() => null);
      setDrive(status);
      return { status, error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, []);
  useEffect(() => {
    void scanDrive();
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen(DRIVE_NEW_EVENT, () => void getDriveStatus().then(setDrive).catch(() => undefined)))
      .then(stop => { unlisten = stop; })
      .catch(() => undefined);
    return () => unlisten?.();
  }, [scanDrive]);
  // La bandeja «Por hacer» enlaza con `/workers?seccion=…` para abrir directo la sección que resuelve cada cosa.
  const location = useLocation();
  const [activeSection, setActiveSection] = useState<WorkersSection>(() => workersSectionFromSearch(location.search) ?? 'sync');
  useEffect(() => {
    const wanted = workersSectionFromSearch(location.search);
    if (wanted) setActiveSection(wanted);
  }, [location.search, location.key]);
  // Ediciones de ventas que esperan decisión del administrador (contador de la pestaña).
  // Si no se puede leer, la pestaña lo dice («?») en vez de mostrar 0 como si todo estuviera resuelto.
  const { state: openEditsRead, retry: retryOpenEdits } = useRead(countOpenSaleEdits, [activeSection]);
  // El panel de ediciones informa su cuenta al cambiar: esa cifra manda sobre la lectura inicial.
  const [liveEdits, setOpenEdits] = useState<number | null>(null);
  const openEditsLabel = liveEdits !== null
    ? (liveEdits > 0 ? ` (${liveEdits})` : '')
    : (openEditsRead.status === 'error' || (lastValue(openEditsRead) ?? 0) > 0 ? ` (${counterText(openEditsRead)})` : '');
  const [salesView, setSalesView] = useState<SalesView>({ date: null, workerId: null });
  const [storeFilter, setStoreFilter] = useState<StoreFilter>('all');
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const workers = useMemo(() => team.filter(worker => worker.is_active), [team]);
  const workdays = syncState.imported;
  const [phones, setPhones] = useState<PhoneLink[]>([]);
  const [phonesFailed, setPhonesFailed] = useState(false);
  // El estado y la ubicación de cada celular se releen mientras se ven el equipo o el mapa.
  useEffect(() => {
    if (activeSection !== 'stores' && activeSection !== 'team') return;
    // Cada 30 s (antes 10) y solo con la ventana a la vista: la ubicación del celular es dato de soporte, no del día a día.
    const load = () => {
      if (document.hidden) return;
      void listPhoneLinks().then(list => { setPhones(list); setPhonesFailed(false); }).catch(() => setPhonesFailed(true));
    };
    load();
    const timer = window.setInterval(load, PHONES_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [activeSection]);

  const reload = useCallback(async () => {
    try {
      const [nextTeam, nextStores, board, nextPending] = await Promise.all([
        listFieldWorkers(), listRouteStores(), loadWorkdayBoard(), listPendingSales(),
      ]);
      setPending(nextPending);
      setTeam(nextTeam);
      setStores(nextStores);
      setSyncState(board);
      setLoadError(null);
    } catch (cause) {
      setLoadError(`No se pudo leer la información del equipo: ${String(cause)}`);
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    const refresh = () => void reload();
    window.addEventListener(WORKDAYS_IMPORTED, refresh);
    return () => window.removeEventListener(WORKDAYS_IMPORTED, refresh);
  }, [reload]);
  // Un celular que ya se registró en la carpeta pero aún no está en la lista.
  useEffect(() => {
    if (phones.some(phone => !team.some(worker => worker.id === phone.worker_id))) void reload();
  }, [phones]); // eslint-disable-line react-hooks/exhaustive-deps

  const quick = useAction();
  const persist = (action: () => Promise<unknown>, okText = 'Cambio guardado') =>
    quick.run(async () => {
      await action();
      await reload();
      return okText;
    }, { errorPrefix: 'No se pudo guardar el cambio' });
  const saveAct = useAction({ errorPrefix: 'No se pudo guardar el trabajador' });

  const openForm = (worker?: FieldWorker) => {
    setForm(worker ? { ...worker } : EMPTY_FORM);
    setEditingId(worker?.id ?? null);
    setFormError(null);
    setShowForm(true);
    setActiveSection('team');
  };

  const openDay = (workerId: string, date: string) => {
    setSalesView({ date, workerId });
    setActiveSection('consolidated');
  };

  const submitWorker = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const worker = {
      id: form.id.trim(),
      name: form.name.trim(),
      role: form.role.trim(),
      is_active: form.is_active,
    };
    if (!worker.id || !worker.name || !worker.role) {
      setFormError('Completa el ID, el nombre y el cargo.');
      return;
    }
    setFormError(null);
    void saveAct.run(async () => {
      // Si el ID o el nombre ya existen, el sistema los numera («Ana» → «Ana 2», «ana» → «ana-2»).
      const saved = await saveFieldWorker(worker);
      setSavedNotice(
        saved.id !== worker.id || saved.name !== worker.name
          ? `Ya había un trabajador con ese nombre o ID, así que se guardó como «${saved.name}» (ID ${saved.id}). Puedes cambiarlo con Editar.`
          : null,
      );
      setShowForm(false);
      await reload();
      return `Trabajador «${saved.name}» ${editingId ? 'actualizado' : 'creado'}`;
    });
  };

  return (
    <div className="workers-page">
      <header className="workers-header">
        <div>
          <h1>Trabajadores</h1>
          <p>Recibe las jornadas del equipo y revisa qué pasó cada día.</p>
        </div>
        {activeSection === 'team' && (
          <button
            type="button"
            className="workers-button workers-button--primary"
            onClick={() => (showForm ? setShowForm(false) : openForm())}
          >
            {showForm ? 'Cancelar' : '＋ Crear trabajador'}
          </button>
        )}
      </header>

      <SilentWorkersNotice />

      <nav className="workers-section-nav" aria-label="Secciones de trabajadores">
        <button
          type="button"
          className={activeSection === 'sync' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'sync'}
          onClick={() => setActiveSection('sync')}
        >
          Recepción de jornadas{pendingDriveFiles(drive) > 0 ? ` (${pendingDriveFiles(drive)} en Drive)` : ''}
        </button>
        <button
          type="button"
          className={activeSection === 'pending' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'pending'}
          onClick={() => setActiveSection('pending')}
        >
          Ventas por resolver{pending.length > 0 ? ` (${pending.length})` : ''}
        </button>
        <button
          type="button"
          className={activeSection === 'saleEdits' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'saleEdits'}
          onClick={() => setActiveSection('saleEdits')}
        >
          Ediciones de ventas{openEditsLabel}
        </button>
        <button
          type="button"
          className={activeSection === 'team' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'team'}
          onClick={() => setActiveSection('team')}
        >
          Equipo
        </button>
        <button
          type="button"
          className={activeSection === 'stores' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'stores'}
          onClick={() => setActiveSection('stores')}
        >
          Tiendas y rutas
        </button>
        <button
          type="button"
          className={activeSection === 'consolidated' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'consolidated'}
          onClick={() => setActiveSection('consolidated')}
        >
          Ventas por día
        </button>
        <button
          type="button"
          className={activeSection === 'weekly' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'weekly'}
          onClick={() => setActiveSection('weekly')}
        >
          Cierre semanal
        </button>
        <button
          type="button"
          className={activeSection === 'payroll' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'payroll'}
          onClick={() => setActiveSection('payroll')}
        >
          Pago al personal
        </button>
      </nav>

      {loadError && <p className="workers-form-error" role="alert">{loadError}</p>}
      <ActionStatus state={quick.state} message={quick.message} banner pendingText="Guardando…" />
      {savedNotice && (
        <p className="workers-notice" role="status">
          {savedNotice}{' '}
          <button type="button" className="workers-link-button" onClick={() => setSavedNotice(null)}>Entendido</button>
        </p>
      )}

      {activeSection === 'sync' && syncState.today && (
        <WorkdaySync
          workers={workers}
          registeredIds={team.map(worker => worker.id)}
          workdays={workdays}
          state={syncState}
          onReload={reload}
          onToggleAbsence={(workerId, date) => void persist(() => setFieldAbsence(
            workerId, date, !syncState.absences.includes(dayKey(workerId, date)),
          ), 'Ausencia actualizada')}
          onOpenDay={openDay}
          drive={drive}
          onDriveChange={setDrive}
          onDriveScan={scanDrive}
          onGoTo={setActiveSection}
        />
      )}

      {activeSection === 'pending' && (
        <>
          <PendingSales sales={pending} onReload={reload} />
          <UnresolvedDeliveryResults />
        </>
      )}

      {openEditsRead.status === 'error' && liveEdits === null && <ReadError state={openEditsRead} label="las ediciones pendientes" onRetry={retryOpenEdits} />}
      {phonesFailed && (activeSection === 'team' || activeSection === 'stores') && (
        <span className="read-error" role="status">{READ_ERROR_TEXT} el estado de los celulares; se muestra lo último que se vio.</span>
      )}
      {activeSection === 'saleEdits' && <SaleEditsPanel onOpenChange={setOpenEdits} />}

      {activeSection === 'team' && (
        <section className="workers-team-section" aria-label="Directorio del equipo">
          {showForm && (
            <form className="workers-create-form" onSubmit={event => void submitWorker(event)}>
              <div className="workers-section-heading">
                <div><h2>{editingId ? 'Editar trabajador' : 'Nuevo trabajador'}</h2><p>El ID debe coincidir exactamente con el ID incluido en sus archivos JSON.</p></div>
              </div>
              <div className="workers-create-fields">
                <label>
                  <span>ID del trabajador</span>
                  <input
                    autoFocus
                    required
                    readOnly={editingId !== null}
                    maxLength={100}
                    value={form.id}
                    onChange={event => setForm(current => ({ ...current, id: event.target.value }))}
                    placeholder="Ej. w1"
                  />
                </label>
                <label>
                  <span>Nombre completo</span>
                  <input
                    required
                    maxLength={100}
                    value={form.name}
                    onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
                    placeholder="Ej. Andrés Rojas"
                  />
                </label>
                <label>
                  <span>Cargo</span>
                  <input
                    required
                    maxLength={100}
                    value={form.role}
                    onChange={event => setForm(current => ({ ...current, role: event.target.value }))}
                    placeholder="Ej. Vendedor de ruta"
                  />
                </label>
              </div>
              {editingId && (
                <label>
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={event => setForm(current => ({ ...current, is_active: event.target.checked }))}
                  />
                  {' '}Activo (desmarcar para darlo de baja)
                </label>
              )}
              {formError && <p className="workers-form-error" role="alert">{formError}</p>}
              <ActionStatus state={saveAct.state} message={saveAct.message} banner pendingText="Guardando…" />
              <div className="workers-import-actions">
                <button type="submit" className="workers-button workers-button--primary" disabled={saveAct.pending} aria-busy={saveAct.pending}>{saveAct.pending ? <><ActionSpinner /> Guardando…</> : editingId ? 'Guardar' : 'Crear perfil'}</button>
                <button type="button" className="workers-button" onClick={() => { setShowForm(false); setFormError(null); }}>Cancelar</button>
              </div>
            </form>
          )}

          {team.some(worker => !worker.is_active) && (
            <p>
              Dados de baja:{' '}
              {team.filter(worker => !worker.is_active).map(worker => (
                <button type="button" className="workers-link-button" key={worker.id} onClick={() => openForm(worker)}>
                  {worker.name}
                </button>
              ))}
            </p>
          )}

          {syncState.today && <TeamCards
            workers={workers}
            workdays={workdays}
            state={syncState}
            stores={stores}
            phones={phones}
            onChanged={reload}
            onOpenDay={openDay}
            onEdit={workerId => openForm(team.find(worker => worker.id === workerId))}
            onManageStores={workerId => {
              setStoreFilter(workerId);
              setActiveSection('stores');
            }}
            onCreate={() => openForm()}
          />}

        </section>
      )}

      {activeSection === 'stores' && (
        <StoreRoutes
          workers={workers}
          workdays={workdays}
          stores={stores}
          phones={phones}
          onAssign={(storeId, workerId) => void persist(() => assignRouteStore(storeId, workerId), 'Tienda reasignada')}
          onAssignMany={(storeIds, workerId) => void persist(() => assignRouteStores(storeIds, workerId), `${storeIds.length} tienda(s) reasignada(s)`)}
          filter={storeFilter}
          onFilterChange={setStoreFilter}
        />
      )}

      {activeSection === 'consolidated' && syncState.today && (
        <DailySales
          workers={workers}
          workdays={workdays}
          state={syncState}
          view={salesView}
          onViewChange={setSalesView}
          onGoToReception={() => setActiveSection('sync')}
        />
      )}

      {activeSection === 'weekly' && (
        <WeeklyCloseTab workers={workers} stores={stores} refreshKey={syncState} />
      )}

      {activeSection === 'payroll' && <PayrollTab workers={workers} refreshKey={syncState} />}
    </div>
  );
}
