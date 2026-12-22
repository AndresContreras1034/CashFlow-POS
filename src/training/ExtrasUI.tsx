import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { modulesFor, type Audience } from './content';
import {
  applyAnswer, canCertify, computeBadges, computeXp, currentStreak, dayKey, levelFor, loadExtras, saveExtras,
  type Extras,
} from './extras';
import { searchHelp, type HelpResult } from './helpSearch';
import { Icon } from './icons';
import { canSpeak, savedVoiceName, speak, stopSpeaking } from './narration';
import { isModuleDone, type TrainingProgress } from './progress';
import { SCENARIOS, challengeById, scenariosFor, type Challenge, type Verdict } from './scenarios';
import { loadSimProgress } from './simulation/simProgress';
import './extras.css';

/* ------------------------------------------------------------------ Estado */

/** Guarda los puntos, la racha y los retos en este equipo. */
export function useExtras(): [Extras, (next: Extras | ((previous: Extras) => Extras)) => void] {
  const [extras, setExtras] = useState<Extras>(loadExtras);
  const latest = useRef(extras);
  const update = useCallback((next: Extras | ((previous: Extras) => Extras)) => {
    const value = typeof next === 'function' ? next(latest.current) : next;
    latest.current = value;
    setExtras(value);
    saveExtras(value);
  }, []);
  return [extras, update];
}

/** Mezcla sin tocar el original (Fisher-Yates). */
export function shuffled<T>(items: T[], random: () => number = Math.random): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/* -------------------------------------------------------------- Un reto */

const VERDICT_TEXT: Record<Verdict, string> = {
  best: 'Muy bien, es la mejor decisión',
  ok: 'Funciona, pero hay algo mejor',
  bad: 'Esa te traería problemas',
};

interface CardProps {
  challenge: Challenge;
  /** Resultado guardado antes, para mostrar la medalla. */
  previous?: Verdict;
  label?: string;
  onAnswer: (verdict: Verdict) => void;
  /** Texto del botón para continuar tras responder; si falta, no se muestra. */
  continueLabel?: string;
  onContinue?: () => void;
}

export function ChallengeCard({ challenge, previous, label, onAnswer, continueLabel, onContinue }: CardProps) {
  const order = useMemo(() => shuffled(challenge.options.map((_, index) => index)), [challenge]);
  const [picked, setPicked] = useState<number | null>(null);
  const chosen = picked === null ? null : challenge.options[picked];
  const best = challenge.options.find(option => option.verdict === 'best');

  useEffect(() => () => stopSpeaking(), []);

  const choose = (index: number) => {
    if (picked !== null) return;
    stopSpeaking();
    setPicked(index);
    onAnswer(challenge.options[index].verdict);
  };

  const listen = () => {
    stopSpeaking();
    speak(`${challenge.title}. ${challenge.situation}`, { rate: 1, voiceName: savedVoiceName(), onEnd: () => undefined });
  };

  return (
    <article className="xr-card" aria-label={`Reto: ${challenge.title}`}>
      <header>
        {label && <small>{label}</small>}
        <h3>{challenge.title}{previous === 'best' && <span className="xr-medal" title="Ya lo acertaste"><Icon name="medal" size={16} /></span>}</h3>
        <p>{challenge.situation}</p>
        {canSpeak() && (
          <button type="button" className="xr-ghost" onClick={listen}><Icon name="sound" size={16} /> Escuchar el caso</button>
        )}
      </header>
      <div className="xr-options" role="group" aria-label="¿Qué harías?">
        {order.map(index => {
          const option = challenge.options[index];
          const state = picked === null ? '' : picked === index ? ` is-${option.verdict} is-picked` : option.verdict === 'best' ? ' is-best' : '';
          return (
            <button key={option.text} type="button" className={`xr-option${state}`} disabled={picked !== null} onClick={() => choose(index)}>
              <span>{option.text}</span>
            </button>
          );
        })}
      </div>
      {chosen && (
        <div className={`xr-result is-${chosen.verdict}`} role="status">
          <strong>{VERDICT_TEXT[chosen.verdict]}</strong>
          <p>{chosen.feedback}</p>
          {chosen.verdict !== 'best' && best && <p><b>Lo mejor era:</b> {best.text}. {best.feedback}</p>}
          {onContinue && <button type="button" className="training-primary" onClick={onContinue}>{continueLabel ?? 'Seguir'}</button>}
        </div>
      )}
    </article>
  );
}

