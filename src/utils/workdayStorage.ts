import type { WorkdayExport } from '../types/workforce';

const KEY = 'cashflow-workdays:v1';

/** Jornadas ya importadas, para que la lista sobreviva al cerrar la aplicación. */
export function loadWorkdays(storage: Pick<Storage, 'getItem'> = localStorage): WorkdayExport[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item): item is WorkdayExport => typeof item?.export_id === 'string' && typeof item?.worker?.id === 'string')
      : [];
  } catch {
    return [];
  }
}

export function saveWorkdays(workdays: WorkdayExport[], storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(KEY, JSON.stringify(workdays));
  } catch {
    // Sin espacio o sin almacenamiento: la lista queda solo en memoria.
  }
}
