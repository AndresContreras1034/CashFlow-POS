/** Almacenamiento del celular en modo mock. Sin localStorage (pruebas) no hace nada. */
export function readStored<T>(key: string): T | null {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** Devuelve false si el navegador no pudo guardar (sin espacio o modo privado). */
export function writeStored(key: string, value: unknown): boolean {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function removeStored(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // Sin almacenamiento no hay nada que borrar.
  }
}
