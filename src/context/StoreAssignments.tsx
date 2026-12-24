import { createContext, useCallback, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { WorkerProfile } from '../types/workforce';
import { isMobileApp } from '../utils/mobileMode';
import { readStored, writeStored } from '../utils/mobileStorage';
import type { RouteStore, StoreAssignments } from '../utils/routeStores';
import { getWorkerProfile } from '../utils/workerProfile';
import { listStores, saveStore, STORES_CHANGED } from '../services/mobileApp.service';

const WORKERS_KEY = 'cashflow-workers:v1';

interface StoreAssignmentsContextValue {
  assignments: StoreAssignments;
  setAssignments: Dispatch<SetStateAction<StoreAssignments>>;
  stores: RouteStore[];
  workers: WorkerProfile[];
  setWorkers: Dispatch<SetStateAction<WorkerProfile[]>>;
  addStore: (store: RouteStore, workerId: string) => Promise<void>;
  /** Actualiza una tienda que ya existe (p. ej. guardar su teléfono). Si no se puede guardar, propaga el error. */
  updateStore: (store: RouteStore, workerId: string) => Promise<void>;
}

const StoreAssignmentsContext = createContext<StoreAssignmentsContextValue | null>(null);

export function StoreAssignmentsProvider({ children }: { children: ReactNode }) {
  // El celular lee sus tiendas de la base. El escritorio parte vacío: perfiles y tiendas los crea el usuario.
  const [assignments, setAssignments] = useState<StoreAssignments>({});
  const [stores, setStores] = useState<RouteStore[]>([]);
  const [workers, setWorkers] = useState<WorkerProfile[]>(() => readStored<WorkerProfile[]>(WORKERS_KEY) ?? []);

  useEffect(() => {
    writeStored(WORKERS_KEY, workers);
  }, [workers]);

  useEffect(() => {
    if (!isMobileApp()) return;
    const workerId = getWorkerProfile().id;
    const load = () => void listStores(workerId)
      .then(saved => {
        setStores(saved);
        setAssignments(Object.fromEntries(saved.map(store => [store.id, workerId])));
      })
      .catch(error => console.error('No se pudieron cargar las tiendas', error));
    load();
    window.addEventListener(STORES_CHANGED, load);
    return () => window.removeEventListener(STORES_CHANGED, load);
  }, []);

  /** Si no se puede guardar, la tienda no se agrega y se propaga el error. */
  const addStore = useCallback(async (store: RouteStore, workerId: string) => {
    if (isMobileApp()) await saveStore(store, workerId);
    setStores(current => [...current, store]);
    setAssignments(current => ({ ...current, [store.id]: workerId }));
  }, []);

  const updateStore = useCallback(async (store: RouteStore, workerId: string) => {
    if (isMobileApp()) await saveStore(store, workerId);
    setStores(current => current.map(item => (item.id === store.id ? store : item)));
  }, []);

  return (
    <StoreAssignmentsContext.Provider value={{ assignments, setAssignments, stores, workers, setWorkers, addStore, updateStore }}>
      {children}
    </StoreAssignmentsContext.Provider>
  );
}

export function useStoreAssignments(): StoreAssignmentsContextValue {
  const context = useContext(StoreAssignmentsContext);
  if (!context) throw new Error('useStoreAssignments debe usarse dentro de StoreAssignmentsProvider.');
  return context;
}
