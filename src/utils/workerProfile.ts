import type { WorkerProfile } from '../types/workforce';
import { readStored, writeStored } from './mobileStorage';
import { getMobileWorkerProfile } from './mockWorkforce';

const KEY = 'cashflow-worker:v1';

export const hasWorkerProfile = (): boolean => readStored<WorkerProfile>(KEY) !== null;

/** El vendedor dueño del celular. Sin configurar (vista angosta de escritorio) usa el de ejemplo. */
export const getWorkerProfile = (): WorkerProfile =>
  readStored<WorkerProfile>(KEY) ?? getMobileWorkerProfile();

export function saveWorkerProfile(id: string, name: string): void {
  const profile: WorkerProfile = { id: id.trim(), name: name.trim(), role: 'Vendedor de ruta' };
  if (!profile.id || !profile.name) throw new Error('Escribe tu ID y tu nombre.');
  if (!writeStored(KEY, profile)) throw new Error('El celular no pudo guardar tus datos.');
}
