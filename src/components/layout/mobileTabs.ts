export type MobileTab = { to: string; label: string; icon: string };

export const mobileTabs: MobileTab[] = [
  { to: '/workers', label: 'Inicio', icon: 'home' },
  { to: '/sales', label: 'Vender', icon: 'sales' },
  { to: '/inventory', label: 'Inventario', icon: 'inventory' },
  { to: '/sales-history', label: 'Historial', icon: 'history' },
  { to: '/worker-report', label: 'Informes', icon: 'report' },
  { to: '/worker-json', label: 'Hoy', icon: 'json' },
];

/** Pantallas que existen en el celular aunque no tengan pestaña. */
export const extraAllowedPaths = ['/worker-stores', '/training', '/fiados'];

export function allowedPathsFor(tabs: MobileTab[]): Set<string> {
  return new Set([...tabs.map(tab => tab.to), ...extraAllowedPaths]);
}
