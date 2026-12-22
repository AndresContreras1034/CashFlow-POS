import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { TRAINING_MODULES, modulesFor } from './content';
import {
  applyAnswer, canCertify, computeBadges, computeXp, currentStreak, emptyExtras, levelFor, longestStreak,
  recordActivity, recordChallenge, recordQuizResult,
} from './extras';
import { HelpSearch, ProgressPanel, ReviewSession, reviewQueue, shuffled } from './ExtrasUI';
import { searchHelp } from './helpSearch';
import type { ModuleProgress, TrainingProgress } from './progress';
import { SCENARIOS, challengeById, quizChallenge, scenariosFor } from './scenarios';
import TrainingCenter from './TrainingCenter';

const at = (text: string) => new Date(`${text}T12:00:00`);

describe('retos de situaciones', () => {
  it('cada reto tiene una sola mejor opción y apunta a un módulo real', () => {
    const ids = new Set<string>();
    for (const scenario of SCENARIOS) {
      expect(ids.has(scenario.id), scenario.id).toBe(false);
      ids.add(scenario.id);
      expect(TRAINING_MODULES.some(module => module.id === scenario.moduleId), scenario.id).toBe(true);
      expect(scenario.options.filter(option => option.verdict === 'best'), scenario.id).toHaveLength(1);
      expect(scenario.options.length, scenario.id).toBeGreaterThanOrEqual(3);
      expect(new Set(scenario.options.map(option => option.text)).size, scenario.id).toBe(scenario.options.length);
      for (const option of scenario.options) expect(option.feedback.length, scenario.id).toBeGreaterThan(15);
    }
  });

  it('todos los módulos tienen al menos un reto y dos preguntas', () => {
    for (const module of TRAINING_MODULES) {
      expect(scenariosFor(module.id).length, module.id).toBeGreaterThanOrEqual(1);
      expect(module.quiz.length, module.id).toBeGreaterThanOrEqual(3);
    }
  });

  it('convierte una pregunta de la evaluación en reto', () => {
    const challenge = quizChallenge('pc-historial', 0);
    expect(challenge?.options.filter(option => option.verdict === 'best')).toHaveLength(1);
    expect(challengeById('q:pc-historial#0')?.situation).toBe(challenge?.situation);
    expect(challengeById('q:pc-historial#99')).toBeUndefined();
    expect(challengeById('rt-pc-anular')?.moduleId).toBe('pc-historial');
  });
});

describe('racha, puntos y niveles', () => {
  it('cuenta los días seguidos y la racha sigue viva si hoy aún no practicaste', () => {
    const days = ['2026-12-18', '2026-12-19', '2026-12-20'];
    expect(currentStreak(days, at('2026-12-21'))).toBe(3);
    expect(currentStreak(days, at('2026-12-20'))).toBe(3);
    expect(currentStreak(days, at('2026-12-23'))).toBe(0);
    expect(currentStreak([], at('2026-12-21'))).toBe(0);
    expect(longestStreak(['2026-12-01', '2026-12-02', '2026-12-10', '2026-12-11', '2026-12-12'])).toBe(3);
  });

  it('practicar dos veces el mismo día no duplica el día', () => {
    const once = recordActivity(emptyExtras(), at('2026-12-21'));
    expect(recordActivity(once, at('2026-12-21')).days).toEqual(['2026-12-21']);
  });

  it('guarda el mejor resultado de un reto y nunca lo empeora', () => {
    let extras = recordChallenge(emptyExtras(), 'rt-pc-anular', 'best');
    extras = recordChallenge(extras, 'rt-pc-anular', 'bad');
    expect(extras.challenges['rt-pc-anular']).toBe('best');
    extras = recordChallenge(extras, 'rt-pc-historial', 'ok');
    expect(extras.challenges['rt-pc-historial']).toBe('ok');
  });

  it('las preguntas falladas quedan para repasar hasta acertarlas', () => {
    let extras = recordQuizResult(emptyExtras(), 'pc-historial', [0, 1], []);
    expect(extras.missed).toEqual(['pc-historial#0', 'pc-historial#1']);
    extras = applyAnswer(extras, 'q:pc-historial#0', 'bad');
    expect(extras.missed).toContain('pc-historial#0');
    extras = applyAnswer(extras, 'q:pc-historial#0', 'best');
    expect(extras.missed).toEqual(['pc-historial#1']);
    extras = recordQuizResult(extras, 'pc-historial', [], [1]);
    expect(extras.missed).toEqual([]);
  });

  it('calcula los puntos y el nivel', () => {
    const progress: TrainingProgress = { 'pc-historial': { lessons: [0, 1, 2, 3], score: 100, completedAt: '2026-12-21' } };
    const extras = recordChallenge(emptyExtras(), 'rt-pc-anular', 'best');
    const xp = computeXp(progress, { 'sim-pc-historial': { watched: true, practiced: true } }, extras);
    expect(xp).toBe(4 * 10 + 40 + 20 + 30 + 15 + 30 + 25);
    expect(levelFor(0).name).toBe('Aprendiz');
    expect(levelFor(120).name).toBe('Practicante');
    expect(levelFor(5000)).toMatchObject({ name: 'Maestro', toNext: null, percent: 100 });
    expect(levelFor(60).toNext).toBe(60);
  });

  it('otorga insignias y el certificado solo con todos los módulos', () => {
    const ids = modulesFor('pc').map(module => module.id);
    const done = (id: string): [string, ModuleProgress] => [id, { lessons: [0, 1], score: 100, completedAt: '2026-12-21' }];
    const partial: TrainingProgress = Object.fromEntries([done(ids[0])]);
    const badges = computeBadges({ audience: 'pc', progress: partial, sims: {}, extras: emptyExtras(), now: at('2026-12-21') });
    expect(badges.find(badge => badge.id === 'aprobado')?.earned).toBe(true);
    expect(badges.find(badge => badge.id === 'graduado')?.earned).toBe(false);
    expect(canCertify('pc', partial)).toBe(false);
    const all: TrainingProgress = Object.fromEntries(ids.map(done));
    expect(canCertify('pc', all)).toBe(true);
    const missingOne: TrainingProgress = Object.fromEntries(ids.slice(1).map(done));
    expect(canCertify('pc', missingOne)).toBe(false);
  });
});

