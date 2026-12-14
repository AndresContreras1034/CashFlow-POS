// Nombres de los archivos que genera la app:
// Tipo_AAAA-MM-DD[_HH-mm]_Nombre.ext, sin tildes ni caracteres que Windows
// o Android rechacen. El celular usa el mismo formato.

const MAX_PART = 40;

/** «Tienda Ñoño, N.º 2» → «Tienda-Nono-N-2». Vacío si no queda nada. */
export const fileSlug = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_PART)
    .replace(/-+$/, '');

/** Fecha y hora del equipo: «2026-12-15_18-30». */
export const fileMoment = (now: Date = new Date()): string => {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}-${two(now.getMinutes())}`;
};

export const fileName = (
  type: string,
  date: string,
  extension: string,
  ...names: (string | null | undefined)[]
): string =>
  `${[type, date, ...names.map(name => fileSlug(name ?? ''))].filter(Boolean).join('_')}.${extension}`;
