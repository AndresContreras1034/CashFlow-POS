import { createContext, useCallback, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { DEFAULT_STORE_ASSIGNMENTS, MOCK_STORES, type MockStore, type StoreAssignments } from '../utils/mockStores';
import { isMobileApp } from '../utils/mobileMode';
import { getWorkerProfile } from '../utils/workerProfile';
import { listStores, saveStore } from '../services/mobileApp.service';

interface MockStoreAssignmentsContextValue {
  assignments: StoreAssignments;
  setAssignments: Dispatch<SetStateAction<StoreAssignments>>;
  stores: MockStore[];
  addStore: (store: MockStore, workerId: string) => Promise<void>;
}

const MockStoreAssignmentsContext = createContext<MockStoreAssignmentsContextValue | null>(null);

export function MockStoreAssignmentsProvider({ children }: { children: ReactNode }) {
  // El celular lee sus tiendas de la base; el escritorio usa las de ejemplo.
  const [assignments, setAssignments] = useState<StoreAssignments>(
    () => isMobileApp() ? {} : { ...DEFAULT_STORE_ASSIGNMENTS },
  );
  const [stores, setStores] = useState<MockStore[]>(() => isMobileApp() ? [] : [...MOCK_STORES]);

  useEffect(() => {
    if (!isMobileApp()) return;
    const workerId = getWorkerProfile().id;
    void listStores(workerId)
      .then(saved => {
        setStores(saved);
        setAssignments(Object.fromEntries(saved.map(store => [store.id, workerId])));
      })
      .catch(error => console.error('No se pudieron cargar las tiendas', error));
  }, []);

  /** Si no se puede guardar, la tienda no se agrega y se propaga el error. */
  const addStore = useCallback(async (store: MockStore, workerId: string) => {
    if (isMobileApp()) await saveStore(store, workerId);
    setStores(current => [...current, store]);
    setAssignments(current => ({ ...current, [store.id]: workerId }));
  }, []);

  return (
    <MockStoreAssignmentsContext.Provider value={{ assignments, setAssignments, stores, addStore }}>
      {children}
    </MockStoreAssignmentsContext.Provider>
  );
}

export function useMockStoreAssignments(): MockStoreAssignmentsContextValue {
  const context = useContext(MockStoreAssignmentsContext);
  if (!context) throw new Error('useMockStoreAssignments debe usarse dentro de MockStoreAssignmentsProvider.');
  return context;
}
