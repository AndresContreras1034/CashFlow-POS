import type { CartLine } from './cart';
import type { CustomerRef } from '../components/customers/CustomerPicker';

const KEY = 'pos.cartDraft';
/** Un pedido a medias sirve el mismo día; más tarde ya es de otra visita. */
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
export interface CartDraft {
  cart: CartLine[]; customer: CustomerRef | null; storeId?: string;
  /** Cómo se iba a cobrar: sin esto, un fiado a medio escribir volvía como «Pagado». */
  collectMode?: 'paid' | 'credit' | 'delivery'; paidNow?: string; dueDate?: string;
}
const EMPTY: CartDraft = { cart: [], customer: null };

/** El pedido sin cobrar. Sobrevive a que Android cierre la app por falta de memoria. */
export function loadCartDraft(): CartDraft {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (CartDraft & { savedAt?: number }) | null;
    if (!value || !Array.isArray(value.cart) || Date.now() - (value.savedAt ?? 0) > MAX_AGE_MS) return EMPTY;
    const { savedAt, ...draft } = value;
    return draft;
  } catch {
    return EMPTY;
  }
}

export function saveCartDraft(draft: CartDraft) {
  try {
    if (draft.cart.length === 0 && !draft.customer) {
      localStorage.removeItem(KEY);
      return;
    }
    // El plazo cuenta desde el último cambio: abrir «Ventas» no renueva un pedido viejo.
    const old = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { savedAt?: number } | null;
    const { savedAt, ...before } = old ?? {};
    const same = savedAt !== undefined && JSON.stringify(before) === JSON.stringify(draft);
    localStorage.setItem(KEY, JSON.stringify({ ...draft, savedAt: same ? savedAt : Date.now() }));
  } catch { /* sin almacenamiento: el pedido solo vive en la pantalla */ }
}

export interface SaleAttempt { fingerprint: string; key: string }
const ATTEMPT_KEY = 'pos.cartAttempt';

/** El intento de cobro sobrevive con el pedido: repetirlo tras un cierre devuelve la misma venta, no otra. */
export function loadSaleAttempt(): SaleAttempt | null {
  try {
    const value = JSON.parse(localStorage.getItem(ATTEMPT_KEY) ?? 'null') as SaleAttempt | null;
    return value && typeof value.fingerprint === 'string' && typeof value.key === 'string' ? value : null;
  } catch {
    return null;
  }
}

export function saveSaleAttempt(attempt: SaleAttempt | null) {
  try {
    if (attempt) localStorage.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
    else localStorage.removeItem(ATTEMPT_KEY);
  } catch { /* sin almacenamiento: el intento solo vive en la pantalla */ }
}
