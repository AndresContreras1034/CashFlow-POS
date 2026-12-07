import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { DEFAULT_STORE_ASSIGNMENTS, type StoreAssignments } from '../utils/mockStores';

interface MockStoreAssignmentsContextValue {
  assignments: StoreAssignments;
  setAssignments: Dispatch<SetStateAction<StoreAssignments>>;
}

const MockStoreAssignmentsContext = createContext<MockStoreAssignmentsContextValue | null>(null);

export function MockStoreAssignmentsProvider({ children }: { children: ReactNode }) {
  const [assignments, setAssignments] = useState<StoreAssignments>(() => ({ ...DEFAULT_STORE_ASSIGNMENTS }));
  return (
    <MockStoreAssignmentsContext.Provider value={{ assignments, setAssignments }}>
      {children}
    </MockStoreAssignmentsContext.Provider>
  );
}

export function useMockStoreAssignments(): MockStoreAssignmentsContextValue {
  const context = useContext(MockStoreAssignmentsContext);
  if (!context) throw new Error('useMockStoreAssignments debe usarse dentro de MockStoreAssignmentsProvider.');
  return context;
}