/* ------------------------------------------- Retos dentro de un módulo */

export function ModuleChallenges({ moduleId, extras, onExtras }: { moduleId: string; extras: Extras; onExtras: (next: Extras) => void }) {
  const list = scenariosFor(moduleId);
  const [index, setIndex] = useState(0);
  const [round, setRound] = useState(0);
  const [latest, setLatest] = useState(extras);
  useEffect(() => setLatest(extras), [extras]);
  if (list.length === 0) return null;

  const solved = list.filter(item => extras.challenges[item.id] === 'best').length;
  const current = list[Math.min(index, list.length - 1)];
  const last = index >= list.length - 1;

  return (
    <section className="xr-section" aria-label="Retos de la vida real">
      <div className="xr-section__head">
        <h2>Retos de la vida real</h2>
        <span>{solved} de {list.length} acertados</span>
      </div>
      <p>Casos que pasan de verdad. Elige qué harías: si te equivocas, te explicamos por qué sin ningún costo.</p>
      <ChallengeCard
        key={`${current.id}-${round}`}
        challenge={current}
        previous={extras.challenges[current.id]}
        label={`Reto ${Math.min(index, list.length - 1) + 1} de ${list.length}`}
        onAnswer={verdict => {
          const next = applyAnswer(latest, current.id, verdict);
          setLatest(next);
          onExtras(next);
        }}
        continueLabel={last ? 'Volver a empezar' : 'Siguiente reto'}
        onContinue={() => {
          setIndex(last ? 0 : index + 1);
          setRound(value => value + 1);
        }}
      />
    </section>
  );
}

/* ------------------------------------------------- Repaso de errores */

/** Todo lo que conviene repasar: preguntas falladas y retos que no salieron perfectos. */
export function reviewQueue(extras: Extras, audience: Audience, limit = 8): string[] {
  const modules = new Set(modulesFor(audience).map(module => module.id));
  const missed = extras.missed.filter(id => modules.has(id.split('#')[0])).map(id => `q:${id}`);
  const failed = SCENARIOS
    .filter(item => modules.has(item.moduleId))
    .filter(item => extras.challenges[item.id] !== undefined && extras.challenges[item.id] !== 'best')
    .map(item => item.id);
  return [...missed, ...failed].slice(0, limit);
}

export function ReviewSession({ audience, extras, onExtras, onClose }: {
  audience: Audience; extras: Extras; onExtras: (next: Extras) => void; onClose: () => void;
}) {
  const [queue] = useState(() => shuffled(reviewQueue(extras, audience)));
  const [position, setPosition] = useState(0);
  const [fixed, setFixed] = useState(0);
  const [latest, setLatest] = useState(extras);
  const challenge = position < queue.length ? challengeById(queue[position]) : undefined;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="xr-overlay" role="dialog" aria-modal="true" aria-label="Repaso de errores">
      <div className="xr-sheet">
        <header className="xr-sheet__head">
          <div><strong>Repaso de errores</strong><small>{queue.length === 0 ? 'Nada pendiente' : `${Math.min(position + 1, queue.length)} de ${queue.length}`}</small></div>
          <button type="button" className="xr-icon" onClick={onClose} aria-label="Cerrar"><Icon name="close" /></button>
        </header>
        {challenge ? (
          <ChallengeCard
            key={challenge.id}
            challenge={challenge}
            onAnswer={verdict => {
              const next = applyAnswer(latest, challenge.id, verdict);
              setLatest(next);
              onExtras(next);
              if (verdict === 'best') setFixed(value => value + 1);
            }}
            continueLabel={position >= queue.length - 1 ? 'Ver resultado' : 'Siguiente'}
            onContinue={() => setPosition(value => value + 1)}
          />
        ) : (
          <div className="xr-done" role="status">
            <span className="xr-done__badge"><Icon name="check" size={40} /></span>
            <h2>{queue.length === 0 ? '¡Estás al día!' : 'Repaso terminado'}</h2>
            <p>
              {queue.length === 0
                ? 'No tienes preguntas falladas ni retos por mejorar. Sigue con el próximo módulo.'
                : `Corregiste ${fixed} de ${queue.length}. Lo que falló seguirá apareciendo aquí hasta que lo aciertes.`}
            </p>
            <button type="button" className="training-primary" onClick={onClose}>Listo</button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/* ----------------------------------------------- Logros y certificado */

const WEEK = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];

function weekDots(days: string[], now: Date) {
  const set = new Set(days);
  return Array.from({ length: 7 }, (_, back) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - back));
    return { key: dayKey(day), letter: WEEK[day.getDay()], on: set.has(dayKey(day)), today: back === 6 };
  });
}

