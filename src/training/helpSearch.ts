import { TRAINING_MODULES, type Audience } from './content';
import { GLOSSARY } from './glossary';
import { SCENARIOS } from './scenarios';

/** Buscador de ayuda: encuentra la lección, el término o el reto que responde a «¿cómo hago…?». */
export type HelpKind = 'lesson' | 'term' | 'challenge';

export interface HelpResult {
  kind: HelpKind;
  /** Título que se muestra. */
  title: string;
  /** Un trozo del texto donde apareció la búsqueda. */
  snippet: string;
  /** Módulo al que lleva; los términos del glosario no tienen. */
  moduleId?: string;
  moduleTitle?: string;
  /** Índice de la lección dentro del módulo. */
  lesson?: number;
  termId?: string;
  score: number;
}

export const normalize = (text: string): string =>
  text.toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Palabras sin valor para buscar. */
const STOP = new Set(['como', 'hago', 'hacer', 'para', 'que', 'una', 'uno', 'los', 'las', 'del', 'con', 'por', 'mi', 'mis', 'el', 'la', 'un', 'de', 'en', 'y', 'o', 'es', 'se', 'puedo', 'quiero']);

/** Raíz de la palabra, para que «anulo» encuentre «anular» y «ventas» encuentre «venta». */
const stem = (word: string): string => (word.length <= 4 ? word : word.slice(0, Math.max(4, word.length - 2)));

export function tokens(query: string): string[] {
  return normalize(query)
    .split(/[^a-z0-9ñ$]+/)
    .filter(word => word.length > 1 && !STOP.has(word))
    .map(stem);
}

function snippetOf(text: string, words: string[]): string {
  const flat = text.replace(/\s+/g, ' ');
  const lower = normalize(flat);
  const at = words.map(word => lower.indexOf(word)).filter(index => index >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 30);
  const piece = flat.slice(start, start + 140).trim();
  return `${start > 0 ? '…' : ''}${piece}${start + 140 < flat.length ? '…' : ''}`;
}

/** Cuántas palabras de la búsqueda aparecen en el texto; las del título valen más. Basta con la mitad. */
function scoreOf(words: string[], title: string, body: string): number {
  const head = normalize(title);
  const rest = normalize(body);
  let score = 0;
  let found = 0;
  for (const word of words) {
    if (head.includes(word)) { score += 3; found += 1; }
    else if (rest.includes(word)) { score += 1; found += 1; }
  }
  return found >= Math.ceil(words.length / 2) ? score : 0;
}

export function searchHelp(query: string, audience: Audience, limit = 8): HelpResult[] {
  const words = tokens(query);
  if (words.length === 0) return [];
  const results: HelpResult[] = [];

  for (const module of TRAINING_MODULES) {
    if (module.audience !== audience) continue;
    module.lessons.forEach((lesson, index) => {
      const body = [lesson.body, ...(lesson.steps ?? []), lesson.tip ?? '', module.title].join(' ');
      const score = scoreOf(words, lesson.title, body);
      if (score > 0) {
        results.push({
          kind: 'lesson', title: lesson.title, snippet: snippetOf(lesson.body, words),
          moduleId: module.id, moduleTitle: module.title, lesson: index, score: score + 1,
        });
      }
    });
  }

  for (const scenario of SCENARIOS) {
    const module = TRAINING_MODULES.find(item => item.id === scenario.moduleId);
    if (!module || module.audience !== audience) continue;
    const score = scoreOf(words, scenario.title, scenario.situation);
    if (score > 0) {
      results.push({
        kind: 'challenge', title: scenario.title, snippet: snippetOf(scenario.situation, words),
        moduleId: module.id, moduleTitle: module.title, score: score - 2,
      });
    }
  }

  for (const term of GLOSSARY) {
    const score = scoreOf(words, term.term, term.definition);
    if (score > 0) {
      results.push({ kind: 'term', title: term.term, snippet: snippetOf(term.definition, words), termId: term.id, score });
    }
  }

  /* A igualdad de puntos, primero la lección (la respuesta), luego el término y al final el reto. */
  const order: Record<HelpKind, number> = { lesson: 0, term: 1, challenge: 2 };
  return results
    .sort((a, b) => b.score - a.score || order[a.kind] - order[b.kind] || a.title.localeCompare(b.title, 'es'))
    .slice(0, limit);
}
