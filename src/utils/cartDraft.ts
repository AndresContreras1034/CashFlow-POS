import type { CartLine } from './cart';
import type { CustomerRef } from '../components/customers/CustomerPicker';

const KEY = 'pos.cartDraft';
export interface CartDraft {
  cart: CartLine[]; customer: CustomerRef | null; storeId?: string;
  /** Cómo se iba a cobrar: sin esto, un fiado a medio escribir volvía como «Pagado». */
  collectMode?: 'paid' | 'credit' | 'delivery'; paidNow?: string; dueDate?: string;
}
const EMPTY: CartDraft = { cart: [], customer: null };

/** El pedido sin cobrar. Vive mientras la app siga abierta (sessionStorage). */
export function loadCartDraft(): CartDraft {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as CartDraft | null;
    return value && Array.isArray(value.cart) ? value : EMPTY;
  } catch {
    return EMPTY;
  }
}

export function saveCartDraft(draft: CartDraft) {
  try {
    if (draft.cart.length === 0 && !draft.customer) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch { /* sin almacenamiento: el pedido solo vive en la pantalla */ }
}
