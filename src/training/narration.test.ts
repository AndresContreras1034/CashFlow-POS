import { describe, expect, it } from 'vitest';
import { isNaturalVoice, pickSpanishVoice, rankSpanishVoices, splitSentences, voiceScore } from './narration';

const WINDOWS = [
  { lang: 'es-ES', name: 'Microsoft Helena - Spanish (Spain)' },
  { lang: 'es-MX', name: 'Microsoft Raul - Spanish (Mexico)' },
  { lang: 'es-CO', name: 'Microsoft Salome Online (Natural) - Spanish (Colombia)' },
  { lang: 'es-MX', name: 'Microsoft Dalia Online (Natural) - Spanish (Mexico)' },
  { lang: 'en-US', name: 'Microsoft Zira - English (United States)' },
];

describe('elección de la voz', () => {
  it('prefiere las voces neuronales y de Colombia sobre las antiguas', () => {
    const ranked = rankSpanishVoices(WINDOWS).map(voice => voice.name);
    expect(ranked[0]).toContain('Salome');
    expect(ranked[1]).toContain('Dalia');
    expect(ranked[ranked.length - 1]).toContain('Helena');
    expect(ranked.some(name => name.includes('Zira'))).toBe(false);
  });

  it('respeta la voz elegida y vuelve a la mejor si ya no existe', () => {
    expect(pickSpanishVoice(WINDOWS, 'Microsoft Dalia Online (Natural) - Spanish (Mexico)')?.name).toContain('Dalia');
    expect(pickSpanishVoice(WINDOWS, 'una voz borrada')?.name).toContain('Salome');
    expect(pickSpanishVoice([{ lang: 'en-US', name: 'English' }])).toBeNull();
  });

  it('en Android prefiere la voz de Google', () => {
    const android = [
      { lang: 'es-US', name: 'Spanish (United States)' },
      { lang: 'es-US', name: 'Google español de Estados Unidos' },
    ];
    expect(pickSpanishVoice(android)?.name).toContain('Google');
    expect(isNaturalVoice(android[1])).toBe(true);
    expect(voiceScore({ lang: 'fr-FR', name: 'Amélie' })).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe('frases para la voz', () => {
  it('parte el texto en frases y descarta espacios', () => {
    expect(splitSentences('Hola.  ¿Cómo estás? Muy bien: gracias; adiós')).toEqual([
      'Hola.', '¿Cómo estás?', 'Muy bien:', 'gracias;', 'adiós',
    ]);
    expect(splitSentences('   ')).toEqual([]);
  });
});
