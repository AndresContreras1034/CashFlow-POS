import { useCallback, useMemo, useState } from 'react';
import { useRouteOrder } from './useRouteOrder';
import { useColombiaDay } from './useColombiaDay';
import { effectiveScope, readScopeChoice, todayStores, writeScopeChoice, type RouteScope } from '../utils/routeScope';

/** «Hoy / Todas»: tiendas de la ruta de hoy (en su orden), alcance efectivo y aviso si hoy no hay ninguna. */
export function useRouteScope<T extends { id: string }>(workerId: string, stores: readonly T[]) {
  const routeIds = useRouteOrder(workerId);
  const day = useColombiaDay();
  const [stored, setStored] = useState<{ day: string; scope: RouteScope | null }>(() => ({ day, scope: readScopeChoice(day) }));
  // Al cambiar el día la elección de ayer no vale: se relee (queda null = «Hoy» por defecto).
  const choice = stored.day === day ? stored.scope : readScopeChoice(day);
  const today = useMemo(() => todayStores(stores, routeIds), [stores, routeIds]);
  const { scope, noToday } = effectiveScope(choice, today.length);
  const setScope = useCallback((next: RouteScope) => {
    writeScopeChoice(day, next);
    setStored({ day, scope: next });
  }, [day]);
  return { routeIds, today, scope, noToday, setScope };
}
