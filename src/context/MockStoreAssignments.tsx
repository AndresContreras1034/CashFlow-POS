import { createContext, useCallback, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { DEFAULT_STORE_ASSIGNMENTS, MOCK_STORES, type MockStore, type StoreAssignments } from '../utils/mockStores';
import { isMobileApp } from '../utils/mobileMode';
import { readStored, writeStored } from '../utils/mobileStorage';

interface MockStoreAssignmentsContextValue {
  assignments: StoreAssignments;
  setAssignments: Dispatch<SetStateAction<StoreAssignments>>;
  stores: MockStore[];
  addStore: (store: MockStore, workerId: string) => void;
}

/** El celular conserva sus tiendas; en el escritorio la demo se reinicia como siempre. */
const STORAGE_KEY = 'cashflow-mobile-stores:v1';
interface StoredStores { assignments: StoreAssignments; stores: MockStore[] }
const loadStored = (): StoredStores | null =>
  isMobileApp() ? readStored<StoredStores>(STORAGE_KEY) : null;

const MockStoreAssignmentsContext = createContext<MockStoreAssignmentsContextValue | null>(null);

export function MockStoreAssignmentsProvider({ children }: { children: ReactNode }) {
  const [assignments, setAssignments] = useState<StoreAssignments>(
    () => loadStored()?.assignments ?? (isMobileApp() ? {} : { ...DEFAULT_STORE_ASSIGNMENTS }),
  );
  const [stores, setStores] = useState<MockStore[]>(
    () => loadStored()?.stores ?? (isMobileApp() ? [] : [...MOCK_STORES]),
  );
  useEffect(() => {
    if (isMobileApp()) writeStored(STORAGE_KEY, { assignments, stores });
  }, [assignments, stores]);
  const addStore = useCallback((store: MockStore, workerId: string) => {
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
