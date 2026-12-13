/**
 * `invoke` de la app. Todos los servicios lo usan en lugar del de Tauri.
 *
 * El backend comprueba sesión y permisos antes de ejecutar cada comando
 * (src-tauri/src/modules/auth/permissions.rs). Cuando falta un permiso
 * responde `PERMISO_REQUERIDO:<rol>: mensaje`; aquí se pide la autorización
 * de un supervisor y, si la da, se repite el comando una vez.
 */
import { invoke as tauriInvoke, type InvokeArgs } from '@tauri-apps/api/core';
import type { Role } from '../types/auth';

export const SESSION_REQUIRED_PREFIX = 'SESION_REQUERIDA:';
export const PERMISSION_REQUIRED_PREFIX = 'PERMISO_REQUERIDO:';

export interface AuthorizationRequest {
  command: string;
  role: Role;
  message: string;
}

type Authorizer = (request: AuthorizationRequest) => Promise<boolean>;
type SessionLostHandler = () => void;

let authorizer: Authorizer | null = null;
let onSessionLost: SessionLostHandler | null = null;

/** Lo registra AuthProvider: abre el cuadro de PIN del supervisor. */
export function setAuthorizer(handler: Authorizer | null): void {
  authorizer = handler;
}

/** Lo registra AuthProvider: vuelve a la pantalla de entrada. */
export function setSessionLostHandler(handler: SessionLostHandler | null): void {
  onSessionLost = handler;
}

const ROLES: readonly Role[] = ['cashier', 'supervisor', 'admin'];

export function parsePermissionError(error: unknown): { role: Role; message: string } | null {
  if (typeof error !== 'string' || !error.startsWith(PERMISSION_REQUIRED_PREFIX)) return null;
  const rest = error.slice(PERMISSION_REQUIRED_PREFIX.length);
  const separator = rest.indexOf(':');
  const role = rest.slice(0, separator) as Role;
  if (separator < 0 || !ROLES.includes(role)) return null;
  return { role, message: rest.slice(separator + 1).trim() };
}

/**
 * Las consultas no piden autorización: un cuadro de PIN al abrir una
 * pantalla sería un estorbo. Solo las acciones lo piden.
 */
export function isReadOnlyCommand(command: string): boolean {
  return /^(get|list|search|find|is|check|inspect)_/.test(command);
}

export async function invoke<T>(command: string, args?: InvokeArgs): Promise<T> {
  // Misma llamada que haría el servicio sin este envoltorio.
  const call = () => (args === undefined ? tauriInvoke<T>(command) : tauriInvoke<T>(command, args));
  try {
    return await call();
  } catch (error) {
    const permission = parsePermissionError(error);
    if (permission) {
      if (!isReadOnlyCommand(command) && authorizer) {
        const granted = await authorizer({ command, ...permission });
        if (granted) return call();
        throw 'Acción cancelada: no se autorizó.';
      }
      throw permission.message;
    }
    if (typeof error === 'string' && error.startsWith(SESSION_REQUIRED_PREFIX)) {
      onSessionLost?.();
      throw error.slice(SESSION_REQUIRED_PREFIX.length).trim();
    }
    throw error;
  }
}