export function ProgressPanel({ audience, progress, extras, onExtras, phone }: {
  audience: Audience; progress: TrainingProgress; extras: Extras; onExtras: (next: Extras) => void; phone: boolean;
}) {
  const [reviewing, setReviewing] = useState(false);
  const [certificate, setCertificate] = useState(false);
  const sims = loadSimProgress();
  const now = new Date();
  const xp = computeXp(progress, sims, extras);
  const level = levelFor(xp);
  const streak = currentStreak(extras.days, now);
  const badges = computeBadges({ audience, progress, sims, extras, now });
  const earned = badges.filter(badge => badge.earned).length;
  const pending = reviewQueue(extras, audience, 99).length;
  const ids = modulesFor(audience).map(module => module.id);
  const left = ids.filter(id => !isModuleDone(progress, id)).length;
  const ready = canCertify(audience, progress);

  return (
    <section className="xr-panel" aria-label="Tus logros">
      <div className="xr-level">
        <span className="xr-level__icon"><Icon name="trophy" size={26} /></span>
        <div>
          <strong>{level.name}</strong>
          <small>{xp} puntos{level.next ? ` · faltan ${level.toNext} para ${level.next}` : ' · nivel máximo'}</small>
          <span className="xr-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level.percent}><i style={{ width: `${level.percent}%` }} /></span>
        </div>
      </div>

      <div className="xr-streak">
        <span className={`xr-streak__flame${streak > 0 ? ' is-on' : ''}`}><Icon name="flame" size={22} /></span>
        <div>
          <strong>{streak > 0 ? `${streak} ${streak === 1 ? 'día' : 'días'} seguidos` : 'Empieza tu racha hoy'}</strong>
          <small>{extras.days.includes(dayKey(now)) ? 'Hoy ya practicaste.' : 'Practica un poco hoy para no perderla.'}</small>
        </div>
        <ol className="xr-week" aria-label="Últimos 7 días">
          {weekDots(extras.days, now).map(day => (
            <li key={day.key} className={`${day.on ? 'is-on' : ''}${day.today ? ' is-today' : ''}`}><span>{day.letter}</span></li>
          ))}
        </ol>
      </div>

      <div className="xr-badges-head"><strong>Insignias</strong><small>{earned} de {badges.length}</small></div>
      <ul className="xr-badges">
        {badges.map(badge => (
          <li key={badge.id} className={badge.earned ? 'is-earned' : ''}>
            <span><Icon name={badge.earned ? 'medal' : 'lock'} size={20} /></span>
            <div><strong>{badge.title}</strong><small>{badge.detail}</small></div>
          </li>
        ))}
      </ul>

      <div className="xr-actions">
        <button type="button" className="training-secondary" onClick={() => setReviewing(true)}>
          <Icon name="repeat" size={16} /> Repasar mis errores{pending > 0 ? ` (${pending})` : ''}
        </button>
        <button type="button" className="training-primary" disabled={!ready} onClick={() => setCertificate(true)}>
          <Icon name="cap" size={16} /> {ready ? 'Ver mi certificado' : `Certificado: faltan ${left} ${left === 1 ? 'módulo' : 'módulos'}`}
        </button>
      </div>

      {reviewing && <ReviewSession audience={audience} extras={extras} onExtras={onExtras} onClose={() => setReviewing(false)} />}
      {certificate && <Certificate audience={audience} progress={progress} extras={extras} onExtras={onExtras} canPrint={!phone} onClose={() => setCertificate(false)} />}
    </section>
  );
}

