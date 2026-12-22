import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { getTour, useTour } from '../tour';
import { isMobileApp, useMobileLayout } from '../utils/mobileMode';
import {
  getModule, modulesFor, type Audience, type QuizQuestion, type TrainingModule,
} from './content';
import { GLOSSARY, glossaryById, searchGlossary } from './glossary';
import {
  canSpeak, isNaturalVoice, lessonScript, loadVoices, rankSpanishVoices, saveVoiceName, savedVoiceName, speak, stopSpeaking,
} from './narration';
import { SimulationPlayer, type SimMode } from './simulation/Simulation';
import { loadSimProgress, markSimulation } from './simulation/simProgress';
import { simulationsFor } from './simulation/simulations';
import {
  PASS_SCORE, completedCount, isModuleDone, loadProgress, markLessonRead, modulePercent,
  recordQuiz, resetProgress, saveProgress, scorePercent, type TrainingProgress,
} from './progress';
import { emptyExtras, recordActivity, recordQuizResult, resetExtras, type Extras } from './extras';
import { HelpSearch, ModuleChallenges, ProgressPanel, shuffled, useExtras } from './ExtrasUI';
import type { HelpResult } from './helpSearch';
import { Icon } from './icons';
import { MobileTrainingHome, MobileTrainingModule } from './MobileTraining';
import './training.css';

type Tab = 'path' | 'glossary';

