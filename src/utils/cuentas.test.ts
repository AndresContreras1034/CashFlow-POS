import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const storage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
};

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => undefined, removeEventListener: () => undefined });
});
afterEach(() => vi.unstubAllGlobals());

import {
  CUENTAS_PAGE_NAME,
  CUENTAS_PATH,
  CUENTAS_TABS,
  CUENTAS_TAB_STORAGE_KEY,
  DEFAULT_CUENTAS_TAB,
  cuentasTabPath,
  legacyRedirectTarget,
  readRememberedTab,
  rememberTab,
  rememberedTabTarget,
} from './cuentas';
import { NAVIGATION_SHORTCUTS, readNavigationShortcuts, readNavigationVisibility } from './shortcuts';

describe('Cuentas: configuración', () => {
  it('el nombre por defecto es «Cuentas» y las pestañas son Por cobrar · Fiados / Por pagar · Deudas', () => {
    expect(CUENTAS_PAGE_NAME).toBe('Cuentas');
    expect(CUENTAS_TABS.map(tab => tab.label)).toEqual(['Por cobrar · Fiados', 'Por pagar · Deudas']);
    expect(DEFAULT_CUENTAS_TAB).toBe('cobrar');
  });
});

describe('Cuentas: recordar la pestaña', () => {
  it('sin nada guardado abre «Por cobrar»', () => {
    expect(readRememberedTab()).toBe('cobrar');
    expect(rememberedTabTarget()).toBe('/cuentas/cobrar');
  });

  it('recuerda la última pestaña y conserva los parámetros al entrar por /cuentas', () => {
    rememberTab('pagar');
    expect(readRememberedTab()).toBe('pagar');
    expect(rememberedTabTarget('?q=Dulces', '#x')).toBe('/cuentas/pagar?q=Dulces#x');
  });

  it('un valor guardado dañado vuelve al por defecto, sin lanzar', () => {
    store.set(CUENTAS_TAB_STORAGE_KEY, 'otra-cosa');
    expect(readRememberedTab()).toBe('cobrar');
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('no disponible'); }, setItem: () => { throw new Error('no disponible'); } });
    expect(readRememberedTab()).toBe('cobrar');
    expect(() => rememberTab('pagar')).not.toThrow();
  });
});

describe('Cuentas: redirecciones de las rutas viejas', () => {
  it('/debts va a Por pagar y /fiados a Por cobrar', () => {
    expect(legacyRedirectTarget('/debts')).toBe('/cuentas/pagar');
    expect(legacyRedirectTarget('/fiados')).toBe('/cuentas/cobrar');
  });

  it('conserva parámetros y ancla (p. ej. el enlace desde Proveedores)', () => {
    expect(legacyRedirectTarget('/debts', '?q=Dulces%20SA&due=overdue&page=2', '#lista')).toBe(
      '/cuentas/pagar?q=Dulces%20SA&due=overdue&page=2#lista',
    );
    expect(legacyRedirectTarget('/fiados/', '?x=1')).toBe('/cuentas/cobrar?x=1');
  });

  it('otras rutas no se tocan', () => {
    expect(legacyRedirectTarget('/inventory')).toBeNull();
    expect(legacyRedirectTarget('/cuentas/pagar')).toBeNull();
  });

  it('cuentasTabPath construye las rutas nuevas', () => {
    expect(cuentasTabPath('cobrar')).toBe(`${CUENTAS_PATH}/cobrar`);
  });
});

describe('Cuentas: atajos y visibilidad del menú', () => {
  it('hay una sola entrada «Cuentas» y ya no «Deudas» / «Fiados»', () => {
    const paths = NAVIGATION_SHORTCUTS.map(item => item.path as string);
    expect(paths).toContain('/cuentas');
    expect(paths).not.toContain('/debts');
    expect(paths).not.toContain('/fiados');
    expect(NAVIGATION_SHORTCUTS.find(item => item.path === '/cuentas')?.label).toBe(CUENTAS_PAGE_NAME);
  });

  it('el atajo guardado de Fiados (o, si no, el de Deudas) pasa a Cuentas', () => {
    store.set('cashflow-pos-navigation-shortcuts', JSON.stringify({ '/debts': 'D', '/fiados': 'F' }));
    expect(readNavigationShortcuts()['/cuentas']).toBe('F');
    store.set('cashflow-pos-navigation-shortcuts', JSON.stringify({ '/debts': 'D' }));
    expect(readNavigationShortcuts()['/cuentas']).toBe('D');
  });

  it('un atajo ya guardado para Cuentas no se pisa', () => {
    store.set('cashflow-pos-navigation-shortcuts', JSON.stringify({ '/cuentas': 'C', '/fiados': 'F' }));
    expect(readNavigationShortcuts()['/cuentas']).toBe('C');
  });

  it('Cuentas queda oculta solo si estaban ocultas las dos entradas viejas', () => {
    const key = 'cashflow-pos-navigation-visibility';
    store.set(key, JSON.stringify({ '/debts': false, '/fiados': false }));
    expect(readNavigationVisibility()['/cuentas']).toBe(false);
    store.set(key, JSON.stringify({ '/debts': false }));
    expect(readNavigationVisibility()['/cuentas']).toBeUndefined();
    store.set(key, JSON.stringify({ '/debts': false, '/fiados': false, '/cuentas': true }));
    expect(readNavigationVisibility()['/cuentas']).toBe(true);
  });
});
