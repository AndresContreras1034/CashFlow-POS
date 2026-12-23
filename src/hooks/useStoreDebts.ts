import { useCallback, useEffect, useState } from 'react';
import { ACTIVITY_EVENT, CREDITS_CHANGED, listCredits } from '../services/mobileApp.service';
import { debtByStore, type StoreDebt } from '../utils/storeDebt';
import { isMobileApp } from '../utils/mobileMode';

/** Deuda abierta por negocio (fiados locales). Se relee al cambiar fiados/abonos o la actividad. Sin datos = vacío. */
export function useStoreDebts(): ReadonlyMap<string, StoreDebt> {
  const [debts, setDebts] = useState<ReadonlyMap<string, StoreDebt>>(new Map());
  const load = useCallback(() => {
    listCredits().then(rows => setDebts(debtByStore(rows))).catch(() => { /* La deuda es informativa. */ });
  }, []);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    load();
    globalThis.addEventListener(CREDITS_CHANGED, load);
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    return () => {
      globalThis.removeEventListener(CREDITS_CHANGED, load);
      globalThis.removeEventListener(ACTIVITY_EVENT, load);
    };
  }, [load]);
  return debts;
}