function Certificate({ audience, progress, extras, onExtras, canPrint, onClose }: {
  audience: Audience; progress: TrainingProgress; extras: Extras; onExtras: (next: Extras) => void; canPrint: boolean; onClose: () => void;
}) {
  const modules = modulesFor(audience);
  const scores = modules.map(module => progress[module.id]?.score ?? 0);
  const average = Math.round(scores.reduce((sum, value) => sum + value, 0) / Math.max(scores.length, 1));
  const minutes = modules.reduce((sum, module) => sum + module.minutes, 0);
  const level = levelFor(computeXp(progress, loadSimProgress(), extras));
  const date = new Date().toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });

  useEffect(() => {
    document.body.classList.add('xr-printing');
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('xr-printing');
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return createPortal(
    <div className="xr-overlay xr-overlay--cert" role="dialog" aria-modal="true" aria-label="Certificado">
      <div className="xr-noprint xr-cert-tools">
        <label>
          Nombre en el certificado
          <input
            type="text"
            value={extras.name}
            maxLength={60}
            placeholder="Escribe tu nombre completo"
            onChange={event => onExtras({ ...extras, name: event.target.value })}
          />
        </label>
        {canPrint && <button type="button" className="training-primary" onClick={() => window.print()}><Icon name="print" size={16} /> Imprimir o guardar PDF</button>}
        <button type="button" className="training-secondary" onClick={onClose}>Cerrar</button>
      </div>
      <div className="xr-cert">
        <span className="xr-cert__seal"><Icon name="medal" size={44} /></span>
        <small>CashFlow POS</small>
        <h2>Certificado de capacitación</h2>
        <p>Se certifica que</p>
        <strong className="xr-cert__name">{extras.name.trim() || 'Escribe tu nombre'}</strong>
        <p>
          completó la capacitación {audience === 'pc' ? 'del programa en el computador' : 'de la app del vendedor en el celular'},
          con {modules.length} módulos aprobados, un promedio de {average} % en las evaluaciones
          y el nivel <b>{level.name}</b>.
        </p>
        <ul>
          {modules.map(module => <li key={module.id}>{module.title}</li>)}
        </ul>
        <footer><span>{date}</span><span>{minutes} min de formación</span></footer>
      </div>
    </div>,
    document.body,
  );
}

/* ----------------------------------------------------- Buscador de ayuda */

const KIND_LABEL = { lesson: 'Lección', term: 'Glosario', challenge: 'Reto' } as const;

export function HelpSearch({ audience, onPick, footer }: { audience: Audience; onPick: (result: HelpResult) => void; footer?: ReactNode }) {
  const [query, setQuery] = useState('');
  const results = useMemo(() => searchHelp(query, audience), [query, audience]);
  const searching = query.trim().length > 1;

  return (
    <div className="xr-help">
      <label className="xr-help__box">
        <Icon name="search" size={18} />
        <input
          type="search"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="¿Cómo hago…? Prueba: anular, arqueo, ruta"
          aria-label="Buscar ayuda"
        />
      </label>
      {searching && (
        results.length === 0 ? (
          <p className="xr-help__empty" role="status">No encontré nada con «{query.trim()}». Prueba con otra palabra.</p>
        ) : (
          <ul className="xr-help__list" aria-label="Resultados">
            {results.map(result => (
              <li key={`${result.kind}-${result.moduleId ?? ''}-${result.title}`}>
                <button type="button" onClick={() => { onPick(result); setQuery(''); }}>
                  <span className={`xr-tag xr-tag--${result.kind}`}>{KIND_LABEL[result.kind]}</span>
                  <strong>{result.title}</strong>
                  <small>{result.snippet}</small>
                  {result.moduleTitle && <em>{result.moduleTitle}</em>}
                </button>
              </li>
            ))}
          </ul>
        )
      )}
      {footer}
    </div>
  );
}