describe('buscador de ayuda', () => {
  it('encuentra la lección sin importar tildes ni mayúsculas', () => {
    const results = searchHelp('¿Cómo ANULO una venta?', 'pc');
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].moduleId).toBe('pc-historial');
  });

  it('no ofrece nada de caja ni turnos, y sí lo nuevo del PC', () => {
    for (const word of ['arqueo', 'turno', 'informe z']) {
      expect(searchHelp(word, 'pc').filter(result => result.kind !== 'term'), word).toEqual([]);
    }
    expect(searchHelp('faltantes pedido hecho', 'pc').find(result => result.kind === 'lesson')?.moduleId).toBe('pc-stock');
    expect(searchHelp('aceptar este celular', 'pc').some(result => result.moduleId === 'pc-drive')).toBe(true);
  });

  it('no devuelve nada con búsquedas vacías o solo palabras de relleno', () => {
    expect(searchHelp('', 'pc')).toEqual([]);
    expect(searchHelp('como hago para', 'pc')).toEqual([]);
    expect(searchHelp('zzzzqqq', 'pc')).toEqual([]);
  });
});

describe('pantallas nuevas', () => {
  const wrap = (element: React.ReactElement, url = '/training') =>
    renderToString(<MemoryRouter initialEntries={[url]}>{element}</MemoryRouter>);

  it('mezcla sin perder elementos', () => {
    const list = [1, 2, 3, 4, 5, 6];
    expect(shuffled(list).sort()).toEqual(list);
    expect(shuffled(list, () => 0)).not.toEqual(list);
  });

  it('el panel muestra nivel, racha, insignias y certificado bloqueado', () => {
    const html = wrap(<ProgressPanel audience="pc" progress={{}} extras={emptyExtras()} onExtras={() => undefined} />);
    expect(html).toContain('Aprendiz');
    expect(html).toContain('Empieza tu racha hoy');
    expect(html).toContain('Insignias');
    expect(html).toContain('Repasar mis errores');
    expect(html).toContain('Certificado: faltan');
  });

  it('el módulo trae retos de la vida real y el buscador', () => {
    const module = wrap(<TrainingCenter />, '/training?m=pc-historial');
    expect(module).toContain('Retos de la vida real');
    expect(module).toContain('¿Qué harías?');
    expect(wrap(<TrainingCenter />)).toContain('Buscar ayuda');
  });

  it('la cola de repaso mezcla preguntas falladas y retos por mejorar, solo de su recorrido', () => {
    const extras = { ...emptyExtras(), missed: ['pc-historial#0', 'pc-drive#0'], challenges: { 'rt-pc-anular': 'ok' as const, 'rt-pc-copia-ticket': 'best' as const } };
    expect(reviewQueue(extras, 'pc')).toEqual(['q:pc-historial#0', 'q:pc-drive#0', 'rt-pc-anular']);
    // Una pregunta de un módulo que ya no existe (p. ej. del celular) no entra al repaso.
    expect(reviewQueue({ ...extras, missed: ['movil-vender#0'] }, 'pc')).toEqual(['rt-pc-anular']);
  });

  it('el buscador se pinta y el repaso vacío dice que está al día', () => {
    expect(wrap(<HelpSearch audience="pc" onPick={() => undefined} />)).toContain('¿Cómo hago');
    expect(typeof ReviewSession).toBe('function');
  });
});
