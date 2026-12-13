// Quién opera la caja. Antes se escribía a mano y se guardaba en este equipo;
// ahora es el usuario con sesión abierta (lo fija AuthProvider). El backend
// ignora lo que mande el frontend y usa su propia sesión: esto solo sirve
// para mostrar el nombre y para no cambiar la forma de los DTO existentes.

let sessionActor: string | null = null;

export function setSessionActor(name: string | null): void {
  sessionActor = name?.trim() || null;
}

export function getOperator(): string {
  return sessionActor ?? 'system';
}

/** Usuario con sesión, o null si no hay. Nunca lanza. */
export function getOperatorOrNull(): string | null {
  return sessionActor;
}

/** Fragmento opcional para dto o argumentos de invoke. */
export function actorField<K extends string>(key: K): { [P in K]?: string } {
  const actor = getOperatorOrNull();
  return actor ? ({ [key]: actor } as { [P in K]?: string }) : {};
}
