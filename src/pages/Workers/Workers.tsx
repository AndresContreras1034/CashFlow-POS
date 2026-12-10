import { useMemo, useState, type FormEvent } from 'react';
import { WorkdaysPanel } from '../../components/workers/WorkdaysPanel';
import { WorkerStoresMap } from '../../components/workers/WorkerStoresMap';
import { useMockStoreAssignments } from '../../context/MockStoreAssignments';
import type { WorkerProfile } from '../../types/workforce';
import { MOCK_WORKER_PROFILES } from '../../utils/mockWorkforce';
import { useMobileLayout } from '../../utils/mobileMode';
import WorkerMobilePortal from '../../components/workers/WorkerMobilePortal';
import { getWorkerRouteColor } from '../../utils/mockStores';
import './Workers.css';

const EMPTY_FORM = { id: '', name: '', role: '' };

export default function Workers() {
  const isMobileLayout = useMobileLayout();
  const [workers, setWorkers] = useState<WorkerProfile[]>(MOCK_WORKER_PROFILES);
  const {
    assignments: storeAssignments,
    setAssignments: setStoreAssignments,
    stores,
  } = useMockStoreAssignments();
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [isProfileExpanded, setIsProfileExpanded] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showForm, setShowForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const selectedWorker = useMemo(
    () => workers.find(worker => worker.id === selectedWorkerId) ?? null,
    [workers, selectedWorkerId],
  );
  const storesByMunicipality = useMemo(() => {
    const groups = new Map<string, typeof stores>();
    stores.forEach(store => {
      const municipalityStores = groups.get(store.municipality) ?? [];
      municipalityStores.push(store);
      groups.set(store.municipality, municipalityStores);
    });
    return [...groups.entries()]
      .sort(([municipalityA], [municipalityB]) => municipalityA.localeCompare(municipalityB, 'es'))
      .map(([municipality, stores]) => ({
        municipality,
        stores: [...stores].sort((a, b) => a.name.localeCompare(b.name, 'es')),
      }));
  }, [stores]);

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
    setSelectedWorkerId(worker.id);
    setForm(EMPTY_FORM);
    setFormError(null);
    setShowForm(false);
  };

  if (isMobileLayout) return <WorkerMobilePortal />;

  return (
    <div className="workers-page">
      <header className="workers-header">
        <div>
          <h1>Trabajadores</h1>
          <p>Perfiles, jornadas de campo y facturas reportadas.</p>
        </div>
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
      </header>

      <p className="workers-demo-note">
        <span aria-hidden="true">ⓘ</span>
        Demo: Andrés y Laura están siempre disponibles; las asignaciones duran esta sesión y los perfiles nuevos no se guardan en la base de datos.
      </p>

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

      <details className="workers-panel workers-directory workers-accordion workers-page-accordion">
        <summary>Directorio de trabajadores<small>{workers.length} perfil(es)</small></summary>
        <div className="workers-collapsible-content">
          {workers.length === 0 ? (
            <div className="workers-empty">
              <strong>El directorio está vacío.</strong>
              <span>Crea un trabajador para poder asociar e importar sus jornadas.</span>
              <button type="button" className="workers-button workers-button--primary" onClick={() => setShowForm(true)}>Crear primer trabajador</button>
            </div>
          ) : (
            <div className="workers-directory-grid">
              {workers.map(worker => (
                <article className={`workers-profile-card ${selectedWorkerId === worker.id ? 'workers-profile-card--selected' : ''}`} key={worker.id}>
                  <span className="workers-avatar">{worker.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toLocaleUpperCase()).join('')}</span>
                  <div className="workers-profile-card-copy">
                    <strong>{worker.name}</strong>
                    <span>{worker.role}</span>
                    <small>ID · {worker.id}</small>
                    <small>{stores.filter(store => storeAssignments[store.id] === worker.id).length} tienda(s) asignada(s)</small>
                  </div>
                  <button
                    type="button"
                    className="workers-link-button"
                    aria-pressed={selectedWorkerId === worker.id}
                    onClick={() => {
                      const isSelected = selectedWorkerId === worker.id;
                      setSelectedWorkerId(isSelected ? null : worker.id);
                      setIsProfileExpanded(!isSelected);
                    }}
                  >
                    {selectedWorkerId === worker.id ? 'Perfil seleccionado' : 'Abrir perfil'}
                  </button>
                </article>
              ))}
            </div>
          )}
        </div>
      </details>

      {!isMobileLayout && (
        <WorkerStoresMap stores={stores} workers={workers} assignments={storeAssignments} />
      )}

      {!isMobileLayout && <details className="workers-panel workers-store-directory workers-accordion workers-page-accordion">
        <summary>Directorio de tiendas<small>{stores.length} tiendas · {storesByMunicipality.length} municipios</small></summary>
        <div className="workers-collapsible-content workers-store-municipalities">
          {storesByMunicipality.map(({ municipality, stores }) => (
            <details className="workers-store-municipality workers-accordion" key={municipality}>
              <summary className="workers-store-municipality-heading">
                <h3>{municipality}</h3>
                <span>{stores.length} tiendas</span>
              </summary>
              <div className="workers-store-directory-list">
                {stores.map(store => {
                  const workerIndex = workers.findIndex(worker => worker.id === storeAssignments[store.id]);
                  const assignedWorker = workers[workerIndex];
                  return (
                    <article className="workers-store-directory-item" key={store.id}>
                      <span
                        className="workers-store-marker"
                        style={{ backgroundColor: assignedWorker ? getWorkerRouteColor(assignedWorker, workerIndex) : '#64748b' }}
                        aria-hidden="true"
                      />
                      <div>
                        <strong>{store.name}</strong>
                        <span>{store.address}, {store.municipality}</span>
                        <small>{store.coordinates[0].toFixed(5)}, {store.coordinates[1].toFixed(5)}</small>
                        {store.approximate && <small>Ubicación demo aproximada</small>}
                      </div>
                      <span className="workers-store-owner">{assignedWorker?.name ?? 'Sin asignar'}</span>
                    </article>
                  );
                })}
              </div>
            </details>
          ))}
        </div>
      </details>}

      {selectedWorker && (
        <details
          className="workers-panel workers-profile-panel workers-accordion workers-page-accordion"
          open={isProfileExpanded}
          onToggle={event => setIsProfileExpanded(event.currentTarget.open)}
        >
          <summary className="workers-profile-summary">
            <span className="workers-avatar">{selectedWorker.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toLocaleUpperCase()).join('')}</span>
            <span>{selectedWorker.name}<small>{selectedWorker.role} · ID {selectedWorker.id}</small></span>
            <small>{stores.filter(store => storeAssignments[store.id] === selectedWorker.id).length} tiendas asignadas</small>
          </summary>
          <div className="workers-profile-content">
            <div className="workers-panel-heading">
              <div className="workers-detail-title">
                <div><h2>{selectedWorker.name}</h2><p>Perfil de trabajador</p></div>
              </div>
              <button type="button" className="workers-close" onClick={() => {
                setSelectedWorkerId(null);
                setIsProfileExpanded(false);
              }}>Cerrar perfil</button>
            </div>
            <details className="workers-store-assignment workers-accordion">
              <summary>Tiendas asignadas<small>{stores.filter(store => storeAssignments[store.id] === selectedWorker.id).length} tiendas</small></summary>
              <div className="workers-assignment-content">
                <div className="workers-section-heading">
                  <div>
                    <p>Marca las tiendas de su recorrido. Si ya pertenecen a otro trabajador, se reasignarán.</p>
                  </div>
                </div>
                <div className="workers-store-assignment-grid">
                  {stores.map(store => {
                    const isAssigned = storeAssignments[store.id] === selectedWorker.id;
                    const currentOwner = workers.find(worker => worker.id === storeAssignments[store.id]);
                    return (
                      <label className="workers-store-assignment-option" key={store.id}>
                        <input
                          type="checkbox"
                          checked={isAssigned}
                          aria-label={`${isAssigned ? 'Quitar' : 'Asignar'} ${store.name} ${store.municipality} ${isAssigned ? 'de' : 'a'} ${selectedWorker.name}`}
                          onChange={() => setStoreAssignments(current => ({
                            ...current,
                            [store.id]: isAssigned ? null : selectedWorker.id,
                          }))}
                        />
                        <span>
                          <strong>{store.name} · {store.municipality}</strong>
                          <small>{store.address}{store.approximate ? ' · ubicación demo aproximada' : ''}{currentOwner && !isAssigned ? ` · asignada a ${currentOwner.name}` : ''}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </details>
          </div>
        </details>
      )}

      {!isMobileLayout && <details className="workers-accordion workers-page-accordion workers-workdays-outer">
        <summary>Jornadas, consolidados y facturas<small>{selectedWorker ? selectedWorker.name : 'Todo el equipo'}</small></summary>
        <div className="workers-workdays-outer-content">
          <WorkdaysPanel
            workers={workers}
            selectedWorker={selectedWorker}
            onSelectWorker={workerId => {
              setSelectedWorkerId(workerId);
              setIsProfileExpanded(Boolean(workerId));
            }}
          />
        </div>
      </details>}
    </div>
  );
}
