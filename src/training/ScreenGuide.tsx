import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { SHOT_HEIGHT, SHOT_WIDTH, hits, shotUrl, type GuideStep } from './guides';
import { Icon } from './icons';
import { canSpeak, speak, stopSpeaking } from './narration';

export type GuideMode = 'watch' | 'try';

interface Props {
  title: string;
  steps: GuideStep[];
  initialMode: GuideMode;
  onFinish: (mode: GuideMode) => void;
  onClose: () => void;
}

const percent = (value: number, total: number) => `${(value / total) * 100}%`;
/** Tiempo para leer el texto sin prisa. */
const stepMs = (text: string) => Math.max(3800, text.length * 75);

export function ScreenGuide({ title, steps, initialMode, onFinish, onClose }: Props) {
  const [mode, setMode] = useState<GuideMode>(initialMode);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [voice, setVoice] = useState(canSpeak());
  const [misses, setMisses] = useState(0);
  const [firstTry, setFirstTry] = useState(0);
  const [tap, setTap] = useState<{ x: number; y: number; ok: boolean; id: number } | null>(null);
  const [locked, setLocked] = useState(false);
  const reported = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  const finished = index >= steps.length;
  const step = steps[Math.min(index, steps.length - 1)];

  const goTo = useCallback((next: number) => {
    window.clearTimeout(timer.current);
    stopSpeaking();
    setMisses(0);
    setTap(null);
    setLocked(false);
    setIndex(Math.min(Math.max(next, 0), steps.length));
  }, [steps.length]);

  const restart = (next: GuideMode) => {
    reported.current = false;
    setMode(next);
    setFirstTry(0);
    setPlaying(true);
    goTo(0);
  };

  useEffect(() => {
    if (finished && !reported.current) {
      reported.current = true;
      onFinish(mode);
    }
  }, [finished, mode, onFinish]);

  useEffect(() => {
    if (finished) return undefined;
    const line = mode === 'watch' ? `${step.title}. ${step.text}` : step.task;
    if (voice && playing) speak(line, { rate: 1, voiceName: null, onEnd: () => undefined });
    return () => stopSpeaking();
  }, [index, mode, voice, playing, finished, step]);

  useEffect(() => () => {
    window.clearTimeout(timer.current);
    stopSpeaking();
  }, []);

  /* Bloquea el desplazamiento de la app mientras el recorrido ocupa la pantalla. */
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  const touch = (event: MouseEvent<HTMLDivElement>) => {
    if (finished) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * SHOT_WIDTH;
    const y = ((event.clientY - box.top) / box.height) * SHOT_HEIGHT;
    if (mode === 'watch') {
      goTo(x < SHOT_WIDTH / 3 ? index - 1 : index + 1);
      return;
    }
    if (locked) return;
    const ok = hits(step.spot, x, y);
    setTap({ x, y, ok, id: Date.now() });
    if (!ok) {
      setMisses(count => count + 1);
      navigator.vibrate?.(60);
      return;
    }
    if (misses === 0) setFirstTry(count => count + 1);
    setLocked(true);
    stopSpeaking();
    timer.current = window.setTimeout(() => goTo(index + 1), 850);
  };

  const [left, top, width, height] = step.spot;
  const centerX = percent(left + width / 2, SHOT_WIDTH);
  const centerY = percent(top + height / 2, SHOT_HEIGHT);
  const zoom = mode === 'watch' && height < 140 ? 1.05 : 1;
  const revealed = mode === 'watch' || locked || misses >= 2;
  const score = steps.length ? Math.round((firstTry / steps.length) * 100) : 0;

  return createPortal(
    <div className="guide" role="dialog" aria-modal="true" aria-label={title}>
      <header className="guide__top">
        <div className="guide__segments" aria-hidden="true">
          {steps.map((item, segment) => (
            <i key={`${item.shot}-${segment}`} className={segment < index ? 'is-past' : ''}>
              {segment === index && mode === 'watch' && (
                <b
                  key={`${index}-${mode}`}
                  style={{ animationDuration: `${stepMs(item.text)}ms`, animationPlayState: playing ? 'running' : 'paused' }}
                  onAnimationEnd={() => goTo(index + 1)}
                />
              )}
            </i>
          ))}
        </div>
        <div className="guide__bar">
          <div>
            <strong>{title}</strong>
            <span>{mode === 'watch' ? 'Recorrido' : 'Práctica'}{finished ? '' : ` · paso ${index + 1} de ${steps.length}`}</span>
          </div>
          {canSpeak() && (
            <button type="button" onClick={() => setVoice(current => !current)} aria-pressed={voice} aria-label={voice ? 'Silenciar la voz' : 'Activar la voz'}>
              <Icon name={voice ? 'sound' : 'mute'} />
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Cerrar"><Icon name="close" /></button>
        </div>
      </header>

      {finished ? (
        <div className="guide__end" role="status">
          <span className="guide__badge"><Icon name="check" size={44} /></span>
          <h2>{mode === 'watch' ? 'Recorrido completo' : score === 100 ? 'Sin un solo error' : 'Práctica terminada'}</h2>
          <p>
            {mode === 'watch'
              ? 'Ahora hazlo tú: tocar es la mejor forma de recordarlo.'
              : `Acertaste al primer intento ${firstTry} de ${steps.length} pasos.`}
          </p>
          {mode === 'try' && (
            <span className="guide__score" aria-hidden="true"><i style={{ width: `${score}%` }} /></span>
          )}
          <button type="button" className="guide__primary" onClick={() => restart('try')}>
            <Icon name="hand" /> {mode === 'watch' ? 'Practicar' : 'Practicar otra vez'}
          </button>
          <button type="button" className="guide__ghost" onClick={() => restart('watch')}>Ver el recorrido</button>
          <button type="button" className="guide__ghost" onClick={onClose}>Volver al módulo</button>
        </div>
      ) : (
        <>
          <div className="guide__stage">
            <div className="guide__phone">
              <div
                className="guide__canvas"
                style={{ transformOrigin: `${centerX} ${centerY}`, transform: `scale(${zoom})` }}
                onClick={touch}
              >
                <img src={shotUrl(step.shot)} alt={`Pantalla de la app: ${step.title}`} draggable={false} />
                {revealed && (
                  <span
                    className={`guide__spot${locked ? ' is-ok' : ''}`}
                    style={{
                      left: percent(left, SHOT_WIDTH), top: percent(top, SHOT_HEIGHT),
                      width: percent(width, SHOT_WIDTH), height: percent(height, SHOT_HEIGHT),
                    }}
                  />
                )}
                {mode === 'watch' && <span className="guide__finger" style={{ left: centerX, top: centerY }} />}
                {tap && (
                  <span
                    key={tap.id}
                    className={`guide__ripple${tap.ok ? ' is-ok' : ' is-bad'}`}
                    style={{ left: percent(tap.x, SHOT_WIDTH), top: percent(tap.y, SHOT_HEIGHT) }}
                  />
                )}
              </div>
            </div>
          </div>

          <footer className="guide__card" aria-live="polite">
            <h3>{mode === 'watch' ? step.title : locked ? 'Correcto' : step.task}</h3>
            <p>
              {mode === 'watch' || locked
                ? step.text
                : misses === 0 ? 'Toca en la pantalla de arriba.'
                  : misses === 1 ? 'Ahí no es. Inténtalo otra vez.' : 'Te lo marcamos: toca la zona resaltada.'}
            </p>
            <div className="guide__controls">
              <button type="button" onClick={() => goTo(index - 1)} disabled={index === 0} aria-label="Paso anterior"><Icon name="prev" /></button>
              {mode === 'watch' ? (
                <button type="button" className="guide__play" onClick={() => setPlaying(current => !current)} aria-label={playing ? 'Pausar' : 'Reanudar'}>
                  <Icon name={playing ? 'pause' : 'play'} size={24} />
                </button>
              ) : (
                <button type="button" className="guide__hint" onClick={() => setMisses(2)}>
                  <Icon name="bulb" /> Pista
                </button>
              )}
              <button type="button" onClick={() => goTo(index + 1)} aria-label="Paso siguiente"><Icon name="next" /></button>
            </div>
          </footer>
        </>
      )}
    </div>,
    document.body,
  );
}
