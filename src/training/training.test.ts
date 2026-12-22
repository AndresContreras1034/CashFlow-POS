import { describe, expect, it } from 'vitest';
import { TOURS } from '../tour/tours';
import { TRAINING_MODULES, modulesFor } from './content';
import { GLOSSARY, glossaryById, searchGlossary } from './glossary';
import { SCENARIOS } from './scenarios';
import { lessonScript, pickSpanishVoice } from './narration';
import {
  PASS_SCORE, completedCount, markLessonRead, modulePercent, recordQuiz, scorePercent,
} from './progress';

describe('contenido de la capacitación', () => {
  it('cubre el computador y no contiene nada del celular', () => {
    expect(modulesFor('pc').length).toBeGreaterThanOrEqual(8);
    expect(TRAINING_MODULES.every(module => module.audience === 'pc')).toBe(true);
    expect(TRAINING_MODULES.some(module => module.id.startsWith('movil'))).toBe(false);
    expect(TRAINING_MODULES.map(module => module.id)).toEqual(expect.arrayContaining(['pc-trabajadores', 'pc-drive', 'pc-respaldos']));
  });

  it('no enseña lo que el PC ya no hace (caja, turnos, arqueo, toma de inventario)', () => {
    const text = JSON.stringify([TRAINING_MODULES, GLOSSARY, SCENARIOS]).toLowerCase();
    for (const word of ['arqueo', 'informe z', 'toma de inventario', 'turno de caja', 'pc-caja', 'pc-ventas']) {
      expect(text.includes(word), word).toBe(false);
    }
    expect(glossaryById('toma-inventario')).toBeUndefined();
    expect(SCENARIOS.every(item => TRAINING_MODULES.some(module => module.id === item.moduleId))).toBe(true);
  });

  it('tiene ids únicos y cada módulo con lecciones y evaluación', () => {
    const ids = TRAINING_MODULES.map(module => module.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const module of TRAINING_MODULES) {
      expect(module.lessons.length, module.id).toBeGreaterThan(0);
      expect(module.quiz.length, module.id).toBeGreaterThan(0);
    }
  });

  it('las respuestas correctas apuntan a una opción real', () => {
    for (const module of TRAINING_MODULES) {
      for (const question of module.quiz) {
        expect(question.options.length, module.id).toBeGreaterThanOrEqual(2);
        expect(question.answer, `${module.id}: ${question.question}`).toBeLessThan(question.options.length);
        expect(question.why.length).toBeGreaterThan(0);
      }
    }
  });

  it('solo enlaza términos del glosario y tutoriales que existen', () => {
    const tourIds = new Set(TOURS.map(tour => tour.id));
    for (const module of TRAINING_MODULES) {
      for (const term of module.terms) expect(glossaryById(term), `${module.id} → ${term}`).toBeDefined();
      if (module.tourId) expect(tourIds.has(module.tourId), `${module.id} → ${module.tourId}`).toBe(true);
    }
  });

  it('el glosario no repite ids ni deja definiciones vacías', () => {
    expect(new Set(GLOSSARY.map(term => term.id)).size).toBe(GLOSSARY.length);
    for (const term of GLOSSARY) expect(term.definition.length, term.id).toBeGreaterThan(20);
  });
});

describe('glosario', () => {
  it('busca sin importar tildes ni mayúsculas y ordena alfabéticamente', () => {
    expect(searchGlossary('ANULACION').map(term => term.id)).toContain('anulacion');
    const names = searchGlossary('').map(term => term.term);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'es')));
  });
});

describe('voz', () => {
  it('arma el guion con pasos numerados y consejo', () => {
    const script = lessonScript({ title: 'Vender', body: 'Explicación.', steps: ['Uno', 'Dos'], tip: 'Cuidado' });
    expect(script).toBe('Vender. Explicación. Pasos. 1. Uno 2. Dos Consejo. Cuidado');
  });

  it('prefiere la voz colombiana y cae a cualquier español', () => {
    const voices = [
      { lang: 'en-US', name: 'English' },
      { lang: 'es-ES', name: 'España' },
      { lang: 'es-CO', name: 'Colombia' },
    ];
    expect(pickSpanishVoice(voices)?.name).toBe('Colombia');
    expect(pickSpanishVoice(voices.slice(0, 2))?.name).toBe('España');
    expect(pickSpanishVoice([{ lang: 'en-US', name: 'English' }])).toBeNull();
  });
});

describe('progreso', () => {
  it('completa un módulo solo al leer todo y aprobar la evaluación', () => {
    let progress = markLessonRead({}, 'm', 0);
    progress = recordQuiz(progress, 'm', 2, 100);
    expect(completedCount(progress, ['m'])).toBe(0);
    progress = markLessonRead(progress, 'm', 1);
    progress = recordQuiz(progress, 'm', 2, 100, new Date('2026-12-12T12:00:00Z'));
    expect(completedCount(progress, ['m'])).toBe(1);
    expect(progress.m.completedAt).toBe('2026-12-12T12:00:00.000Z');
  });

  it('conserva el mejor puntaje y no repite lecciones', () => {
    let progress = recordQuiz({}, 'm', 1, 80);
    progress = recordQuiz(progress, 'm', 1, 20);
    expect(progress.m.score).toBe(80);
    const once = markLessonRead({}, 'm', 3);
    expect(markLessonRead(once, 'm', 3)).toBe(once);
  });

  it('calcula porcentajes', () => {
    expect(scorePercent(2, 3)).toBe(67);
    expect(scorePercent(0, 0)).toBe(0);
    let progress = markLessonRead({}, 'm', 0);
    expect(modulePercent(progress, 'm', 2)).toBe(35);
    progress = recordQuiz(markLessonRead(progress, 'm', 1), 'm', 2, PASS_SCORE);
    expect(modulePercent(progress, 'm', 2)).toBe(100);
  });
});
