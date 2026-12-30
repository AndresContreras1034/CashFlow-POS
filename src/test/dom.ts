/**
 * Ayudas para pruebas de componentes con interacción real (jsdom + Testing Library).
 * Uso: el archivo de prueba se llama `*.dom.test.tsx` y empieza con `// @vitest-environment jsdom`.
 * Las demás pruebas (entorno node) no importan este archivo y no cambian.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, vi } from 'vitest';

/** Simula el WebView de Android de la app (isMobileApp() = true). Requiere el vi.mock de `@tauri-apps/api/core` del archivo. */
export function actAsAndroid(): void {
  Object.defineProperty(globalThis.navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 14) Mobile', configurable: true });
}

export function setupDom(): void {
  beforeEach(() => {
    globalThis.localStorage.clear();
    globalThis.sessionStorage?.clear();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    if (!window.matchMedia) {
      window.matchMedia = ((query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener: () => undefined, removeEventListener: () => undefined,
        addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });
}

export const user = () => userEvent.setup();
