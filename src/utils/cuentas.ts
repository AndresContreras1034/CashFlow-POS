/**
 * Configuración ÚNICA de la página «Cuentas» (fusión de «Fiados» y «Deudas», F-01).
 *
 * Para cambiar el nombre de la página basta con editar `CUENTAS_PAGE_NAME`:
 * lo usan la barra lateral, los atajos, Ajustes, el título de la página, el tour
 * y la capacitación. Ver docs/CUENTAS-PAGINA-UNICA.md.
 */
export const CUENTAS_PAGE_NAME = 'Cuentas';

export const CUENTAS_PATH = '/cuentas';

export type CuentasTab = 'cobrar' | 'pagar';

export const CUENTAS_TABS: readonly { key: CuentasTab; label: string; hint: string }[] = [
  { key: 'cobrar', label: 'Por cobrar · Fiados', hint: 'Lo que te deben los clientes' },
  { key: 'pagar', label: 'Por pagar · Deudas', hint: 'Lo que debe el negocio' },
];

/** Pestaña que se abre la primera vez (la de uso diario). */
export const DEFAULT_CUENTAS_TAB: CuentasTab = 'cobrar';

export const CUENTAS_TAB_STORAGE_KEY = 'cashflow-pos-cuentas-tab';

export const isCuentasTab = (value: unknown): value is CuentasTab =>
  value === 'cobrar' || value === 'pagar';

export const cuentasTabLabel = (tab: CuentasTab): string =>
  CUENTAS_TABS.find(item => item.key === tab)?.label ?? tab;

export const cuentasTabPath = (tab: CuentasTab): string => `${CUENTAS_PATH}/${tab}`;

/** Última pestaña usada; si no hay (o está dañada) la de por defecto. Nunca lanza. */
export const readRememberedTab = (): CuentasTab => {
  try {
    const saved = localStorage.getItem(CUENTAS_TAB_STORAGE_KEY);
    return isCuentasTab(saved) ? saved : DEFAULT_CUENTAS_TAB;
  } catch {
    return DEFAULT_CUENTAS_TAB;
  }
};

export const rememberTab = (tab: CuentasTab): void => {
  try {
    localStorage.setItem(CUENTAS_TAB_STORAGE_KEY, tab);
  } catch {
    /* almacenamiento no disponible: solo vale para esta sesión */
  }
};

/** Rutas antiguas → pestaña a la que equivalen. */
export const LEGACY_ROUTES: Readonly<Record<string, CuentasTab>> = {
  '/fiados': 'cobrar',
  '/debts': 'pagar',
};

/**
 * Destino de una ruta antigua conservando parámetros (`?q=…`, filtros) y ancla.
 * `null` si la ruta no es una de las antiguas.
 */
export const legacyRedirectTarget = (pathname: string, search = '', hash = ''): string | null => {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const tab = LEGACY_ROUTES[normalized];
  return tab ? `${cuentasTabPath(tab)}${search}${hash}` : null;
};

/** Destino de `/cuentas` sin pestaña: la recordada, con los parámetros que traiga. */
export const rememberedTabTarget = (search = '', hash = ''): string =>
  `${cuentasTabPath(readRememberedTab())}${search}${hash}`;
