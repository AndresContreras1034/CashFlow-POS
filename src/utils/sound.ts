/**
 * Sonidos de confirmación: tonos CORTOS con WebAudio (sin archivos).
 * Solo suenan por una acción del usuario (se llaman al terminar una acción que él pulsó)
 * y nunca en bucle: cada llamada es un único tono de menos de medio segundo.
 * La preferencia se guarda como el tamaño de letra (utils/typography.ts).
 */
export const SOUND_STORAGE_KEY = 'cashflow-pos-sounds';
export type SoundKind = 'success' | 'error';

const read = (): string | null => {
  try {
    return localStorage.getItem(SOUND_STORAGE_KEY);
  } catch {
    return null;
  }
};

/** Por defecto activados; solo el valor «off» los silencia. */
export const loadSoundsEnabled = (): boolean => read() !== 'off';

export const saveSoundsEnabled = (enabled: boolean): void => {
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    /* almacenamiento no disponible: el ajuste vale solo para esta sesión */
  }
};

/** Notas: éxito = dos notas ascendentes suaves; error = una nota grave y áspera, más larga. */
export const TONES: Record<SoundKind, { freq: number; start: number; dur: number; type: OscillatorType; gain: number }[]> = {
  success: [
    { freq: 660, start: 0, dur: 0.09, type: 'sine', gain: 0.08 },
    { freq: 880, start: 0.09, dur: 0.14, type: 'sine', gain: 0.08 },
  ],
  error: [
    { freq: 220, start: 0, dur: 0.12, type: 'triangle', gain: 0.1 },
    { freq: 165, start: 0.14, dur: 0.2, type: 'triangle', gain: 0.1 },
  ],
};

type AudioCtor = new () => AudioContext;
let context: AudioContext | null = null;
let lastPlayedAt = 0;

const getContext = (): AudioContext | null => {
  if (context) return context;
  const g = globalThis as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  try {
    context = new Ctor();
  } catch {
    context = null;
  }
  return context;
};

/** Reproduce un tono corto. Nunca lanza: sin WebAudio o silenciado no hace nada. Devuelve si sonó. */
export const playSound = (kind: SoundKind): boolean => {
  if (!loadSoundsEnabled()) return false;
  try {
    const ctx = getContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    for (const tone of TONES[kind]) {
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = tone.type;
      osc.frequency.value = tone.freq;
      const t0 = now + tone.start;
      // Entrada y salida suaves para evitar chasquidos.
      amp.gain.setValueAtTime(0.0001, t0);
      amp.gain.exponentialRampToValueAtTime(tone.gain, t0 + 0.015);
      amp.gain.exponentialRampToValueAtTime(0.0001, t0 + tone.dur);
      osc.connect(amp);
      amp.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + tone.dur + 0.02);
    }
    lastPlayedAt = Date.now();
    return true;
  } catch {
    return false;
  }
};

export const TOAST_SOUND_DEDUPE_MS = 800;

/**
 * Sonido para un aviso (toast) de éxito/error: así toda acción que ya avisa por toast también suena.
 * Si el botón (ActionButton) acaba de sonar, no se repite. Avisos «info»/«warning» no suenan.
 */
export const playToastSound = (type: string): boolean => {
  if (type !== 'success' && type !== 'error') return false;
  if (Date.now() - lastPlayedAt < TOAST_SOUND_DEDUPE_MS) return false;
  return playSound(type);
};

/** Solo para pruebas. */
export const resetSoundContextForTests = (): void => {
  context = null;
  lastPlayedAt = 0;
};
