import type { WorkerProfile } from '../types/workforce';
import { readStored, writeStored } from './mobileStorage';

const KEY = 'cashflow-worker:v1';

export const hasWorkerProfile = (): boolean => readStored<WorkerProfile>(KEY) !== null;

/** El vendedor dueño del celular. Sin configurar devuelve un perfil vacío (la pantalla de registro lo pide primero). */
export const getWorkerProfile = (): WorkerProfile =>
  readStored<WorkerProfile>(KEY) ?? { id: '', name: '', role: 'Vendedor de ruta' };

export function saveWorkerProfile(id: string, name: string): void {
  const profile: WorkerProfile = { id: id.trim(), name: name.trim(), role: 'Vendedor de ruta' };
  if (!profile.id || !profile.name) throw new Error('Escribe tu ID y tu nombre.');
  if (!writeStored(KEY, profile)) throw new Error('El celular no pudo guardar tus datos.');
}

const BUSINESS_KEY = 'cashflow.mobile.business';

export interface MobileBusiness {
  name: string;
  phone: string;
}

/** Datos del negocio que llegan en el archivo de configuración. */
export const getMobileBusiness = (): MobileBusiness =>
  readStored<MobileBusiness>(BUSINESS_KEY) ?? { name: '', phone: '' };

export const saveMobileBusiness = (business: MobileBusiness): boolean => writeStored(BUSINESS_KEY, business);
