import { confirm } from '@tauri-apps/plugin-dialog';

/**
 * Pregunta y espera la respuesta. No usar `window.confirm`: en la app de
 * escritorio devuelve una promesa, así que la acción seguiría sin esperar.
 */
export const askConfirm = (message: string): Promise<boolean> =>
  confirm(message, { title: 'Confirmar', kind: 'warning' });

/** Ejecuta `action` solo si la persona acepta. */
export async function runIfConfirmed(message: string, action: () => unknown): Promise<void> {
  if (await askConfirm(message)) await action();
}
