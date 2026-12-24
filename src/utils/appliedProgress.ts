import type { DeviceProgress } from '../services/workdayImport.service';

/** Una línea por celular, en palabras de dueño: «Andrés: el inventario ya incluye hasta la venta 41 de 45 (faltan 4)». */
export function appliedLines(progress: DeviceProgress[], workers: { id: string; name: string }[]): string[] {
  return progress
    .filter(item => item.known_max > 0)
    .map(item => {
      const name = workers.find(worker => worker.id === item.worker_id)?.name ?? item.worker_id ?? item.device_id;
      if (item.known_max === item.applied_through) return `${name}: el inventario ya incluye todas sus ventas (hasta la ${item.applied_through}).`;
      const missing = item.not_applied === 1 ? 'falta 1 por incluir' : `faltan ${item.not_applied} por incluir`;
      return `${name}: el inventario incluye hasta la venta ${item.applied_through} de ${item.known_max} (${missing}).`;
    });
}
