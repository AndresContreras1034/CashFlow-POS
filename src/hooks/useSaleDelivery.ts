import { useEffect, useState } from 'react';
import { ACTIVITY_EVENT, sentSaleIds, unconfirmedWorkdays } from '../services/mobileApp.service';
import { loadQueue } from '../utils/driveSync';
import { classifySaleDelivery, type SaleDelivery } from '../utils/saleDelivery';
import { isMobileApp } from '../utils/mobileMode';
import { scheduleUiRefresh } from '../utils/accessibility';

const REFRESH_MS = 60_000;

/** Estado real de envío de cada venta de la lista (ver `utils/saleDelivery.ts`). Sin dato = no se marca nada. */
export function useSaleDelivery(saleIds: readonly number[]): ReadonlyMap<number, SaleDelivery> {
  const [states, setStates] = useState<ReadonlyMap<number, SaleDelivery>>(new Map());
  const key = saleIds.join(',');
  useEffect(() => {
    if (!isMobileApp() || saleIds.length === 0) { setStates(new Map()); return undefined; }
    let live = true;
    const load = () => {
      void Promise.all([sentSaleIds(saleIds), unconfirmedWorkdays()]).then(([sent, unconfirmed]) => {
        if (!live) return;
        setStates(classifySaleDelivery(saleIds, sent, unconfirmed, new Set(loadQueue().map(item => item.exportId))));
      }).catch(() => { if (live) setStates(new Map()); });
    };
    load();
    const stopRefresh = scheduleUiRefresh(load, REFRESH_MS);
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    return () => { live = false; stopRefresh(); globalThis.removeEventListener(ACTIVITY_EVENT, load); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return states;
}
