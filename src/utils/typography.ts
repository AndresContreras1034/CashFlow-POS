/**
 * Tipografía y tamaño de letra de la interfaz.
 * Solo familias del sistema (la app es offline y la CSP bloquea fuentes remotas).
 * El tamaño se aplica como `font-size` (porcentaje) en <html>: solo cambia el texto,
 * porque todo el CSS de texto usa rem. El lienzo (ventana, contenedores en px/vh/vw)
 * NO se escala. No usar `zoom` ni `transform: scale` globales.
 */
export const FONT_SCALES = [
  { id: 'small', name: 'Pequeño', value: 0.9 },
  { id: 'normal', name: 'Normal', value: 1 },
  { id: 'large', name: 'Grande', value: 1.15 },
  { id: 'xlarge', name: 'Muy grande', value: 1.3 },
] as const;

export type FontScale = (typeof FONT_SCALES)[number]['id'];

const SANS_DEFAULT =
  "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const MONO_DEFAULT = "'JetBrains Mono', 'Fira Code', monospace";

export const FONT_FAMILIES = [
  { id: 'system', name: 'Sistema (predeterminada)', sans: SANS_DEFAULT, mono: MONO_DEFAULT, lineHeight: '', letterSpacing: '' },
  { id: 'modern', name: 'Segoe UI (moderna)', sans: "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif", mono: MONO_DEFAULT, lineHeight: '', letterSpacing: '' },
  { id: 'serif', name: 'Clásica con serifa', sans: "Georgia, Cambria, 'Times New Roman', serif", mono: MONO_DEFAULT, lineHeight: '', letterSpacing: '' },
  { id: 'rounded', name: 'Redondeada', sans: "'Trebuchet MS', Verdana, 'Segoe UI', sans-serif", mono: MONO_DEFAULT, lineHeight: '', letterSpacing: '' },
  { id: 'mono', name: 'Monoespaciada (números)', sans: "'Cascadia Mono', Consolas, 'Courier New', monospace", mono: "'Cascadia Mono', Consolas, 'Courier New', monospace", lineHeight: '', letterSpacing: '' },
  { id: 'legible', name: 'Alta legibilidad', sans: "Verdana, Tahoma, 'Segoe UI', sans-serif", mono: MONO_DEFAULT, lineHeight: '1.65', letterSpacing: '0.02em' },
] as const;

export type FontFamilyId = (typeof FONT_FAMILIES)[number]['id'];

export const FONT_SCALE_STORAGE_KEY = 'cashflow-pos-font-scale';
export const FONT_FAMILY_STORAGE_KEY = 'cashflow-pos-font-family';

export const DEFAULT_FONT_SCALE: FontScale = 'normal';
export const DEFAULT_FONT_FAMILY: FontFamilyId = 'system';

export const isFontScale = (value: unknown): value is FontScale =>
  FONT_SCALES.some(s => s.id === value);
export const isFontFamilyId = (value: unknown): value is FontFamilyId =>
  FONT_FAMILIES.some(f => f.id === value);

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* almacenamiento no disponible: el ajuste vale solo para esta sesión */
  }
};

export const loadSavedFontScale = (): FontScale => {
  const saved = read(FONT_SCALE_STORAGE_KEY);
  return isFontScale(saved) ? saved : DEFAULT_FONT_SCALE;
};

export const loadSavedFontFamily = (): FontFamilyId => {
  const saved = read(FONT_FAMILY_STORAGE_KEY);
  return isFontFamilyId(saved) ? saved : DEFAULT_FONT_FAMILY;
};

/** Aplica sin persistir (útil para vistas previas). */
export const applyFontScaleStyle = (scale: FontScale): void => {
  const value = FONT_SCALES.find(s => s.id === scale)?.value ?? 1;
  const root = document.documentElement;
  // Limpia restos del antiguo zoom global (si los hubiera).
  root.style.removeProperty('zoom');
  root.style.removeProperty('--ui-zoom');
  if (value === 1) root.style.removeProperty('font-size');
  else root.style.setProperty('font-size', `${Math.round(value * 100)}%`);
};

export const applyFontFamilyStyle = (family: FontFamilyId): void => {
  const def = FONT_FAMILIES.find(f => f.id === family) ?? FONT_FAMILIES[0];
  const root = document.documentElement;
  if (def.id === 'system') {
    root.style.removeProperty('--font-sans');
    root.style.removeProperty('--font-mono');
    root.style.removeProperty('--font-line-height');
    root.style.removeProperty('--font-letter-spacing');
    return;
  }
  root.style.setProperty('--font-sans', def.sans);
  root.style.setProperty('--font-mono', def.mono);
  if (def.lineHeight) root.style.setProperty('--font-line-height', def.lineHeight);
  else root.style.removeProperty('--font-line-height');
  if (def.letterSpacing) root.style.setProperty('--font-letter-spacing', def.letterSpacing);
  else root.style.removeProperty('--font-letter-spacing');
};

export const applyFontScale = (scale: FontScale): void => {
  applyFontScaleStyle(scale);
  write(FONT_SCALE_STORAGE_KEY, scale);
};

export const applyFontFamily = (family: FontFamilyId): void => {
  applyFontFamilyStyle(family);
  write(FONT_FAMILY_STORAGE_KEY, family);
};

export const applySavedTypography = (): void => {
  applyFontScaleStyle(loadSavedFontScale());
  applyFontFamilyStyle(loadSavedFontFamily());
};

export const resetTypography = (): void => {
  applyFontScale(DEFAULT_FONT_SCALE);
  applyFontFamily(DEFAULT_FONT_FAMILY);
};
