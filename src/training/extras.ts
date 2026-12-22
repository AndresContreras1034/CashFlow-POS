import { modulesFor, type Audience } from './content';
import { PASS_SCORE, isModuleDone, type TrainingProgress } from './progress';
import type { Verdict } from './scenarios';
import type { SimProgress } from './simulation/simProgress';

/**
 * Lo que motiva a seguir practicando: puntos, nivel, racha de días, insignias y repaso de errores.
 * Casi todo se calcula a partir del avance que ya existe; aquí solo se guarda lo nuevo.
 */
const KEY = 'cashflow_training_extras_v1';

export interface Extras {
  /** Días con actividad, en hora local: «2026-12-21». */
  days: string[];
  /** El mejor resultado de cada reto. */
  challenges: Record<string, Verdict>;
  /** Preguntas de evaluación falladas que faltan por repasar: «moduleId#índice». */
  missed: string[];
  /** Nombre que sale en el certificado. */
  name: string;
}

export const emptyExtras = (): Extras => ({ days: [], challenges: {}, missed: [], name: '' });

const RANK: Record<Verdict, number> = { bad: 0, ok: 1, best: 2 };

export function loadExtras(): Extras {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null');
    if (!parsed || typeof parsed !== 'object') return emptyExtras();
    const value = parsed as Partial<Extras>;
    return {
      days: Array.isArray(value.days) ? value.days.filter(day => typeof day === 'string').slice(-400) : [],
      challenges: value.challenges && typeof value.challenges === 'object' && !Array.isArray(value.challenges) ? value.challenges : {},
      missed: Array.isArray(value.missed) ? value.missed.filter(id => typeof id === 'string') : [],
      name: typeof value.name === 'string' ? value.name : '',
    };
  } catch {
    return emptyExtras();
  }
}

export function saveExtras(extras: Extras): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(extras));
  } catch {
    /* Sin almacenamiento no se guardan los puntos, pero la capacitación sigue funcionando. */
  }
}

export function resetExtras(): void {
  try {
    globalThis.localStorage?.removeItem(KEY);
  } catch {
    /* noop */
  }
}

/* ------------------------------------------------------------------- Racha */

export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Anota que hoy se practicó algo. */
export function recordActivity(extras: Extras, now: Date = new Date()): Extras {
  const today = dayKey(now);
  if (extras.days.includes(today)) return extras;
  return { ...extras, days: [...extras.days, today].slice(-400) };
}

