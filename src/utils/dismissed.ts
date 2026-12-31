/** Rechazos que el administrador ya atendió: se recuerda el último visto en este PC. */
const keyOf = (list: string) => `cashflow-dismissed:${list}`;

const lastSeen = (list: string): number => {
  try { return Number(globalThis.localStorage?.getItem(keyOf(list))) || 0; } catch { return 0; }
};

export const withoutDismissed = <T extends { id: number }>(list: string, rows: T[]): T[] => {
  const seen = lastSeen(list);
  return seen > 0 ? rows.filter(row => row.id > seen) : rows;
};

export function dismissRows(list: string, rows: readonly { id: number }[]): void {
  const last = Math.max(lastSeen(list), ...rows.map(row => row.id));
  try { globalThis.localStorage?.setItem(keyOf(list), String(last)); } catch { /* sin almacenamiento: vuelve a salir */ }
}
