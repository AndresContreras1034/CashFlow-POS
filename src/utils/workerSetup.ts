/** Archivo con el que el celular de un vendedor se configura. Sin claves. */
export interface WorkerSetupFile {
  format: 'cashflow-worker-setup';
  format_version: 1;
  worker: { id: string; name: string };
  admin_email: string | null;
  business_name: string;
  /** Solo si Ajustes tiene teléfono. */
  business_phone?: string;
}

export function buildWorkerSetup(
  worker: { id: string; name: string },
  business: { email: string | null; business_name: string; phone?: string | null },
): WorkerSetupFile {
  const phone = business.phone?.trim();
  return {
    format: 'cashflow-worker-setup',
    format_version: 1,
    worker: { id: worker.id, name: worker.name },
    admin_email: business.email?.trim() || null,
    business_name: business.business_name,
    ...(phone ? { business_phone: phone } : {}),
  };
}

export const workerSetupFileName = (workerId: string): string =>
  `configuracion-${workerId.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')}.json`;

/** Sin distinguir mayúsculas, espacios ni ceros a la izquierda de cada número. */
const loose = (id: string): string =>
  id.toLowerCase().replace(/\s+/g, '').replace(/\d+/g, digits => digits.replace(/^0+(?=\d)/, ''));

/** El ID ya registrado al que se parece uno que todavía no existe. */
export function similarWorkerId(id: string, existing: string[]): string | null {
  if (existing.includes(id)) return null;
  const target = loose(id);
  return existing.find(other => loose(other) === target) ?? null;
}
