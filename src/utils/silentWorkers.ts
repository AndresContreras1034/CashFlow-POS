import type { SilentWorker } from '../services/fieldTeam.service';

/** «Ana: sin señal desde hace 3 días» / «Beto: nunca ha mandado nada». */
export const silentText = (worker: SilentWorker): string => {
  if (worker.hours_silent === null) return `${worker.name}: aún no ha mandado nada al PC`;
  const hours = worker.hours_silent;
  if (hours < 48) return `${worker.name}: sin señal desde hace ${hours} h`;
  const days = Math.floor(hours / 24);
  return `${worker.name}: sin señal desde hace ${days} días`;
};
