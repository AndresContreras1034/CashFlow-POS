/** Progreso de la capacitación. Se guarda en este equipo (localStorage). */
const PROGRESS_KEY = 'cashflow_training_progress_v1';
const WELCOME_KEY = 'cashflow_training_welcome_v1';

export interface ModuleProgress {
  /** Ids de lecciones leídas (índices como texto). */
  lessons: number[];
  /** Mejor puntaje de la evaluación, de 0 a 100. null si no la ha hecho. */
  score: number | null;
  completedAt: string | null;
}

export type TrainingProgress = Record<string, ModuleProgress>;

/** Cuánto hay que sacar en la evaluación para dar el módulo por aprobado. */
export const PASS_SCORE = 60;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    /* Sin almacenamiento no se guarda el avance, pero la capacitación sigue funcionando. */
  }
}

export function loadProgress(): TrainingProgress {
  return readJson<TrainingProgress>(PROGRESS_KEY, {});
}

const emptyProgress = (): ModuleProgress => ({ lessons: [], score: null, completedAt: null });

export function markLessonRead(
  progress: TrainingProgress,
  moduleId: string,
  lessonIndex: number,
): TrainingProgress {
  const current = progress[moduleId] ?? emptyProgress();
  if (current.lessons.includes(lessonIndex)) return progress;
  return { ...progress, [moduleId]: { ...current, lessons: [...current.lessons, lessonIndex].sort((a, b) => a - b) } };
}

export function scorePercent(correct: number, total: number): number {
  return total <= 0 ? 0 : Math.round((correct / total) * 100);
}

/** Guarda el mejor puntaje; el módulo se completa al aprobar y leer todas las lecciones. */
export function recordQuiz(
  progress: TrainingProgress,
  moduleId: string,
  lessonCount: number,
  score: number,
  now: Date = new Date(),
): TrainingProgress {
  const current = progress[moduleId] ?? emptyProgress();
  const best = Math.max(score, current.score ?? 0);
  const readAll = current.lessons.length >= lessonCount;
  const completedAt = current.completedAt ?? (best >= PASS_SCORE && readAll ? now.toISOString() : null);
  return { ...progress, [moduleId]: { ...current, score: best, completedAt } };
}

export function saveProgress(progress: TrainingProgress): void {
  writeJson(PROGRESS_KEY, progress);
}

export function resetProgress(): void {
  try {
    globalThis.localStorage?.removeItem(PROGRESS_KEY);
  } catch {
    /* noop */
  }
}

export function isModuleDone(progress: TrainingProgress, moduleId: string): boolean {
  return Boolean(progress[moduleId]?.completedAt);
}

export function completedCount(progress: TrainingProgress, moduleIds: string[]): number {
  return moduleIds.filter(id => isModuleDone(progress, id)).length;
}

/** Porcentaje de un módulo: lecciones leídas (hasta 70 %) + evaluación aprobada (30 %). */
export function modulePercent(progress: TrainingProgress, moduleId: string, lessonCount: number): number {
  const item = progress[moduleId];
  if (!item) return 0;
  const reading = Math.min(item.lessons.length, lessonCount) / Math.max(lessonCount, 1) * 70;
  const quiz = (item.score ?? 0) >= PASS_SCORE ? 30 : 0;
  return Math.round(reading + quiz);
}

/* ---------------------------------------------------------------- Bienvenida */

export type WelcomeChoice = 'started' | 'later';

/** La bienvenida sale una sola vez: la primera que se abre la app. Después se llega desde Ajustes o Inicio. */
export function shouldShowWelcome(): boolean {
  return readJson<{ choice: WelcomeChoice } | null>(WELCOME_KEY, null) === null;
}

export function recordWelcomeChoice(choice: WelcomeChoice): void {
  writeJson(WELCOME_KEY, { choice, at: new Date().toISOString() });
}

export function resetWelcome(): void {
  try {
    globalThis.localStorage?.removeItem(WELCOME_KEY);
  } catch {
    /* noop */
  }
}
