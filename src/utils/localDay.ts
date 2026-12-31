/** Día en Colombia (AAAA-MM-DD) de una marca de tiempo: cortar el ISO en UTC adelanta la fecha desde las 19:00. */
export const localDay = (value: string): string =>
  new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
