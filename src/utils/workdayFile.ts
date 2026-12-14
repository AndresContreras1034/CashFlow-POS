import { invoke } from '@tauri-apps/api/core';
import type { WorkdayExport } from '../types/workforce';
import { exportName, unusedName } from './exportName';
import { readStored, writeStored } from './mobileStorage';
import { saveJsonFile } from './saveFile';
import { signWorkdays } from './signedWorkday';

const ADMIN_EMAIL_KEY = 'cashflow.mobile.adminEmail';

/** Correo al que se dirige la jornada al compartirla. Es solo un ajuste: la app no envía correos. */
export const getAdminEmail = (): string => readStored<string>(ADMIN_EMAIL_KEY) ?? '';
export const saveAdminEmail = (email: string): boolean => writeStored(ADMIN_EMAIL_KEY, email.trim());
export const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

/** La fecha es la de la jornada; la hora, la de guardado. */
export function workdayFileName(workdays: WorkdayExport[], now = new Date()): string {
  const last = workdays[workdays.length - 1];
  return exportName('Jornada', last.shift.opened_at.slice(0, 10), now, last.worker.name, 'json');
}

/** Guarda las jornadas firmadas. Devuelve el nombre, o null si la persona canceló. */
export async function saveWorkdays(workdays: WorkdayExport[]): Promise<string | null> {
  const fileName = unusedName(workdayFileName(workdays));
  return (await saveJsonFile(fileName, await signWorkdays(workdays))) ? fileName : null;
}

/** Abre el menú «Compartir» de Android con las jornadas firmadas adjuntas. */
export async function shareWorkdays(workdays: WorkdayExport[], email = getAdminEmail()): Promise<void> {
  const last = workdays[workdays.length - 1];
  const fileName = workdayFileName(workdays);
  await invoke('share_file', {
    fileName,
    content: JSON.stringify(await signWorkdays(workdays), null, 2),
    subject: `Jornada de ${last.worker.name} - ${last.shift.opened_at.slice(0, 10)}`,
    email: isEmail(email) ? email.trim() : null,
  });
}
