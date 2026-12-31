import { useEffect, useState } from 'react';
import { useColombiaDay } from '../../hooks/useColombiaDay';
import { ACTIVITY_EVENT, listSales } from '../../services/mobileApp.service';
import { colombiaDay } from '../../utils/liveDay';
import { isMobileApp } from '../../utils/mobileMode';

/** Lo vendido hoy (ventas completadas), se actualiza con cada venta. */
export function useToday(): { count: number; total: number } {
  const [today, setToday] = useState({ count: 0, total: 0 });
  // Pasada la medianoche «lo de hoy» vuelve a empezar aunque la pantalla siga abierta.
  const currentDay = useColombiaDay();
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    const load = () => {
      const day = colombiaDay(Date.now());
      void listSales({ date_from: day, date_to: day, status: 'completed', page_size: 1 })
        .then(page => setToday({ count: page.total, total: page.total_amount ?? 0 }))
        .catch(() => undefined);
    };
    load();
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    return () => globalThis.removeEventListener(ACTIVITY_EVENT, load);
  }, [currentDay]);
  return today;
}
