/**
 * Nombres de los archivos que salen del celular, para reconocerlos en Drive o
 * en el correo: `Tipo_AAAA-MM-DD_HH-mm_Nombre.ext`, sin tildes ni símbolos.
 */
import { readStored, writeStored } from './mobileStorage';

const RECENT_KEY = 'cashflow.recentFileNames';
const two = (value: number) => String(value).padStart(2, '0');

/** Parte del nombre sin tildes ni caracteres inválidos, recortada. */
export const fileSlug = (value: string, fallback = 'vendedor'): string => value
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .replace(/[^A-Za-z0-9]+/g, '-')
  .replace(/^-+/, '')
  .slice(0, 40)
  .replace(/-+$/, '') || fallback;

export const localDay = (date: Date): string =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;

export const exportName = (
  type: string, day: string, time: Date, person: string, extension: string,
): string => `${type}_${day}_${two(time.getHours())}-${two(time.getMinutes())}_${fileSlug(person)}.${extension}`;

/**
 * Dos archivos en el mismo minuto se llamarían igual, y Android guarda el
 * segundo como «….json (1)», sin extensión: se le agrega «-2».
 */
export function unusedName(name: string): string {
  const recent = readStored<string[]>(RECENT_KEY) ?? [];
  const dot = name.indexOf('.');
  let result = name;
  for (let n = 2; recent.includes(result); n += 1) {
    result = `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
  }
  writeStored(RECENT_KEY, [result, ...recent].slice(0, 30));
  return result;
}
