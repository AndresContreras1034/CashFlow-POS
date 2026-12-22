/** Utilidades de entregas: días de la semana (1 = lunes … 7 = domingo) y validaciones. */

export const WEEKDAYS = [
  { value: 1, label: 'Lunes' },
  { value: 2, label: 'Martes' },
  { value: 3, label: 'Miércoles' },
  { value: 4, label: 'Jueves' },
  { value: 5, label: 'Viernes' },
  { value: 6, label: 'Sábado' },
  { value: 7, label: 'Domingo' },
] as const;

export const weekdayLabel = (weekday: number): string =>
  WEEKDAYS.find(day => day.value === weekday)?.label ?? 'Día desconocido';

/** Día de la semana (1 = lunes) de una fecha `YYYY-MM-DD`, sin depender de la zona horaria. */
export function weekdayOf(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  const js = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return js === 0 ? 7 : js;
}

/** Suma días a una fecha `YYYY-MM-DD`. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Lunes de la semana que contiene la fecha. */
export const mondayOf = (date: string): string => addDays(date, 1 - weekdayOf(date));

/** Fecha de ese día de la semana dentro de la semana que empieza en `monday`. */
export const dateInWeek = (monday: string, weekday: number): string => addDays(monday, weekday - 1);

/** Mensaje de error del formulario de entregador, o `null` si está bien. */
export function driverFormError(form: { name: string; phone: string }): string | null {
  if (!form.name.trim()) return 'Escribe el nombre del entregador.';
  if (form.name.trim().length > 120) return 'El nombre admite hasta 120 caracteres.';
  if (form.phone.trim() && !/^[0-9+()\-\s]{6,40}$/.test(form.phone.trim())) {
    return 'El teléfono solo puede llevar números, espacios, + y guiones (mínimo 6 dígitos).';
  }
  return null;
}

/** Mueve un elemento de la lista una posición (-1 arriba, +1 abajo) sin mutar. */
export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items];
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
