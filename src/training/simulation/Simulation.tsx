import { useCallback, useEffect, useRef, useState } from 'react';
import { canSpeak, speak, stopSpeaking } from '../narration';
import {
  readTimeMs, stateAt, stateDuring,
  type SimElement, type SimState, type Simulation,
} from './engine';
import { Icon } from '../icons';

export type SimMode = 'watch' | 'try';

interface Props {
  sim: Simulation;
  initialMode: SimMode;
  rate: number;
  voiceName: string | null;
  onFinish: (mode: SimMode) => void;
  onClose: () => void;
}

const INLINE: SimElement['kind'][] = ['chip', 'nav', 'tile'];
const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/** Agrupa chips, pestañas y tarjetas consecutivas para que se dibujen en fila. */
function groupElements(elements: SimElement[]): SimElement[][] {
  const groups: SimElement[][] = [];
  for (const element of elements) {
    const last = groups[groups.length - 1];
    if (last && INLINE.includes(element.kind) && last[0].kind === element.kind) last.push(element);
    else groups.push([element]);
  }
  return groups;
}

export function SimulationPlayer({ sim, initialMode, rate, voiceName, onFinish, onClose }: Props) {
  const [mode, setMode] = useState<SimMode>(initialMode);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(initialMode === 'watch');
  const [voiceOn, setVoiceOn] = useState(() => canSpeak());
  const [acting, setActing] = useState(false);
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const finishedRef = useRef(false);

  const total = sim.steps.length;
  const finished = index >= total;
  const step = sim.steps[index] ?? null;
  const state: SimState = finished
    ? stateAt(sim, total)
    : acting ? stateDuring(sim, index) : stateAt(sim, index);

  const restart = useCallback((nextMode: SimMode) => {
    stopSpeaking();
    finishedRef.current = false;
    setMode(nextMode);
    setIndex(0);
    setActing(false);
    setTyped('');
    setWrong(null);
    setPlaying(nextMode === 'watch');
  }, []);

  /* Avisar una sola vez cuando se termina. */
  useEffect(() => {
    if (finished && !finishedRef.current) {
      finishedRef.current = true;
      onFinish(mode);
    }
  }, [finished, mode, onFinish]);

  /* El cursor se coloca sobre el elemento del paso. */
  const stepScreen = step?.screen;
  const stepTarget = step?.target;
  useEffect(() => {
    const container = screenRef.current;
    if (!container || !stepTarget) {
      setCursor(null);
      return undefined;
    }
    const frame = requestAnimationFrame(() => {
      const element = container.querySelector<HTMLElement>(`[data-sim-id="${stepTarget}"]`);
      if (!element) return;
      const box = container.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      setCursor({ x: rect.left - box.left + rect.width * 0.62, y: rect.top - box.top + rect.height * 0.62 });
    });
    return () => cancelAnimationFrame(frame);
  }, [index, stepScreen, stepTarget, mode]);

  /* Modo "Mírame": el cursor actúa, la voz explica, y al terminar ambos pasa al siguiente. */
  useEffect(() => {
    if (mode !== 'watch' || !playing || !step) return undefined;
    let cancelled = false;
    const timers: number[] = [];
    const later = (action: () => void, ms: number) => {
      timers.push(window.setTimeout(() => { if (!cancelled) action(); }, ms));
    };
    let speechDone = false;
    let actionDone = false;
    let advanced = false;
    const tryAdvance = () => {
      if (advanced || !speechDone || !actionDone) return;
      advanced = true;
      later(() => { setActing(false); setTyped(''); setIndex(current => current + 1); }, 500);
    };

    setActing(false);
    setTyped('');
    later(() => {
      setActing(true);
      const text = step.type ?? '';
      if (!text || prefersReducedMotion()) {
        setTyped(text);
        later(() => { actionDone = true; tryAdvance(); }, 600);
        return;
      }
      let shown = 0;
      const typeNext = () => {
        shown += 1;
        setTyped(text.slice(0, shown));
        if (shown < text.length) later(typeNext, 70);
        else later(() => { actionDone = true; tryAdvance(); }, 400);
      };
      typeNext();
    }, 1000);

    const readTime = readTimeMs(step.say);
    if (voiceOn && canSpeak()) {
      speak(step.say, {
        rate, voiceName,
        onEnd: () => { if (!cancelled) { speechDone = true; tryAdvance(); } },
      });
      // Por si el motor de voz nunca avisa que terminó.
      later(() => { speechDone = true; tryAdvance(); }, readTime * 3 + 3000);
    } else {
      later(() => { speechDone = true; tryAdvance(); }, readTime);
    }
    return () => {
      cancelled = true;
      timers.forEach(timer => window.clearTimeout(timer));
      stopSpeaking();
    };
  }, [mode, playing, index, step, voiceOn, rate, voiceName]);

  /* Modo "Hazlo tú": se lee la instrucción y se espera el toque correcto. */
  useEffect(() => {
    if (mode !== 'try' || !step) return undefined;
    setActing(false);
    setTyped('');
    setWrong(null);
    if (voiceOn && canSpeak()) speak(step.say, { rate, voiceName, onEnd: () => undefined });
    return () => stopSpeaking();
  }, [mode, index, step, voiceOn, rate, voiceName]);

  useEffect(() => () => stopSpeaking(), []);

  const pick = (id: string) => {
    if (mode !== 'try' || !step || acting) return;
    if (id !== step.target) {
      setWrong(id);
      window.setTimeout(() => setWrong(current => (current === id ? null : current)), 700);
      return;
    }
    stopSpeaking();
    setActing(true);
    setTyped(step.type ?? '');
    window.setTimeout(() => { setActing(false); setTyped(''); setIndex(current => current + 1); }, 650);
  };

  const go = (delta: number) => {
    stopSpeaking();
    setActing(false);
    setTyped('');
    finishedRef.current = false;
    setIndex(current => Math.min(Math.max(current + delta, 0), total));
  };

  const valueOf = (element: SimElement): string | undefined =>
    acting && step?.target === element.id && step.type !== undefined ? typed : state.values[element.id];

  return (
    <section className="sim" aria-label={`Simulación: ${sim.title}`}>
      <header className="sim__head">
        <div>
          <h3>{sim.title}</h3>
          <p>{mode === 'watch' ? 'Mírame: el cursor hace los pasos y una voz los explica.' : 'Hazlo tú: toca lo que se resalta.'}</p>
        </div>
        <button type="button" className="training-secondary" onClick={() => { stopSpeaking(); onClose(); }}>Cerrar</button>
      </header>

      <div className="sim__modes" role="group" aria-label="Modo">
        <button type="button" aria-pressed={mode === 'watch'} onClick={() => restart('watch')}><Icon name="eye" size={16} /> Mírame</button>
        <button type="button" aria-pressed={mode === 'try'} onClick={() => restart('try')}><Icon name="hand" size={16} /> Hazlo tú</button>
      </div>

      <div className={`sim-frame sim-frame--${sim.frame}`}>
        <div className="sim-frame__bar" aria-hidden="true">
          <span /><span /><span />
          <b>{state.screen.title}</b>
        </div>
        <div className="sim-screen" ref={screenRef} aria-hidden={mode === 'watch'}>
          {groupElements(state.screen.elements.filter(element => state.visible.has(element.id))).map(group => (
            <div key={group[0].id} className={group.length > 1 || INLINE.includes(group[0].kind) ? `sim-group sim-group--${group[0].kind}` : 'sim-single'}>
              {group.map(element => {
                const isTarget = step?.target === element.id && !finished;
                const classes = [
                  'sim-el', `sim-el--${element.kind}`,
                  element.primary ? 'is-primary' : '',
                  isTarget ? 'is-target' : '',
                  state.done.has(element.id) ? 'is-done' : '',
                  wrong === element.id ? 'is-wrong' : '',
                ].filter(Boolean).join(' ');
                const interactive = mode === 'try' && element.kind !== 'text';
                const value = valueOf(element);
                return (
                  <div
                    key={element.id}
                    data-sim-id={element.id}
                    className={classes}
                    role={interactive ? 'button' : undefined}
                    tabIndex={interactive ? 0 : undefined}
                    onClick={interactive ? () => pick(element.id) : undefined}
                    onKeyDown={interactive ? event => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        pick(element.id);
                      }
                    } : undefined}
                  >
                    {element.kind === 'tile' ? (
                      <>
                        <small>{element.label}</small>
                        <strong>{value ?? ''}</strong>
                      </>
                    ) : element.kind === 'field' ? (
                      <>
                        <small>{element.label}</small>
                        <span className="sim-input">
                          {value ? <>{value}{acting && isTarget && mode === 'watch' ? <i className="sim-caret" /> : null}</> : <em>{element.sub}</em>}
                        </span>
                      </>
                    ) : element.kind === 'row' ? (
                      <>
                        <strong>{element.label}</strong>
                        {(value ?? element.sub) && <small>{value ?? element.sub}</small>}
                      </>
                    ) : (
                      <span>{element.label}</span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

          {mode === 'watch' && cursor && !finished && (
            <span
              className={`sim-cursor ${acting ? 'is-click' : ''}`}
              style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}
              aria-hidden="true"
            />
          )}
        </div>
      </div>

      {!finished && step && (
        <p className="sim-caption" role="status" aria-live="polite">
          <span className="sim-caption__count">Paso {index + 1} de {total}</span>
          {step.say}
        </p>
      )}

      {finished && (
        <div className="sim-done" role="status">
          <strong>{mode === 'watch' ? '¡Así se hace!' : '¡Lo lograste!'}</strong>
          <p>{mode === 'watch' ? 'Ahora inténtalo tú para que se te quede.' : 'Ya sabes hacerlo. Repítelo en la pantalla real.'}</p>
          <div className="training-practice__actions">
            <button type="button" className="training-primary" onClick={() => restart(mode === 'watch' ? 'try' : 'watch')}>
              {mode === 'watch' ? 'Hazlo tú' : 'Verlo otra vez'}
            </button>
            <button type="button" className="training-secondary" onClick={() => restart(mode)}>Repetir</button>
          </div>
        </div>
      )}

      <div className="sim__controls">
        <button type="button" onClick={() => go(-1)} disabled={index === 0} aria-label="Paso anterior"><Icon name="prev" size={16} /></button>
        {mode === 'watch' && !finished && (
          <button type="button" onClick={() => setPlaying(current => !current)} aria-label={playing ? 'Pausar' : 'Reanudar'}>
            <Icon name={playing ? 'pause' : 'play'} size={16} />
          </button>
        )}
        <button type="button" onClick={() => go(1)} disabled={finished} aria-label="Paso siguiente"><Icon name="next" size={16} /></button>
        {canSpeak() && (
          <button type="button" aria-pressed={voiceOn} onClick={() => { stopSpeaking(); setVoiceOn(current => !current); }}>
            <Icon name={voiceOn ? 'sound' : 'mute'} size={16} /> {voiceOn ? 'Voz' : 'Sin voz'}
          </button>
        )}
        <span className="sim__dots" aria-hidden="true">
          {sim.steps.map((item, dot) => <i key={`${item.target}-${dot}`} className={dot < index ? 'is-past' : dot === index ? 'is-now' : ''} />)}
        </span>
      </div>
    </section>
  );
}