/** Días seguidos practicando. Si hoy todavía no practicaste pero ayer sí, la racha sigue viva. */
export function currentStreak(days: string[], now: Date = new Date()): number {
  const set = new Set(days);
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!set.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let count = 0;
  while (set.has(dayKey(cursor))) {
    count += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return count;
}

/* ------------------------------------------------------------------ Retos */

export function recordChallenge(extras: Extras, id: string, verdict: Verdict, now: Date = new Date()): Extras {
  const previous = extras.challenges[id];
  const challenges = previous !== undefined && RANK[previous] >= RANK[verdict] ? extras.challenges : { ...extras.challenges, [id]: verdict };
  return recordActivity({ ...extras, challenges }, now);
}

/** Una pregunta fallada se repasa hasta acertarla. */
export function recordQuizResult(
  extras: Extras,
  moduleId: string,
  wrong: number[],
  right: number[],
  now: Date = new Date(),
): Extras {
  const wrongIds = wrong.map(index => `${moduleId}#${index}`);
  const rightIds = new Set(right.map(index => `${moduleId}#${index}`));
  const missed = [...new Set([...extras.missed.filter(id => !rightIds.has(id)), ...wrongIds])];
  return recordActivity({ ...extras, missed }, now);
}

/** Aplica la respuesta a un reto de situación o a una pregunta repasada («q:módulo#n»). */
export function applyAnswer(extras: Extras, id: string, verdict: Verdict, now: Date = new Date()): Extras {
  if (id.startsWith('q:')) return recordActivity(verdict === 'best' ? resolveMissed(extras, id.slice(2)) : extras, now);
  return recordChallenge(extras, id, verdict, now);
}

export function resolveMissed(extras: Extras, id: string): Extras {
  return extras.missed.includes(id) ? { ...extras, missed: extras.missed.filter(item => item !== id) } : extras;
}

/* ------------------------------------------------------------------ Puntos */

export const POINTS = { lesson: 10, quizPassed: 40, quizPerfect: 20, moduleDone: 30, watched: 15, practiced: 30, best: 25, ok: 10 } as const;

export function computeXp(progress: TrainingProgress, sims: SimProgress, extras: Extras): number {
  let total = 0;
  for (const item of Object.values(progress)) {
    total += item.lessons.length * POINTS.lesson;
    if ((item.score ?? 0) >= PASS_SCORE) total += POINTS.quizPassed;
    if (item.score === 100) total += POINTS.quizPerfect;
    if (item.completedAt) total += POINTS.moduleDone;
  }
  for (const mark of Object.values(sims)) {
    if (mark.watched) total += POINTS.watched;
    if (mark.practiced) total += POINTS.practiced;
  }
  for (const verdict of Object.values(extras.challenges)) {
    if (verdict === 'best') total += POINTS.best;
    else if (verdict === 'ok') total += POINTS.ok;
  }
  return total;
}

export const LEVELS = [
  { from: 0, name: 'Aprendiz' },
  { from: 120, name: 'Practicante' },
  { from: 350, name: 'Competente' },
  { from: 700, name: 'Experto' },
  { from: 1100, name: 'Maestro' },
] as const;

export interface LevelInfo {
  index: number;
  name: string;
  /** Puntos que faltan para el siguiente nivel; null si ya es el último. */
  toNext: number | null;
  /** Avance dentro del nivel actual, 0 a 100. */
  percent: number;
  next: string | null;
}

export function levelFor(xp: number): LevelInfo {
  let index = 0;
  LEVELS.forEach((level, position) => {
    if (xp >= level.from) index = position;
  });
  const current = LEVELS[index];
  const next = LEVELS[index + 1];
  if (!next) return { index, name: current.name, toNext: null, percent: 100, next: null };
  return {
    index,
    name: current.name,
    toNext: next.from - xp,
    percent: Math.round(((xp - current.from) / (next.from - current.from)) * 100),
    next: next.name,
  };
}

/* ---------------------------------------------------------------- Insignias */

export interface Badge {
  id: string;
  title: string;
  detail: string;
  earned: boolean;
}

export interface BadgeContext {
  audience: Audience;
  progress: TrainingProgress;
  sims: SimProgress;
  extras: Extras;
  now?: Date;
}

export function computeBadges({ audience, progress, sims, extras, now }: BadgeContext): Badge[] {
  const ids = modulesFor(audience).map(module => module.id);
  const mine = Object.entries(progress).filter(([id]) => ids.includes(id)).map(([, item]) => item);
  const verdicts = Object.entries(extras.challenges).filter(([id]) => !id.startsWith('q:'));
  const bests = verdicts.filter(([, verdict]) => verdict === 'best').length;
  const everything = ids.length > 0 && ids.every(id => isModuleDone(progress, id));
  const streak = Math.max(currentStreak(extras.days, now), longestStreak(extras.days));
  return [
    { id: 'primer-paso', title: 'Primer paso', detail: 'Marca tu primera lección como entendida.', earned: mine.some(item => item.lessons.length > 0) },
    { id: 'aprobado', title: 'Módulo aprobado', detail: 'Completa tu primer módulo.', earned: mine.some(item => item.completedAt) },
    { id: 'sin-errores', title: 'Sin errores', detail: 'Saca 100 % en una evaluación.', earned: mine.some(item => item.score === 100) },
    { id: 'manos-a-la-obra', title: 'Manos a la obra', detail: 'Termina una práctica en la pantalla simulada.', earned: Object.values(sims).some(mark => mark.practiced) },
    { id: 'buen-criterio', title: 'Buen criterio', detail: 'Acierta 5 retos de situaciones reales.', earned: bests >= 5 },
    { id: 'constante', title: 'Constante', detail: 'Practica 3 días seguidos.', earned: streak >= 3 },
    { id: 'repaso', title: 'De los errores se aprende', detail: 'Repasa y acierta todas tus preguntas falladas.', earned: everything && extras.missed.length === 0 },
    { id: 'graduado', title: 'Graduado', detail: 'Completa todos los módulos y recibe tu certificado.', earned: everything },
  ];
}

export function longestStreak(days: string[]): number {
  const sorted = [...new Set(days)].sort();
  let best = 0;
  let run = 0;
  let previous: Date | null = null;
  for (const day of sorted) {
    const [year, month, date] = day.split('-').map(Number);
    const value = new Date(year, month - 1, date);
    const gap = previous ? Math.round((value.getTime() - previous.getTime()) / 86_400_000) : 0;
    run = previous && gap === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    previous = value;
  }
  return best;
}

/** ¿Puede recibir el certificado de este recorrido? */
export function canCertify(audience: Audience, progress: TrainingProgress): boolean {
  const ids = modulesFor(audience).map(module => module.id);
  return ids.length > 0 && ids.every(id => isModuleDone(progress, id));
}
