/** Límites de «Configura tu celular»: los mismos que acepta el PC. */
export const MAX_WORKER_ID = 100;
export const MAX_WORKER_NAME = 100;

export interface WorkerSetup {
  worker: { id: string; name: string };
  adminEmail: string | null;
  businessName: string;
  /** Opcional: sin él, la factura no imprime teléfono. */
  businessPhone: string;
}

const invalid = () => new Error('El archivo de configuración tiene datos incompletos o inválidos.');

const text = (value: unknown, max: number): string => {
  if (typeof value !== 'string') throw invalid();
  const clean = value.trim();
  if (!clean || clean.length > max) throw invalid();
  return clean;
};

/** Valida el archivo que genera el PC (`cashflow-worker-setup`, versión 1). */
export function parseWorkerSetup(raw: string): WorkerSetup {
  if (!raw.trim()) throw new Error('El archivo llegó vacío (0 bytes). Vuelve a descargarlo y elígelo otra vez.');
  let value: {
    format?: unknown;
    format_version?: unknown;
    worker?: { id?: unknown; name?: unknown };
    admin_email?: unknown;
    business_name?: unknown;
    business_phone?: unknown;
  } | null;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('No se pudo leer el archivo. Pídelo otra vez al administrador.');
  }
  if (value?.format !== 'cashflow-worker-setup') {
    throw new Error('Este archivo no es una configuración de celular.');
  }
  if (value.format_version !== 1) {
    throw new Error('La configuración es de una versión más nueva. Actualiza la app.');
  }
  const email = value.admin_email;
  if (email !== null && email !== undefined && (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))) {
    throw invalid();
  }
  return {
    worker: {
      id: text(value.worker?.id, MAX_WORKER_ID),
      name: text(value.worker?.name, MAX_WORKER_NAME),
    },
    adminEmail: typeof email === 'string' ? email.trim() : null,
    businessName: typeof value.business_name === 'string' ? value.business_name.trim().slice(0, 120) : '',
    businessPhone: typeof value.business_phone === 'string' ? value.business_phone.trim().slice(0, 60) : '',
  };
}
