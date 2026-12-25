import { newIdempotencyKey } from './debts';

/**
 * Clave de una orden de dinero. Reintentar LO MISMO usa la misma clave (el PC responde lo que ya hizo,
 * sin cobrar otra vez); cambiar los datos o terminar bien estrena clave.
 */
export interface OrderKey {
  /** Clave para estos datos: igual mientras no cambien. */
  keyFor: (...data: (string | number)[]) => string;
  /** La orden terminó bien: la próxima, aunque sea idéntica, es otra. */
  done: () => void;
}

export function createOrderKey(newKey: () => string = newIdempotencyKey): OrderKey {
  let current: { data: string; key: string } | null = null;
  return {
    keyFor: (...parts) => {
      const data = JSON.stringify(parts);
      if (current?.data !== data) current = { data, key: newKey() };
      return current.key;
    },
    done: () => { current = null; },
  };
}
