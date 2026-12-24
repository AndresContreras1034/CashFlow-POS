import { useEffect, useSyncExternalStore } from 'react';
import { WORKDAYS_IMPORTED } from '../services/autoImport';
import { loadTodoSnapshot, type TodoSnapshot } from '../services/todoInbox.service';
import { EMPTY_TODO_COUNTS } from '../utils/todoInbox';

export interface TodoInboxState extends TodoSnapshot {
  loading: boolean;
  /** Ya hubo al menos una consulta terminada. */
  loaded: boolean;
  updatedAt: number | null;
}

const REFRESH_MS = 30_000;

let state: TodoInboxState = {
  counts: EMPTY_TODO_COUNTS, truncated: {}, details: {}, failed: [], loading: false, loaded: false, updatedAt: null,
};
const listeners = new Set<() => void>();
let timer: number | undefined;
let today = '';
let request = 0;

const emit = (next: TodoInboxState) => {
  state = next;
  listeners.forEach(listener => listener());
};

/** Vuelve a consultar. Si dos consultas se cruzan, solo vale la última. */
export async function refreshTodoInbox(): Promise<void> {
  if (!today) return;
  const id = ++request;
  emit({ ...state, loading: true });
  try {
    const snapshot = await loadTodoSnapshot(today);
    if (id !== request) return;
    emit({ ...snapshot, loading: false, loaded: true, updatedAt: Date.now() });
  } catch {
    if (id === request) emit({ ...state, loading: false });
  }
}

const onImported = () => void refreshTodoInbox();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener(WORKDAYS_IMPORTED, onImported);
    timer = window.setInterval(() => { if (!document.hidden) void refreshTodoInbox(); }, REFRESH_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener(WORKDAYS_IMPORTED, onImported);
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    }
  };
};

/**
 * Estado compartido de la bandeja «Por hacer»: el menú y la página usan la misma consulta
 * (una sola cada 30 s, y de inmediato cuando llegan jornadas).
 */
export function useTodoInbox(todayKey: string): TodoInboxState & { refresh: () => Promise<void> } {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (todayKey !== today) {
      today = todayKey;
      void refreshTodoInbox();
    }
  }, [todayKey]);
  return { ...snapshot, refresh: refreshTodoInbox };
}
