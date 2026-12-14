import { invoke } from '@tauri-apps/api/core';
import type { WorkdayExport } from '../types/workforce';
import { readStored, writeStored } from './mobileStorage';
import { saveJsonFile } from './saveFile';
import { signWorkdays } from './signedWorkday';

const ADMIN_EMAIL_KEY = 'cashflow.mobile.adminEmail';

/** Correo al que se dirige la jornada al compartirla. Es solo un ajuste: la app no envía correos. */
export const getAdminEmail = (): string => readStored<string>(ADMIN_EMAIL_KEY) ?? '';
export const saveAdminEmail = (email: string): boolean => writeStored(ADMIN_EMAIL_KEY, email.trim());
export const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/**
 * Lleva la hora: si el nombre se repite, Android guarda «….json (1)», sin
 * extensión, y el PC puede no ofrecer ese archivo al importar.
 */
export function workdayFileName(workdays: WorkdayExport[], now = new Date()): string {
  const last = workdays[workdays.length - 1];
  const time = now.toLocaleTimeString('en-GB').replace(/:/g, '');
  return `jornada-${last.worker.id}-${last.shift.opened_at.slice(0, 10)}-${time}.json`;
}

/** Guarda las jornadas firmadas. Devuelve el nombre, o null si la persona canceló. */
export async function saveWorkdays(workdays: WorkdayExport[]): Promise<string | null> {
  const fileName = workdayFileName(workdays);
  return (await saveJsonFile(fileName, await signWorkdays(workdays))) ? fileName : null;
}

/** Abre el menú «Compartir» de Android con las jornadas firmadas adjuntas. */
export async function shareWorkdays(workdays: WorkdayExport[], email = getAdminEmail()): Promise<void> {
  const last = workdays[workdays.length - 1];
  // El ID puede traer espacios o tildes, que no valen en el nombre del adjunto.
  const fileName = workdayFileName(workdays).replace(/[^A-Za-z0-9._-]/g, '-');
  await invoke('share_file', {
    fileName,
    content: JSON.stringify(await signWorkdays(workdays), null, 2),
    subject: `Jornada de ${last.worker.name} - ${last.shift.opened_at.slice(0, 10)}`,
    email: isEmail(email) ? email.trim() : null,
  });
}
