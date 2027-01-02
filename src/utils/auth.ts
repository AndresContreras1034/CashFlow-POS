/** Reglas de contraseña: las mismas que valida el backend. */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export function passwordProblem(password: string, confirmation?: string): string | null {
  const length = [...password].length;
  if (length < MIN_PASSWORD_LENGTH) {
    return `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`;
  }
  if (length > MAX_PASSWORD_LENGTH) {
    return `La contraseña no puede superar ${MAX_PASSWORD_LENGTH} caracteres.`;
  }
  if (!password.trim()) return 'La contraseña no puede ser solo espacios.';
  if (confirmation !== undefined && password !== confirmation) {
    return 'Las contraseñas no coinciden.';
  }
  return null;
}

/** Minúsculas, 3–50 caracteres: letras sin tilde, números, punto, guion o guion bajo. */
export function usernameProblem(raw: string): string | null {
  const username = raw.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,50}$/.test(username)) {
    return 'El usuario debe tener entre 3 y 50 caracteres: letras sin tilde, números, punto, guion o guion bajo.';
  }
  return null;
}

export function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'Ocurrió un error inesperado.';
}

/** Sin teclado ni ratón durante este tiempo, la sesión se cierra sola. */
export const IDLE_LOGOUT_MS = 120 * 60_000;

export function idleExpired(lastActivity: number, now: number, limit = IDLE_LOGOUT_MS): boolean {
  return now - lastActivity >= limit;
}
