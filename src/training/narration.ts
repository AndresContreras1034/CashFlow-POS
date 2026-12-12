import type { Lesson } from './content';

/** Texto que lee la voz: título, explicación, pasos numerados y consejo. */
export function lessonScript(lesson: Lesson): string {
  const parts = [`${lesson.title}.`, lesson.body];
  if (lesson.steps?.length) {
    parts.push('Pasos.');
    lesson.steps.forEach((step, index) => parts.push(`${index + 1}. ${step}`));
  }
  if (lesson.tip) parts.push(`Consejo. ${lesson.tip}`);
  return parts.join(' ');
}

/** La voz usa el motor del sistema (Windows o Android); no necesita internet. */
export const canSpeak = (): boolean =>
  typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

export interface VoiceInfo { lang: string; name: string }

const REGION_SCORE: Record<string, number> = {
  'es-co': 15, 'es-mx': 14, 'es-us': 13, 'es-419': 12, 'es-ar': 10, 'es-cl': 9, 'es-pe': 9, 'es-es': 5,
};
/** Voces conocidas por sonar naturales en español latino. */
const NICE_NAMES = /salome|gonzalo|dalia|jorge|paola|sofia|camila|valentina|mateo|\belena|elvira|alvaro|ximena/i;
/** Voces antiguas del sistema: se entienden, pero suenan robóticas. */
const LEGACY_NAMES = /sabina|helena|pablo|raul|laura|hortense|david|zira|desktop|espeak|compact|default/i;

/** Qué tan natural suena una voz: neuronales y en línea primero, las antiguas al final. */
export function voiceScore(voice: VoiceInfo): number {
  const lang = voice.lang.toLowerCase().replace('_', '-');
  if (!lang.startsWith('es')) return Number.NEGATIVE_INFINITY;
  let score = REGION_SCORE[lang] ?? 4;
  if (/natural|neural/i.test(voice.name)) score += 60;
  if (/online|en l[ií]nea/i.test(voice.name)) score += 25;
  if (/google/i.test(voice.name)) score += 30;
  if (NICE_NAMES.test(voice.name)) score += 10;
  if (LEGACY_NAMES.test(voice.name) && !/natural|neural|online/i.test(voice.name)) score -= 25;
  return score;
}

/** Voces en español, de la más natural a la menos. */
export function rankSpanishVoices<T extends VoiceInfo>(voices: T[]): T[] {
  return voices
    .filter(voice => Number.isFinite(voiceScore(voice)))
    .sort((a, b) => voiceScore(b) - voiceScore(a) || a.name.localeCompare(b.name));
}

export const isNaturalVoice = (voice: VoiceInfo): boolean => /natural|neural|online|google/i.test(voice.name);

const VOICE_KEY = 'cashflow_training_voice_v1';

export function savedVoiceName(): string | null {
  try {
    return globalThis.localStorage?.getItem(VOICE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function saveVoiceName(name: string | null): void {
  try {
    if (name) globalThis.localStorage?.setItem(VOICE_KEY, name);
    else globalThis.localStorage?.removeItem(VOICE_KEY);
  } catch {
    /* Sin almacenamiento se usa la voz sugerida cada vez. */
  }
}

/** La voz elegida por la persona; si no hay o ya no existe, la más natural. */
export function pickSpanishVoice<T extends VoiceInfo>(voices: T[], preferred: string | null = null): T | null {
  const ranked = rankSpanishVoices(voices);
  return ranked.find(voice => voice.name === preferred) ?? ranked[0] ?? null;
}

/** Las voces del sistema se cargan tarde: espera un momento a que aparezcan. */
export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!canSpeak()) return Promise.resolve([]);
  const synth = window.speechSynthesis;
  const now = synth.getVoices();
  if (now.length > 0) return Promise.resolve(now);
  return new Promise(resolve => {
    const done = () => resolve(synth.getVoices());
    synth.addEventListener?.('voiceschanged', done, { once: true });
    setTimeout(done, 800);
  });
}

/** Parte el texto en frases para hacer pausas naturales y evitar que el motor se corte en textos largos. */
export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?…:;])\s+/)
    .map(part => part.trim())
    .filter(Boolean);
}

let generation = 0;

export interface SpeakOptions {
  rate: number;
  onEnd: () => void;
  /** Nombre de la voz; si falta se usa la guardada o la más natural. */
  voiceName?: string | null;
}

/** Lee el texto frase por frase. `onEnd` se llama una sola vez al terminar; no se llama si se cancela con `stopSpeaking`. */
export function speak(text: string, options: SpeakOptions): void {
  if (!canSpeak()) {
    options.onEnd();
    return;
  }
  const synth = window.speechSynthesis;
  synth.cancel();
  const mine = ++generation;
  void loadVoices().then(voices => {
    if (mine !== generation) return;
    const voice = pickSpanishVoice(voices, options.voiceName ?? savedVoiceName());
    const sentences = splitSentences(text);
    const next = (index: number) => {
      if (mine !== generation) return;
      if (index >= sentences.length) {
        options.onEnd();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(sentences[index]);
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang ?? 'es-CO';
      utterance.rate = options.rate;
      utterance.pitch = 1;
      const advance = () => setTimeout(() => next(index + 1), 160);
      utterance.onend = advance;
      utterance.onerror = advance;
      synth.speak(utterance);
    };
    next(0);
  });
}

export function stopSpeaking(): void {
  generation += 1;
  if (canSpeak()) window.speechSynthesis.cancel();
}
