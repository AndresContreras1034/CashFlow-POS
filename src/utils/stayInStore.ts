/**
 * «Seguir en esta tienda» (feria/mostrador): tras vender se queda la misma tienda elegida.
 * Se recuerda solo durante el día: mañana arranca apagado para no dejarlo prendido por olvido.
 */
import { readStored, writeStored } from './mobileStorage';

const KEY = 'cashflow.mobile.stayInStore';

export const readStayInStore = (day: string): boolean => readStored<{ day: string; on: boolean }>(KEY)?.day === day
  && readStored<{ day: string; on: boolean }>(KEY)?.on === true;

export const writeStayInStore = (day: string, on: boolean): void => { writeStored(KEY, { day, on }); };
