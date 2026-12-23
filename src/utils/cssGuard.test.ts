import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guardia barata contra regresiones del tamaño de letra: el tamaño se aplica con
 * `font-size` en % sobre <html>, así que el texto y sus contenedores deben ir en
 * rem (o en %, min(), clamp()). Estos px fijos recortan o solapan texto en
 * "Grande"/"Muy grande". Si un caso es legítimo, añádelo a ALLOWED con el motivo.
 */
const SRC = join(__dirname, '..');

function cssFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) cssFiles(p, out);
    else if (name.endsWith('.css')) out.push(p);
  }
  return out;
}

// Quita comentarios y las condiciones de @media (max-width: 900px no es una declaración).
function stripped(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '{');
}

const DECL = /(?<![-\w(])(font-size|width|min-width|max-width|flex-basis|grid-template-columns|height)\s*:\s*([^;}{]*)/g;
const PX = /(?<![\w.])(\d+(?:\.\d+)?)px/g;

/** "archivo.css|propiedad|valor" que se aceptan a propósito. */
const ALLOWED = new Set<string>([]);

function violations(): string[] {
  const found: string[] = [];
  for (const file of cssFiles(SRC)) {
    const css = stripped(readFileSync(file, 'utf8'));
    const rel = file.slice(SRC.length + 1).replace(/\\/g, '/');
    for (const m of css.matchAll(DECL)) {
      const prop = m[1];
      const value = m[2].trim();
      if (ALLOWED.has(`${rel}|${prop}|${value}`)) continue;
      const min = prop === 'font-size' ? 0 : prop === 'grid-template-columns' || prop === 'height' ? 28 : 40;
      for (const px of value.matchAll(PX)) {
        if (Number(px[1]) >= min && Number(px[1]) > 0) {
          if (prop !== 'font-size' && /^1px$/.test(px[0])) continue;
          found.push(`${rel}: ${prop}: ${value}`);
          break;
        }
      }
    }
  }
  return found;
}

describe('guardia de CSS del tamaño de letra', () => {
  it('no usa font-size ni anchos/altos grandes en px fijos (usar rem)', () => {
    expect(violations()).toEqual([]);
  });

  it('no queda código muerto con --ui-zoom en los CSS', () => {
    const bad = cssFiles(SRC).filter(f => readFileSync(f, 'utf8').includes('--ui-zoom'));
    expect(bad).toEqual([]);
  });
});
