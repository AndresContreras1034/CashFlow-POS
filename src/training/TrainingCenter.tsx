import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getModule, type QuizQuestion } from './content';
import { glossaryById, searchGlossary } from './glossary';
import { stopSpeaking } from './narration';
import {
  PASS_SCORE, loadProgress, recordQuiz, saveProgress, scorePercent, type TrainingProgress,
} from './progress';
import { recordActivity, recordQuizResult } from './extras';
import { shuffled, useExtras } from './ExtrasUI';
import type { HelpResult } from './helpSearch';
import { Icon } from './icons';
import { MobileTrainingHome, MobileTrainingModule } from './MobileTraining';
import './training.css';

type Tab = 'path' | 'glossary';

export default function TrainingCenter() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(params.get('term') ? 'glossary' : 'path');
  const [progress, setProgress] = useState<TrainingProgress>(loadProgress);
  const [glossaryQuery, setGlossaryQuery] = useState(() => params.get('term') ?? '');
  const [extras, setExtras] = useExtras();

  const moduleId = params.get('m');
  const current = moduleId ? getModule(moduleId) : undefined;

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

  const record = (score: number) => update(recordQuiz(progress, current!.id, current!.lessons.length, score));
    const graded = (wrong: number[], right: number[]) => setExtras(previous => recordQuizResult(previous, current!.id, wrong, right));
    return (
      <div className="training-page">
        {current ? (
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
          placeholder="Buscar un término: PIN, respaldo, sincronización…"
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
