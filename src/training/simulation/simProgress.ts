
/** Modo del recorrido: «Ver el recorrido» o «Practicar». */
export type SimMode = 'watch' | 'try';

const KEY = 'cashflow_training_sims_v1';

/** Qué recorridos ya se vieron (modo Mírame) o se practicaron (modo Hazlo tú). */
export type SimProgress = Record<string, { watched?: boolean; practiced?: boolean }>;

export function loadSimProgress(): SimProgress {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as SimProgress) : {};
  } catch {
    return {};
  }
}

export function markSimulation(progress: SimProgress, id: string, mode: SimMode): SimProgress {
  const next = { ...progress, [id]: { ...progress[id], [mode === 'watch' ? 'watched' : 'practiced']: true } };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    /* Sin almacenamiento no se guarda, pero la práctica sigue funcionando. */
  }
  return next;
}
