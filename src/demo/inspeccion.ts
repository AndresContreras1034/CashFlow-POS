/**
 * Revisión local de un archivo firmado, antes de llevarlo al PC. Hace lo que
 * se puede comprobar sin base de datos: la firma cubre el texto exacto, la
 * jornada pasa el validador de la app y la clave tiene 32 bytes. Lo que decide
 * `inspect_workday_file` del PC (celular vinculado o no, política «exigir
 * firma») depende de su base de datos y no se simula aquí.
 */
import type { SignedWorkdayFile } from '../utils/signedWorkday';
import { validateWorkday } from '../utils/workday';
import { verifySignedFile } from './firmaDemo';

export interface LocalInspection {
  ok: boolean;
  errors: string[];
  deviceId: string | null;
}

export function inspectLocal(file: SignedWorkdayFile): LocalInspection {
  const errors: string[] = [];
  if (file.format !== 'cashflow-signed-workday' || file.format_version !== 1 || file.algorithm !== 'ed25519') {
    errors.push('Formato de envoltorio desconocido');
  }
  if (!/^[0-9a-f]{64}$/.test(file.public_key)) errors.push('La clave pública no tiene 32 bytes en hex minúsculas');
  if (!/^[0-9a-f]{128}$/.test(file.signature)) errors.push('La firma no tiene 64 bytes en hex');
  if (errors.length === 0 && !verifySignedFile(file)) errors.push('La firma no coincide con el contenido');
  let deviceId: string | null = null;
  try {
    const validation = validateWorkday(JSON.parse(file.payload));
    errors.push(...validation.errors);
    deviceId = validation.workday?.source.device_id ?? null;
  } catch {
    errors.push('El contenido no es JSON');
  }
  return { ok: errors.length === 0, errors, deviceId };
}
