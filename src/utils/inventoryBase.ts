/**
 * Identidad de la base del PC (`base_id`) y orden de los inventarios. Contrato aditivo: un PC anterior no envía
 * `base_id` y entonces nada cambia.
 */

/** `base_id` del inventario; null si no lo trae (PC anterior) o no sirve. */
export const snapshotBaseOf = (raw: unknown): string | null => {
  const value = (raw as { base_id?: unknown } | null)?.base_id;
  return typeof value === 'string' && value.trim() !== '' && value.length <= 100 ? value.trim() : null;
};

/** El inventario es más viejo que el ya aplicado: no se aplica. Quien baja solo lo da por «sin cambios». */
export class OlderInventoryError extends Error {
  constructor() {
    super('Este inventario es más viejo que el que ya tiene el celular; no se aplicó.');
    this.name = 'OlderInventoryError';
  }
}

export const isOlderInventory = (cause: unknown): boolean =>
  cause instanceof Error && cause.name === 'OlderInventoryError';
