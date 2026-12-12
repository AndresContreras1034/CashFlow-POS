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

/** Prefiere una voz en español de Colombia o Latinoamérica; si no hay, cualquiera en español. */
export function pickSpanishVoice(voices: { lang: string; name: string }[]): { lang: string; name: string } | null {
  const spanish = voices.filter(voice => voice.lang.toLowerCase().startsWith('es'));
  const order = ['es-co', 'es-mx', 'es-us', 'es-419', 'es-ar'];
  for (const lang of order) {
    const found = spanish.find(voice => voice.lang.toLowerCase().replace('_', '-') === lang);
    if (found) return found;
  }
  return spanish[0] ?? null;
}

export function speak(text: string, options: { rate: number; onEnd: () => void }): void {
  if (!canSpeak()) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = pickSpanishVoice(window.speechSynthesis.getVoices());
  if (voice) utterance.voice = voice as SpeechSynthesisVoice;
  utterance.lang = voice?.lang ?? 'es-CO';
  utterance.rate = options.rate;
  utterance.onend = options.onEnd;
  utterance.onerror = options.onEnd;
  window.speechSynthesis.speak(utterance);
}

export function stopSpeaking(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}
