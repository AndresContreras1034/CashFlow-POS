import { CUENTAS_PAGE_NAME, CUENTAS_PATH } from './cuentas';

export const NAVIGATION_SHORTCUTS = [
  { path: '/por-hacer', label: 'Por hacer' },
  { path: '/inventory', label: 'Inventario' },
  { path: '/sales-history', label: 'Historial ventas' },
  { path: '/returns', label: 'Devoluciones' },
  { path: '/customers', label: 'Clientes' },
  { path: CUENTAS_PATH, label: CUENTAS_PAGE_NAME },
  { path: '/suppliers', label: 'Proveedores' },
  { path: '/suppliers/purchases', label: 'Facturas de compra' },
  { path: '/workers', label: 'Trabajadores' },
  { path: '/deliveries', label: 'Entregas' },
  { path: '/reports', label: 'Reportes' },
  { path: '/audit', label: 'Auditoría' },
  { path: '/settings', label: 'Ajustes' },
] as const;

export type NavigationPath = (typeof NAVIGATION_SHORTCUTS)[number]['path'];
export type NavigationShortcuts = Partial<Record<NavigationPath, string>>;
export type NavigationVisibility = Partial<Record<NavigationPath, boolean>>;

const STORAGE_KEY = 'cashflow-pos-navigation-shortcuts';
const UPDATED_EVENT = 'cashflow-pos-shortcuts-updated';
const VISIBILITY_STORAGE_KEY = 'cashflow-pos-navigation-visibility';
const VISIBILITY_UPDATED_EVENT = 'cashflow-pos-navigation-visibility-updated';

/**
 * «Deudas» (/debts) y «Fiados» (/fiados) ahora son una sola entrada («Cuentas»).
 * Lo que el usuario ya tenía guardado para las dos entradas viejas se traslada a la nueva
 * mientras no haya nada guardado para ella: el atajo de Fiados (o, si no, el de Deudas) y
 * «oculta» solo si estaban ocultas las dos.
 */
const migrateLegacyShortcut = (
  raw: Record<string, unknown>,
  shortcuts: NavigationShortcuts,
): NavigationShortcuts => {
  if (shortcuts[CUENTAS_PATH]) return shortcuts;
  for (const legacy of ['/fiados', '/debts']) {
    const key = raw[legacy];
    if (typeof key === 'string' && isSupportedShortcut(key)) {
      return { ...shortcuts, [CUENTAS_PATH]: key };
    }
  }
  return shortcuts;
};

const migrateLegacyVisibility = (
  raw: Record<string, unknown>,
  visibility: NavigationVisibility,
): NavigationVisibility => {
  if (typeof visibility[CUENTAS_PATH] === 'boolean') return visibility;
  if (raw['/fiados'] === false && raw['/debts'] === false) {
    return { ...visibility, [CUENTAS_PATH]: false };
  }
  return visibility;
};

export const readNavigationVisibility = (): NavigationVisibility => {
  const saved = localStorage.getItem(VISIBILITY_STORAGE_KEY);
  if (!saved) return {};

  const parsed: unknown = JSON.parse(saved);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('La configuración de secciones del menú guardada no es válida.');
  }

  const visibility: NavigationVisibility = {};
  for (const item of NAVIGATION_SHORTCUTS) {
    const isVisible = (parsed as Record<string, unknown>)[item.path];
    if (typeof isVisible === 'boolean') visibility[item.path] = isVisible;
  }
  return migrateLegacyVisibility(parsed as Record<string, unknown>, visibility);
};

export const saveNavigationVisibility = (visibility: NavigationVisibility): void => {
  localStorage.setItem(VISIBILITY_STORAGE_KEY, JSON.stringify(visibility));
  window.dispatchEvent(new Event(VISIBILITY_UPDATED_EVENT));
};

export const onNavigationVisibilityChanged = (callback: () => void): (() => void) => {
  window.addEventListener(VISIBILITY_UPDATED_EVENT, callback);
  return () => window.removeEventListener(VISIBILITY_UPDATED_EVENT, callback);
};

export const readNavigationShortcuts = (): NavigationShortcuts => {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (!saved) return {};

  const parsed: unknown = JSON.parse(saved);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('La configuración de atajos guardada no es válida.');
  }

  const shortcuts: NavigationShortcuts = {};
  for (const item of NAVIGATION_SHORTCUTS) {
    const key = (parsed as Record<string, unknown>)[item.path];
    if (typeof key === 'string' && isSupportedShortcut(key)) {
      shortcuts[item.path] = key;
    }
  }
  return migrateLegacyShortcut(parsed as Record<string, unknown>, shortcuts);
};

export const saveNavigationShortcuts = (shortcuts: NavigationShortcuts): void => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(shortcuts));
  window.dispatchEvent(new Event(UPDATED_EVENT));
};

export const onNavigationShortcutsChanged = (callback: () => void): (() => void) => {
  window.addEventListener(UPDATED_EVENT, callback);
  return () => window.removeEventListener(UPDATED_EVENT, callback);
};

export const isSupportedShortcut = (key: string): boolean =>
  /^[A-Z0-9]$/.test(key) || /^F([1-9]|1[0-2])$/.test(key);

export const formatShortcutKey = (key: string | undefined): string =>
  key ? (key.length === 1 ? key.toUpperCase() : key) : 'Sin asignar';