export default function TrainingCenter() {
  const phone = useMobileLayout();
  const [params, setParams] = useSearchParams();
  const [audience, setAudience] = useState<Audience>(phone ? 'movil' : 'pc');
  const [tab, setTab] = useState<Tab>(params.get('term') ? 'glossary' : 'path');
  const [progress, setProgress] = useState<TrainingProgress>(loadProgress);
  const [glossaryQuery, setGlossaryQuery] = useState(() => params.get('term') ?? '');
  const [extras, setExtras] = useExtras();

  const moduleId = params.get('m');
  const current = moduleId ? getModule(moduleId) : undefined;
  const modules = modulesFor(audience);

  const update = (next: TrainingProgress) => {
    setProgress(next);
    saveProgress(next);
    setExtras(previous => recordActivity(previous));
  };

  const openModule = (id: string | null, lesson?: number) => {
    stopSpeaking();
    setParams(id ? (lesson === undefined ? { m: id } : { m: id, l: String(lesson) }) : {}, { replace: false });
    window.scrollTo?.({ top: 0 });
  };

  const pickHelp = (result: HelpResult) => {
    if (result.kind === 'term' && result.termId) goToTerm(result.termId);
    else if (result.moduleId) openModule(result.moduleId, result.lesson);
  };
  const focusParam = params.get('l');
  const focusLesson = focusParam === null ? undefined : Number(focusParam);

  const goToTerm = (termId: string) => {
    const term = glossaryById(termId);
    if (!term) return;
    stopSpeaking();
    setGlossaryQuery(term.term);
    setTab('glossary');
    setParams({}, { replace: false });
  };

  useEffect(() => () => stopSpeaking(), []);

  if (phone) {
    const record = (score: number) => update(recordQuiz(progress, current!.id, current!.lessons.length, score));
    const graded = (wrong: number[], right: number[]) => setExtras(previous => recordQuizResult(previous, current!.id, wrong, right));
    return (
      <div className="training-page">
        {current && current.audience === 'movil' ? (
          <MobileTrainingModule
            key={current.id}
            module={current}
            progress={progress}
            onProgress={update}
            onBack={() => openModule(null)}
            extras={extras}
            onExtras={setExtras}
            focusLesson={focusLesson}
            quiz={(
              <Quiz
                key={current.id}
                questions={current.quiz}
                previousBest={progress[current.id]?.score ?? null}
                onFinish={record}
                onGraded={graded}
                allRead={(progress[current.id]?.lessons.length ?? 0) >= current.lessons.length}
              />
            )}
          />
        ) : (
          <MobileTrainingHome
            progress={progress}
            onOpen={openModule}
            showGlossary={tab === 'glossary'}
            onTab={setTab}
            glossary={<Glossary query={glossaryQuery} onQuery={setGlossaryQuery} />}
            extras={extras}
            onExtras={setExtras}
            onHelp={pickHelp}
          />
        )}
      </div>
    );
  }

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
          extras={extras}
          onExtras={setExtras}
          focusLesson={focusLesson}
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
            Aprende a usar CashFlow POS paso a paso: lecciones cortas,{canSpeak() ? ' voz que las explica,' : ''}{' '}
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

      <HelpSearch audience={audience} onPick={pickHelp} />

      <div className="training-switch" role="tablist" aria-label="Dónde vas a usar el programa">
        {([['pc', 'En el computador'], ['movil', 'En el celular']] as const).map(([value, label]) => (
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
                    <span className="training-card__num" aria-hidden="true">{finished ? <Icon name="check" size={18} /> : index + 1}</span>
                    <span className="training-card__body">
                      <strong><Icon name={module.icon} size={17} /> {module.title}</strong>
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
          <ProgressPanel audience={audience} progress={progress} extras={extras} onExtras={setExtras} phone={phone} />
          <div className="training-footer">
            <Link to={phone ? '/workers' : '/settings'} state={phone ? undefined : { section: 'tutorial' }}>
              {phone ? 'Volver al inicio' : 'Ver tutoriales de cada pantalla'}
            </Link>
            <button
              type="button"
              className="training-link"
              onClick={() => {
                resetProgress();
                resetExtras();
                setProgress({});
                setExtras(emptyExtras());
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
        <Icon name="search" size={18} />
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
  extras: Extras;
  onExtras: (next: Extras | ((previous: Extras) => Extras)) => void;
  focusLesson?: number;
}

function ModuleView({ module, progress, onProgress, onBack, onTerm, phone, extras, onExtras, focusLesson }: ModuleViewProps) {
  const navigate = useNavigate();
  const { startTour } = useTour();
  const [speaking, setSpeaking] = useState<number | null>(null);
  const [rate, setRate] = useState(1);
  const [videoOk, setVideoOk] = useState(true);
  const [voiceName, setVoiceName] = useState<string | null>(savedVoiceName);
  const [voices, setVoices] = useState<{ name: string; lang: string }[]>([]);
  const [openSim, setOpenSim] = useState<{ id: string; mode: SimMode } | null>(null);
  const [simProgress, setSimProgress] = useState(loadSimProgress);
  const simulations = simulationsFor(module.id);

  /* Si se llegó desde el buscador, baja hasta la lección que se buscaba. */
  useEffect(() => {
    if (focusLesson === undefined) return;
    document.getElementById(`leccion-${focusLesson}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [focusLesson, module.id]);

  useEffect(() => {
    let alive = true;
    void loadVoices().then(list => { if (alive) setVoices(rankSpanishVoices(list)); });
    return () => { alive = false; };
  }, []);

  const chooseVoice = (name: string) => {
    const next = name || null;
    setVoiceName(next);
    saveVoiceName(next);
  };

  const testVoice = () => {
    stopSpeaking();
    speak('Hola, soy tu guía. Te voy a acompañar paso a paso para que aprendas a usar el programa.', { rate, voiceName, onEnd: () => undefined });
  };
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
      voiceName,
      onEnd: () => {
        setSpeaking(current => (current === index ? null : current));
        markRead(index);
      },
    });
  };

  return (
    <article className="training-module">
      <button type="button" className="training-back" onClick={onBack}><Icon name="prev" size={16} /> Todos los módulos</button>
      <header className="training-module__head">
        <h1><Icon name={module.icon} size={24} /> {module.title}</h1>
        <p>{module.goal}</p>
        <span className="training-card__meta">
          {module.lessons.length} lecciones · {module.minutes} min · {finished ? 'Completado' : `${modulePercent(progress, module.id, module.lessons.length)} %`}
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

      {simulations.length > 0 && (
        <section className="training-sims" aria-label="Práctica simulada">
          <h2>Práctica simulada</h2>
          <p>Una pantalla de mentira para aprender sin miedo a equivocarte: nada de esto toca tus datos.</p>
          {simulations.map(sim => (
            openSim?.id === sim.id ? (
              <SimulationPlayer
                key={sim.id}
                sim={sim}
                initialMode={openSim.mode}
                rate={rate}
                voiceName={voiceName}
                onFinish={mode => {
                  setSimProgress(current => markSimulation(current, sim.id, mode));
                  onExtras(previous => recordActivity(previous));
                }}
                onClose={() => setOpenSim(null)}
              />
            ) : (
              <div key={sim.id} className="training-sim-card">
                <div>
                  <strong>{sim.title}</strong>
                  <small>{sim.summary}</small>
                  <span className="training-sim-card__status">
                    {simProgress[sim.id]?.watched ? 'Visto' : ''}{simProgress[sim.id]?.watched && simProgress[sim.id]?.practiced ? ' · ' : ''}{simProgress[sim.id]?.practiced ? 'Practicado' : ''}
                  </span>
                </div>
                <div className="training-practice__actions">
                  <button type="button" className="training-primary" onClick={() => setOpenSim({ id: sim.id, mode: 'watch' })}><Icon name="eye" size={16} /> Mírame</button>
                  <button type="button" className="training-secondary" onClick={() => setOpenSim({ id: sim.id, mode: 'try' })}><Icon name="hand" size={16} /> Hazlo tú</button>
                </div>
              </div>
            )
          ))}
        </section>
      )}

      {canSpeak() && (
        <div className="training-voice">
          <span><Icon name="sound" size={16} /> Voz</span>
          {voices.length > 0 && (
            <label>
              Voz
              <select value={voiceName ?? ''} onChange={event => chooseVoice(event.target.value)}>
                <option value="">Automática (la más natural)</option>
                {voices.map(voice => (
                  <option key={voice.name} value={voice.name}>{isNaturalVoice(voice) ? '* ' : ''}{voice.name}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Velocidad
            <select value={rate} onChange={event => setRate(Number(event.target.value))}>
              <option value={0.85}>Lenta</option>
              <option value={1}>Normal</option>
              <option value={1.2}>Rápida</option>
            </select>
          </label>
          <button type="button" className="training-secondary" onClick={testVoice}>Probar voz</button>
          <small>
            {voices.some(isNaturalVoice)
              ? 'Las voces con * suenan más naturales.'
              : 'Tu equipo solo tiene voces básicas. En Windows 11 puedes añadir voces naturales en Configuración → Accesibilidad → Narrador.'}
          </small>
        </div>
      )}

      <ol className="training-lessons">
        {module.lessons.map((lesson, index) => (
          <li key={lesson.title} id={`leccion-${index}`} className={`${read.includes(index) ? 'is-read' : ''}${focusLesson === index ? ' training-lesson-focus' : ''}`}>
            <div className="training-lesson__head">
              <h2><span aria-hidden="true">{index + 1}</span>{lesson.title}</h2>
              {canSpeak() && (
                <button
                  type="button"
                  className="training-listen"
                  aria-pressed={speaking === index}
                  onClick={() => toggleSpeech(index)}
                >
                  {speaking === index ? 'Detener' : 'Escuchar'}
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
              {read.includes(index) ? 'Entendido' : 'Marcar como entendido'}
            </button>
          </li>
        ))}
      </ol>

      <ModuleChallenges moduleId={module.id} extras={extras} onExtras={onExtras} />

      <section className="training-practice" aria-label="Practicar">
        <h2>Practica</h2>
        <p>Lo que se practica se aprende. Abre la pantalla real y repite los pasos.</p>
        <div className="training-practice__actions">
          {module.tourId && !phone && getTour(module.tourId) && (
            <button type="button" className="training-primary" onClick={() => void startTour(module.tourId!)}>
              Tutorial guiado sobre la pantalla
            </button>
          )}
          {(module.audience === 'pc' || isMobileApp() || phone) && (
            <button type="button" className="training-secondary" onClick={() => navigate(module.route)}>
              Ir a la pantalla
            </button>
          )}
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
        onGraded={(wrong, right) => onExtras(previous => recordQuizResult(previous, module.id, wrong, right))}
        allRead={read.length >= module.lessons.length}
      />
    </article>
  );
}

/* ---------------------------------------------------------------- Evaluación */

/** Opciones como «ambos» o «ninguno» dependen de su posición: en esas preguntas no se mezcla el orden. */
const POSITIONAL = /^(ambos|ambas|ninguno|ninguna|todos|todas)\b/i;

function Quiz({
  questions, previousBest, onFinish, onGraded, allRead,
}: {
  questions: QuizQuestion[];
  previousBest: number | null;
  onFinish: (score: number) => void;
  onGraded?: (wrong: number[], right: number[]) => void;
  allRead: boolean;
}) {
  const [chosen, setChosen] = useState<(number | null)[]>(() => questions.map(() => null));
  const [checked, setChecked] = useState(false);
  const [tries, setTries] = useState(0);
  /* Las opciones se mezclan en cada intento para que no se memorice la letra, sino la respuesta. */
  const orders = useMemo(
    () => questions.map(question => {
      const positions = question.options.map((_, index) => index);
      return question.options.some(option => POSITIONAL.test(option)) ? positions : shuffled(positions);
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [questions, tries],
  );

  const correct = chosen.filter((choice, index) => choice === questions[index].answer).length;
  const score = scorePercent(correct, questions.length);
  const answeredAll = chosen.every(choice => choice !== null);

  const check = () => {
    setChecked(true);
    onFinish(score);
    const right = questions.map((question, index) => (chosen[index] === question.answer ? index : -1)).filter(index => index >= 0);
    const wrong = questions.map((_, index) => index).filter(index => !right.includes(index));
    onGraded?.(wrong, right);
  };
  const retry = () => {
    setChosen(questions.map(() => null));
    setChecked(false);
    setTries(value => value + 1);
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
          {orders[qIndex].map(oIndex => {
            const option = question.options[oIndex];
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
