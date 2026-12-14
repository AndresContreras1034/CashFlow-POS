import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportName, fileSlug, localDay, unusedName } from './exportName';

afterEach(() => vi.unstubAllGlobals());

describe('nombres de archivo', () => {
  it('quita tildes y símbolos, y recorta', () => {
    expect(fileSlug('Juan Pérez')).toBe('Juan-Perez');
    expect(fileSlug('  La Ñapa / "Don José" ')).toBe('La-Napa-Don-Jose');
    expect(fileSlug('a'.repeat(39) + ' b')).toBe('a'.repeat(39));
    expect(fileSlug('🍬', 'tienda')).toBe('tienda');
  });

  it('usa el formato Tipo_AAAA-MM-DD_HH-mm_Nombre', () => {
    const when = new Date(2026, 11, 5, 8, 3);
    expect(exportName('Jornada', localDay(when), when, 'Juan Pérez', 'json'))
      .toBe('Jornada_2026-12-05_08-03_Juan-Perez.json');
  });

  it('no repite un nombre ya usado', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
    const name = 'Respaldo_2026-12-05_08-03_Juan.json.gz';
    expect([unusedName(name), unusedName(name), unusedName(name)]).toEqual([
      name,
      'Respaldo_2026-12-05_08-03_Juan-2.json.gz',
      'Respaldo_2026-12-05_08-03_Juan-3.json.gz',
    ]);
  });
});
