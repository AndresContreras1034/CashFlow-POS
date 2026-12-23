import { readStored, writeStored } from './mobileStorage';
import { getBatterySaver } from './accessibility';

/**
 * Sonido y vibración al terminar una acción. Tonos cortos con WebAudio (sin archivos de audio).
 * Solo se dispara desde una acción del usuario (política de autoplay) y nunca repite en bucle.
 */
export const FEEDBACK_SOUND_KEY = 'cashflow.mobile.feedbackSound';
const CHANGE_EVENT = 'cashflow:feedback-sound';

export type FeedbackKind = 'success' | 'error';

/** Por defecto activado: solo un `false` guardado lo silencia. */
export const getFeedbackSound = (): boolean => readStored<boolean>(FEEDBACK_SOUND_KEY) !== false;

export function setFeedbackSound(enabled: boolean): void {
  writeStored(FEEDBACK_SOUND_KEY, enabled);
  globalThis.dispatchEvent?.(new Event(CHANGE_EVENT));
}

export function subscribeFeedbackSound(listener: () => void): () => void {
  globalThis.addEventListener?.(CHANGE_EVENT, listener);
  globalThis.addEventListener?.('storage', listener);
  return () => {
    globalThis.removeEventListener?.(CHANGE_EVENT, listener);
    globalThis.removeEventListener?.('storage', listener);
  };
}

type AudioCtor = new () => AudioContext;
let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  try {
    if (context && context.state !== 'closed') return context;
    const g = globalThis as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
    const Ctor = g.AudioContext ?? g.webkitAudioContext;
    context = Ctor ? new Ctor() : null;
  } catch {
    context = null;
  }
  return context;
}

/** Llamar en el mismo toque del usuario: el navegador solo deja sonar un audio despertado por un gesto. */
export function primeFeedback(): void {
  if (!getFeedbackSound()) return;
  try {
    const ctx = audioContext();
    if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
  } catch {
    // Sin audio la acción sigue igual.
  }
}

/** Notas de cada tono: [frecuencia Hz, inicio s, duración s]. Éxito: dos notas suaves y ascendentes; error: dos graves y secas. */
export const TONES: Record<FeedbackKind, { type: OscillatorType; volume: number; notes: [number, number, number][] }> = {
  success: { type: 'sine', volume: 0.08, notes: [[660, 0, 0.09], [880, 0.1, 0.14]] },
  error: { type: 'triangle', volume: 0.12, notes: [[220, 0, 0.14], [165, 0.17, 0.2]] },
};
const VIBRATION: Record<FeedbackKind, number[]> = { success: [30], error: [70, 50, 70] };

/** Suena y vibra una sola vez. Nunca lanza: sin WebAudio o sin `vibrate` simplemente no hace nada. */
export function playFeedback(kind: FeedbackKind): void {
  if (!getFeedbackSound()) return;
  // Ahorro de batería: el aviso de «listo» queda mudo (el visible sigue); los errores sí suenan.
  if (kind === 'success' && getBatterySaver()) return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(VIBRATION[kind]);
  } catch {
    // Vibrar es un extra.
  }
  try {
    const ctx = audioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const tone = TONES[kind];
    const base = ctx.currentTime;
    for (const [frequency, start, length] of tone.notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = tone.type;
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, base + start);
      gain.gain.exponentialRampToValueAtTime(tone.volume, base + start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, base + start + length);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(base + start);
      osc.stop(base + start + length + 0.02);
    }
  } catch {
    // Sin audio la acción sigue igual.
  }
}
