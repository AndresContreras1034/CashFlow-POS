import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTour } from '../tour';
import { useMobileLayout } from '../utils/mobileMode';
import {
  getModule, modulesFor, type Audience, type QuizQuestion, type TrainingModule,
} from './content';
import { GLOSSARY, glossaryById, searchGlossary } from './glossary';
import { canSpeak, lessonScript, speak, stopSpeaking } from './narration';
import {
  PASS_SCORE, completedCount, isModuleDone, loadProgress, markLessonRead, modulePercent,
  recordQuiz, resetProgress, saveProgress, scorePercent, type TrainingProgress,
} from './progress';
import './training.css';

type Tab = 'path' | 'glossary';

export default function TrainingCenter() {
  const phone = useMobileLayout();
  const [params, setParams] = useSearchParams();
  const [audience, setAudience] = useState<Audience>(phone ? 'movil' : 'pc');
  const [tab, setTab] = useState<Tab>(params.get('term') ? 'glossary' : 'path');
  const [progress, setProgress] = useState<TrainingProgress>(loadProgress);
  const [glossaryQuery, setGlossaryQuery] = useState(() => params.get('term') ?? '');

  const moduleId = params.get('m');
  const current = moduleId ? getModule(moduleId) : undefined;
  const modules = modulesFor(audience);

  const update = (next: TrainingProgress) => {
    setProgress(next);
    saveProgress(next);
  };

  const openModule = (id: string | null) => {
    stopSpeaking();
    setParams(id ? { m: id } : {}, { replace: false });
    window.scrollTo?.({ top: 0 });
  };

  const goToTerm = (termId: string) => {
    const term = glossaryById(termId);
    if (!term) return;
    stopSpeaking();
    setGlossaryQuery(term.term);
    setTab('glossary');
    setParams({}, { replace: false });
  };

  useEffect(() => () => stopSpeaking(), []);

  if (current) {
    return (
      <div className="training-page">
        <ModuleView
          module={current}
          progress={progress}
          onProgress={update}
          onBack={() => openModule(null)}
          onTerm={goToTerm}
          phone={phone}
        />
      </div>
    );
  }

  const done = completedCount(progress, modules.map(module => module.id));
  const percent = Math.round((done / Math.max(modules.length, 1)) * 100);

  return (
    <div className="training-page">
      <header className="training-hero">
        <div>
          <h1>Capacitación</h1>
          <p>
            Aprende a usar CashFlow POS paso a paso: lecciones cortas, voz que las explica,
            práctica sobre la pantalla real, una evaluación por módulo y un glosario.
          </p>
        </div>
        <div className="training-hero__progress" aria-label="Avance de la capacitación">
          <strong>{done} de {modules.length}</strong>
          <span>módulos completados</span>
          <span className="training-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <i style={{ width: `${percent}%` }} />
          </span>
        </div>
      </header>

      <div className="training-switch" role="tablist" aria-label="Dónde vas a usar el programa">
        {([['pc', '💻 En el computador'], ['movil', '📱 En el celular']] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={audience === value}
            className={audience === value ? 'is-active' : ''}
            onClick={() => setAudience(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="training-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'path'} className={tab === 'path' ? 'is-active' : ''} onClick={() => setTab('path')}>
          Ruta de aprendizaje
        </button>
        <button type="button" role="tab" aria-selected={tab === 'glossary'} className={tab === 'glossary' ? 'is-active' : ''} onClick={() => setTab('glossary')}>
          Glosario <small>{GLOSSARY.length}</small>
        </button>
      </div>

      {tab === 'path' ? (
        <>
          <ol className="training-path">
            {modules.map((module, index) => {
              const pct = modulePercent(progress, module.id, module.lessons.length);
              const finished = isModuleDone(progress, module.id);
              return (
                <li key={module.id}>
                  <button type="button" className={`training-card${finished ? ' is-done' : ''}`} onClick={() => openModule(module.id)}>
                    <span className="training-card__num" aria-hidden="true">{finished ? '✓' : index + 1}</span>
                    <span className="training-card__body">
                      <strong>{module.icon} {module.title}</strong>
                      <small>{module.goal}</small>
                      <span className="training-card__meta">
                        {module.lessons.length} lecciones · {module.minutes} min
                        {finished ? ' · Completado' : pct > 0 ? ` · ${pct} %` : ''}
                      </span>
                      <span className="training-bar training-bar--thin" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="training-footer">
            <Link to={phone ? '/workers' : '/settings'} state={phone ? undefined : { section: 'tutorial' }}>
              {phone ? 'Volver al inicio' : 'Ver tutoriales de cada pantalla'}
            </Link>
            <button
              type="button"
              className="training-link"
              onClick={() => {
                resetProgress();
                setProgress({});
              }}
            >
              Reiniciar mi avance
            </button>
          </div>
        </>
      ) : (
        <Glossary query={glossaryQuery} onQuery={setGlossaryQuery} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Glosario */

function Glossary({ query, onQuery }: { query: string; onQuery: (value: string) => void }) {
  const terms = useMemo(() => searchGlossary(query), [query]);
  return (
    <section className="training-glossary" aria-label="Glosario">
      <label className="training-search">
        <span aria-hidden="true">⌕</span>
        <input
          type="search"
          value={query}
          onChange={event => onQuery(event.target.value)}
          placeholder="Buscar un término: variante, arqueo, kardex…"
          aria-label="Buscar en el glosario"
        />
      </label>
      {terms.length === 0 ? (
        <p className="training-empty" role="status">No hay términos con “{query}”.</p>
      ) : (
        <dl>
          {terms.map(term => (
            <div key={term.id} id={`term-${term.id}`}>
              <dt>{term.term}</dt>
              <dd>
                {term.definition}
                {term.example && <em>Ejemplo: {term.example}</em>}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------- Módulo */

interface ModuleViewProps {
  module: TrainingModule;
  progress: TrainingProgress;
  onProgress: (next: TrainingProgress) => void;
  onBack: () => void;
  onTerm: (termId: string) => void;
  phone: boolean;
}

function ModuleView({ module, progress, onProgress, onBack, onTerm, phone }: ModuleViewProps) {
  const navigate = useNavigate();
  const { startTour } = useTour();
  const [speaking, setSpeaking] = useState<number | null>(null);
  const [rate, setRate] = useState(1);
  const [videoOk, setVideoOk] = useState(true);
  const read = progress[module.id]?.lessons ?? [];
  const finished = isModuleDone(progress, module.id);
  const progressRef = useRef(progress);
  progressRef.current = progress;

  const markRead = (index: number) => {
    let next = markLessonRead(progressRef.current, module.id, index);
    const best = next[module.id]?.score;
    // Si ya había aprobado la evaluación, leer la última lección completa el módulo.
    if (best !== null && best !== undefined) next = recordQuiz(next, module.id, module.lessons.length, best);
    onProgress(next);
  };

  const toggleSpeech = (index: number) => {
    if (speaking === index) {
      stopSpeaking();
      setSpeaking(null);
      return;
    }
    setSpeaking(index);
    speak(lessonScript(module.lessons[index]), {
      rate,
      onEnd: () => {
        setSpeaking(current => (current === index ? null : current));
        markRead(index);
      },
    });
  };

  return (
    <article className="training-module">
      <button type="button" className="training-back" onClick={onBack}>← Todos los módulos</button>
      <header className="training-module__head">
        <h1>{module.icon} {module.title}</h1>
        <p>{module.goal}</p>
        <span className="training-card__meta">
          {module.lessons.length} lecciones · {module.minutes} min · {finished ? 'Completado ✓' : `${modulePercent(progress, module.id, module.lessons.length)} %`}
        </span>
      </header>

      {module.video && videoOk && (
        <figure className="training-video">
          <video
            controls
            preload="metadata"
            src={`/capacitacion/videos/${module.video}`}
            onError={() => setVideoOk(false)}
            aria-label={`Video: ${module.title}`}
          />
          <figcaption>Video del módulo</figcaption>
        </figure>
      )}

      {canSpeak() && (
        <div className="training-voice">
          <span>🔊 Voz</span>
          <label>
            Velocidad
            <select value={rate} onChange={event => setRate(Number(event.target.value))}>
              <option value={0.85}>Lenta</option>
              <option value={1}>Normal</option>
              <option value={1.2}>Rápida</option>
            </select>
          </label>
          <small>Toca “Escuchar” en cada lección. Usa la voz de tu dispositivo, sin internet.</small>
        </div>
      )}

      <ol className="training-lessons">
        {module.lessons.map((lesson, index) => (
          <li key={lesson.title} className={read.includes(index) ? 'is-read' : ''}>
            <div className="training-lesson__head">
              <h2><span aria-hidden="true">{index + 1}</span>{lesson.title}</h2>
              {canSpeak() && (
                <button
                  type="button"
                  className="training-listen"
                  aria-pressed={speaking === index}
                  onClick={() => toggleSpeech(index)}
                >
                  {speaking === index ? '⏹ Detener' : '▶ Escuchar'}
                </button>
              )}
            </div>
            <p>{lesson.body}</p>
            {lesson.steps && (
              <ol className="training-steps">
                {lesson.steps.map(step => <li key={step}>{step}</li>)}
              </ol>
            )}
            {lesson.tip && <p className="training-tip"><strong>Consejo:</strong> {lesson.tip}</p>}
            <button
              type="button"
              className="training-read"
              aria-pressed={read.includes(index)}
              onClick={() => markRead(index)}
              disabled={read.includes(index)}
            >
              {read.includes(index) ? '✓ Entendido' : 'Marcar como entendido'}
            </button>
          </li>
        ))}
      </ol>

      <section className="training-practice" aria-label="Practicar">
        <h2>Practica</h2>
        <p>Lo que se practica se aprende. Abre la pantalla real y repite los pasos.</p>
        <div className="training-practice__actions">
          {module.tourId && !phone && (
            <button type="button" className="training-primary" onClick={() => void startTour(module.tourId!)}>
              ▶ Tutorial guiado sobre la pantalla
            </button>
          )}
          <button type="button" className="training-secondary" onClick={() => navigate(module.route)}>
            Ir a la pantalla
          </button>
        </div>
      </section>

      {module.terms.length > 0 && (
        <section className="training-terms" aria-label="Términos de este módulo">
          <h2>Palabras de este módulo</h2>
          <div>
            {module.terms.map(id => {
              const term = glossaryById(id);
              return term ? <button key={id} type="button" onClick={() => onTerm(id)}>{term.term}</button> : null;
            })}
          </div>
        </section>
      )}

      <Quiz
        key={module.id}
        questions={module.quiz}
        previousBest={progress[module.id]?.score ?? null}
        onFinish={score => onProgress(recordQuiz(progressRef.current, module.id, module.lessons.length, score))}
        allRead={read.length >= module.lessons.length}
      />
    </article>
  );
}

/* ---------------------------------------------------------------- Evaluación */

function Quiz({
  questions, previousBest, onFinish, allRead,
}: {
  questions: QuizQuestion[];
  previousBest: number | null;
  onFinish: (score: number) => void;
  allRead: boolean;
}) {
  const [chosen, setChosen] = useState<(number | null)[]>(() => questions.map(() => null));
  const [checked, setChecked] = useState(false);

  const correct = chosen.filter((choice, index) => choice === questions[index].answer).length;
  const score = scorePercent(correct, questions.length);
  const answeredAll = chosen.every(choice => choice !== null);

  const check = () => {
    setChecked(true);
    onFinish(score);
  };
  const retry = () => {
    setChosen(questions.map(() => null));
    setChecked(false);
  };

  return (
    <section className="training-quiz" aria-label="Evaluación">
      <h2>Evaluación</h2>
      <p>
        Responde para cerrar el módulo. Necesitas {PASS_SCORE} % o más
        {previousBest !== null && ` · tu mejor resultado: ${previousBest} %`}.
      </p>
      {questions.map((question, qIndex) => (
        <fieldset key={question.question} disabled={checked}>
          <legend>{qIndex + 1}. {question.question}</legend>
          {question.options.map((option, oIndex) => {
            const isChosen = chosen[qIndex] === oIndex;
            const state = checked ? (oIndex === question.answer ? ' is-right' : isChosen ? ' is-wrong' : '') : '';
            return (
              <label key={option} className={`training-option${isChosen ? ' is-chosen' : ''}${state}`}>
                <input
                  type="radio"
                  name={`q-${qIndex}`}
                  checked={isChosen}
                  onChange={() => setChosen(current => current.map((value, i) => (i === qIndex ? oIndex : value)))}
                />
                {option}
              </label>
            );
          })}
          {checked && <p className="training-why" role="status">{question.why}</p>}
        </fieldset>
      ))}
      {!checked ? (
        <button type="button" className="training-primary" disabled={!answeredAll} onClick={check}>
          Comprobar respuestas
        </button>
      ) : (
        <div className="training-result" role="status">
          <strong>{correct} de {questions.length} correctas · {score} %</strong>
          <span>
            {score < PASS_SCORE
              ? 'Repasa las lecciones y vuelve a intentarlo.'
              : allRead
                ? '¡Módulo completado!'
                : 'Aprobaste. Marca todas las lecciones como entendidas para completar el módulo.'}
          </span>
          {score < PASS_SCORE && <button type="button" className="training-secondary" onClick={retry}>Intentar de nuevo</button>}
        </div>
      )}
    </section>
  );
}
