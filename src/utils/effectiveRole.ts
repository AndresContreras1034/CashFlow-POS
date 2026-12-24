/**
 * ROL-04: el rol que vale HOY. Función pura: con la capacidad `rolePerDay` apagada, o sin `dayRoles`, es el `role`
 * de siempre. Regla del diseño: las entregas NUNCA se ocultan por rol (un vendedor con entregas hoy ve ambas cosas).
 */
import { weekdayNumber, type Agenda, type DayRole } from './agenda';

/** ¿Hay entregas programadas ese día de Colombia (`AAAA-MM-DD`) en la agenda? */
export const hasDeliveriesOn = (agenda: Pick<Agenda, 'weeks'>, day: string): boolean =>
  (agenda.weeks[String(weekdayNumber(day))] ?? []).some(entry => entry.kind === 'delivery');

export function effectiveRole(agenda: Pick<Agenda, 'role' | 'dayRoles' | 'weeks'>, day: string, rolePerDayOn: boolean): DayRole {
  const base: DayRole = rolePerDayOn ? agenda.dayRoles?.[String(weekdayNumber(day))] ?? agenda.role : agenda.role;
  // Solo con la capacidad encendida un vendedor «sube» a ambos: apagada es idéntico a hoy (rol único, entregas aparte).
  if (rolePerDayOn && base === 'seller' && hasDeliveriesOn(agenda, day)) return 'both';
  return base;
}
