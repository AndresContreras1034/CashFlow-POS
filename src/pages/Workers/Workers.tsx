import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { TeamCards } from '../../components/workers/TeamCards';
import { WorkdaySync } from '../../components/workers/WorkdaySync';
import { DailySales, type SalesView } from '../../components/workers/DailySales';
import { StoreRoutes, type StoreFilter } from '../../components/workers/StoreRoutes';
import { useMockStoreAssignments } from '../../context/MockStoreAssignments';
import type { WorkerProfile } from '../../types/workforce';
import { MOCK_WORKER_PROFILES } from '../../utils/mockWorkforce';
import { loadSyncState, saveSyncState, SEED_HISTORY } from '../../utils/workdaySync';
import './Workers.css';

const EMPTY_FORM = { id: '', name: '', role: '' };
type WorkersSection = 'sync' | 'team' | 'stores' | 'consolidated';

export default function Workers() {
  const [workers, setWorkers] = useState<WorkerProfile[]>(MOCK_WORKER_PROFILES);
  const { assignments: storeAssignments, setAssignments: setStoreAssignments } = useMockStoreAssignments();
  const [activeSection, setActiveSection] = useState<WorkersSection>('sync');
  const [syncState, setSyncState] = useState(loadSyncState);
  const [salesView, setSalesView] = useState<SalesView>({ date: null, workerId: null });
  const [storeFilter, setStoreFilter] = useState<StoreFilter>('all');
  const workdays = useMemo(() => [...SEED_HISTORY, ...syncState.imported], [syncState.imported]);
  useEffect(() => saveSyncState(syncState), [syncState]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showForm, setShowForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const openDay = (workerId: string, date: string) => {
    setSalesView({ date, workerId });
    setActiveSection('consolidated');
  };

  const createWorker = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const worker = {
      id: form.id.trim(),
      name: form.name.trim(),
      role: form.role.trim(),
    };
    if (!worker.id || !worker.name || !worker.role) {
      setFormError('Completa el ID, el nombre y el cargo.');
      return;
    }
    if (workers.some(item => item.id.toLocaleLowerCase() === worker.id.toLocaleLowerCase())) {
      setFormError('Ya existe un trabajador con ese ID.');
      return;
    }
    setWorkers(current => [...current, worker]);
    setForm(EMPTY_FORM);
    setFormError(null);
    setShowForm(false);
  };

  return (
    <div className="workers-page">
      <header className="workers-header">
        <div>
          <h1>Trabajadores <span className="workers-demo-badge">Demo</span></h1>
          <p>Recibe las jornadas del equipo y revisa qué pasó cada día.</p>
        </div>
        {activeSection === 'team' && (
          <button
            type="button"
            className="workers-button workers-button--primary"
            onClick={() => {
              setShowForm(current => !current);
              setFormError(null);
            }}
          >
            {showForm ? 'Cancelar' : '＋ Crear trabajador'}
          </button>
        )}
      </header>

      <nav className="workers-section-nav" aria-label="Secciones de trabajadores">
        <button
          type="button"
          className={activeSection === 'sync' ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
          aria-pressed={activeSection === 'sync'}
          onClick={() => setActiveSection('sync')}
        >
          Recepción de jornadas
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
      </nav>

      {activeSection === 'sync' && (
        <WorkdaySync
          workers={workers}
          workdays={workdays}
          state={syncState}
          onChange={setSyncState}
          onOpenDay={openDay}
        />
      )}

      {activeSection === 'team' && (
        <section className="workers-team-section" aria-label="Directorio del equipo">
          {showForm && (
            <form className="workers-create-form" onSubmit={createWorker}>
              <div className="workers-section-heading">
                <div><h2>Nuevo trabajador</h2><p>El ID debe coincidir exactamente con el ID incluido en sus archivos JSON.</p></div>
              </div>
              <div className="workers-create-fields">
                <label>
                  <span>ID del trabajador</span>
                  <input
                    autoFocus
                    required
                    maxLength={60}
                    value={form.id}
                    onChange={event => setForm(current => ({ ...current, id: event.target.value }))}
                    placeholder="Ej. w1"
                  />
                </label>
                <label>
                  <span>Nombre completo</span>
                  <input
                    required
                    maxLength={120}
                    value={form.name}
                    onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
                    placeholder="Ej. Andrés Rojas"
                  />
                </label>
                <label>
                  <span>Cargo</span>
                  <input
                    required
                    maxLength={80}
                    value={form.role}
                    onChange={event => setForm(current => ({ ...current, role: event.target.value }))}
                    placeholder="Ej. Vendedor de ruta"
                  />
                </label>
              </div>
              {formError && <p className="workers-form-error" role="alert">{formError}</p>}
              <div className="workers-import-actions">
                <button type="submit" className="workers-button workers-button--primary">Crear perfil</button>
                <button type="button" className="workers-button" onClick={() => { setShowForm(false); setFormError(null); }}>Cancelar</button>
              </div>
            </form>
          )}

          <TeamCards
            workers={workers}
            workdays={workdays}
            state={syncState}
            assignments={storeAssignments}
            onOpenDay={openDay}
            onManageStores={workerId => {
              setStoreFilter(workerId);
              setActiveSection('stores');
            }}
            onCreate={() => setShowForm(true)}
          />

        </section>
      )}

      {activeSection === 'stores' && (
        <StoreRoutes
          workers={workers}
          workdays={workdays}
          assignments={storeAssignments}
          onAssign={(storeId, workerId) => setStoreAssignments(current => ({ ...current, [storeId]: workerId }))}
          filter={storeFilter}
          onFilterChange={setStoreFilter}
        />
      )}

      {activeSection === 'consolidated' && (
        <DailySales
          workers={workers}
          workdays={workdays}
          state={syncState}
          view={salesView}
          onViewChange={setSalesView}
          onGoToReception={() => setActiveSection('sync')}
        />
      )}
    </div>
  );
}
