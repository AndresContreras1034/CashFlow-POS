import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSlidingIndicator } from '../hooks/useSlidingIndicator';
import { TRAINING_MODULES, type TrainingModule } from './content';
import type { Extras } from './extras';
import { HelpSearch, ModuleChallenges, ProgressPanel } from './ExtrasUI';
import { guideFor, shotUrl } from './guides';
import type { HelpResult } from './helpSearch';
import { Icon } from './icons';
import {
  completedCount, isModuleDone, markLessonRead, modulePercent, recordQuiz, type TrainingProgress,
} from './progress';
import { ScreenGuide, type GuideMode } from './ScreenGuide';
import { loadSimProgress, markSimulation } from './simulation/simProgress';
import './mobile.css';

const guideId = (moduleId: string) => `guia-${moduleId}`;

function Ring({ percent }: { percent: number }) {
  return (
    <span className="mt-ring" style={{ ['--value' as string]: percent }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <b>{percent}%</b>
    </span>
  );
}

interface HomeProps {
  progress: TrainingProgress;
  onOpen: (id: string) => void;
  glossary: ReactNode;
  showGlossary: boolean;
  onTab: (tab: 'path' | 'glossary') => void;
  extras: Extras;
  onExtras: (next: Extras | ((previous: Extras) => Extras)) => void;
  onHelp: (result: HelpResult) => void;
}

export function MobileTrainingHome({ progress, onOpen, glossary, showGlossary, onTab, extras, onExtras, onHelp }: HomeProps) {
  const pill = useSlidingIndicator<HTMLDivElement>(showGlossary);
  const modules = TRAINING_MODULES;
  const done = completedCount(progress, modules.map(module => module.id));
  const total = Math.round(
    modules.reduce((sum, module) => sum + modulePercent(progress, module.id, module.lessons.length), 0) / modules.length,
  );
  const next = modules.find(module => !isModuleDone(progress, module.id));

  return (
    <div className="mt">
      <header className="mt-hero">
        <div>
          <h1>Capacitación</h1>
          <p>{done} de {modules.length} módulos completados</p>
        </div>
        <Ring percent={total} />
        {next && (
          <button type="button" className="mt-continue" onClick={() => onOpen(next.id)}>
            <span><small>{total > 0 ? 'Continúa donde ibas' : 'Empieza por aquí'}</small><strong>{next.title}</strong></span>
            <Icon name="next" />
          </button>
        )}
      </header>

      <HelpSearch onPick={onHelp} />

      <div className="mt-tabs pill-seg" role="tablist" aria-label="Secciones de capacitación" ref={pill.ref}>
        <span className={pill.className} style={pill.style} aria-hidden="true" />
        <button type="button" role="tab" aria-selected={!showGlossary} onClick={() => onTab('path')}><Icon name="cap" /> Módulos</button>
        <button type="button" role="tab" aria-selected={showGlossary} onClick={() => onTab('glossary')}><Icon name="book" /> Glosario</button>
      </div>

      {showGlossary ? glossary : (
        <ol className="mt-grid">
          {modules.map(module => {
            const value = modulePercent(progress, module.id, module.lessons.length);
            const finished = isModuleDone(progress, module.id);
            const cover = guideFor(module.id)[0]?.shot;
            return (
              <li key={module.id}>
                <button type="button" className={`mt-card${finished ? ' is-done' : ''}`} onClick={() => onOpen(module.id)}>
                  <span className="mt-card__cover">
                    {cover && <img src={shotUrl(cover)} alt="" loading="lazy" />}
                    <span className="mt-card__icon"><Icon name={finished ? 'check' : module.icon} /></span>
                  </span>
                  <span className="mt-card__text">
                    <strong>{module.title}</strong>
                    <small>{module.minutes} min{finished ? ' · Completado' : value > 0 ? ` · ${value}%` : ''}</small>
                    <span className="mt-card__bar"><i style={{ width: `${value}%` }} /></span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      {!showGlossary && <ProgressPanel progress={progress} extras={extras} onExtras={onExtras} phone />}

      <Link className="mt-home" to="/workers">Volver al inicio</Link>
    </div>
  );
}

interface ModuleProps {
  module: TrainingModule;
  progress: TrainingProgress;
  onProgress: (next: TrainingProgress) => void;
  onBack: () => void;
  quiz: ReactNode;
  extras: Extras;
  onExtras: (next: Extras | ((previous: Extras) => Extras)) => void;
  focusLesson?: number;
}

export function MobileTrainingModule({ module, progress, onProgress, onBack, quiz, extras, onExtras, focusLesson }: ModuleProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<GuideMode | null>(null);
  const [marks, setMarks] = useState(loadSimProgress);
  const steps = guideFor(module.id);
  const mark = marks[guideId(module.id)];
  const finished = isModuleDone(progress, module.id);

  /* Si se llegó desde el buscador, baja hasta la lección que se buscaba. */
  useEffect(() => {
    if (focusLesson === undefined) return;
    document.getElementById(`leccion-${focusLesson}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [focusLesson]);

  const finishGuide = (mode: GuideMode) => {
    setMarks(current => markSimulation(current, guideId(module.id), mode));
    // Completar el recorrido o la práctica cuenta como haber visto las lecciones.
    let next = module.lessons.reduce((value, _lesson, index) => markLessonRead(value, module.id, index), progress);
    const best = next[module.id]?.score;
    if (best !== null && best !== undefined) next = recordQuiz(next, module.id, module.lessons.length, best);
    onProgress(next);
  };

  const actions: { mode: GuideMode; title: string; detail: string; done: boolean }[] = [
    { mode: 'watch', title: 'Ver el recorrido', detail: 'Se reproduce solo, sobre tu app', done: !!mark?.watched },
    { mode: 'try', title: 'Practicar', detail: 'Tocas tú y te decimos si acertaste', done: !!mark?.practiced },
  ];

  return (
    <article className="mt">
      <button type="button" className="mt-back" onClick={onBack}><Icon name="prev" /> Módulos</button>
      <header className="mt-head">
        <span className="mt-head__icon"><Icon name={finished ? 'check' : module.icon} size={28} /></span>
        <div>
          <h1>{module.title}</h1>
          <p>{module.goal}</p>
        </div>
      </header>

      <div className="mt-actions">
        {actions.map((action, order) => (
          <button key={action.mode} type="button" className={`mt-action mt-action--${action.mode}`} onClick={() => setOpen(action.mode)}>
            <span className="mt-action__icon"><Icon name={action.mode === 'watch' ? 'play' : 'hand'} size={24} /></span>
            <span><strong>{order + 1}. {action.title}</strong><small>{action.detail}</small></span>
            {action.done && <span className="mt-action__done" aria-label="Hecho"><Icon name="check" size={18} /></span>}
          </button>
        ))}
      </div>

      <section className="mt-section">
        <h2>Para recordar</h2>
        {module.lessons.map((lesson, index) => (
          <details key={lesson.title} id={`leccion-${index}`} open={focusLesson === index ? true : undefined}>
            <summary>{lesson.title}<Icon name="next" size={18} /></summary>
            <p>{lesson.body}</p>
            {lesson.steps && <ol>{lesson.steps.map(item => <li key={item}>{item}</li>)}</ol>}
            {lesson.tip && <p className="mt-tip"><Icon name="bulb" size={18} /> {lesson.tip}</p>}
          </details>
        ))}
      </section>

      <ModuleChallenges moduleId={module.id} extras={extras} onExtras={onExtras} />

      {quiz}

      <button type="button" className="mt-go" onClick={() => navigate(module.route)}>Ir a esta pantalla en la app</button>

      {open && (
        <ScreenGuide title={module.title} steps={steps} initialMode={open} onFinish={finishGuide} onClose={() => setOpen(null)} />
      )}
    </article>
  );
}
