import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FONT_FAMILY_STORAGE_KEY,
  FONT_SCALES,
  FONT_SCALE_STORAGE_KEY,
  applyFontFamily,
  applyFontScale,
  applySavedTypography,
  loadSavedFontFamily,
  loadSavedFontScale,
  resetTypography,
} from './typography';

const store = new Map<string, string>();
const props = new Map<string, string>();
const rootEl = {
  style: {
    setProperty: (k: string, v: string) => void props.set(k, v),
    removeProperty: (k: string) => void props.delete(k),
    getPropertyValue: (k: string) => props.get(k) ?? '',
  },
};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  clear: () => store.clear(),
});
vi.stubGlobal('document', { documentElement: rootEl });
const root = () => rootEl;

describe('typography', () => {
  beforeEach(() => {
    localStorage.clear();
    props.clear();
  });

  it('usa Normal + Sistema por defecto', () => {
    expect(loadSavedFontScale()).toBe('normal');
    expect(loadSavedFontFamily()).toBe('system');
  });

  it('ignora valores guardados inválidos', () => {
    localStorage.setItem(FONT_SCALE_STORAGE_KEY, 'enorme');
    localStorage.setItem(FONT_FAMILY_STORAGE_KEY, 'comic');
    expect(loadSavedFontScale()).toBe('normal');
    expect(loadSavedFontFamily()).toBe('system');
  });

  it('aplica y persiste el tamaño', () => {
    applyFontScale('xlarge');
    expect(root().style.getPropertyValue('font-size')).toBe('130%');
    expect(root().style.getPropertyValue('zoom')).toBe('');
    expect(root().style.getPropertyValue('--ui-zoom')).toBe('');
    expect(localStorage.getItem(FONT_SCALE_STORAGE_KEY)).toBe('xlarge');
    expect(loadSavedFontScale()).toBe('xlarge');
  });

  it('cada tamaño cambia solo el font-size de <html>, nunca zoom', () => {
    for (const { id, value } of FONT_SCALES) {
      applyFontScale(id);
      expect(root().style.getPropertyValue('zoom')).toBe('');
      expect(root().style.getPropertyValue('font-size')).toBe(value === 1 ? '' : `${Math.round(value * 100)}%`);
    }
  });

  it('aplica y persiste la tipografía con interlineado de alta legibilidad', () => {
    applyFontFamily('legible');
    expect(root().style.getPropertyValue('--font-sans')).toContain('Verdana');
    expect(root().style.getPropertyValue('--font-line-height')).toBe('1.65');
    expect(loadSavedFontFamily()).toBe('legible');
  });

  it('aplica lo guardado al arrancar', () => {
    localStorage.setItem(FONT_SCALE_STORAGE_KEY, 'small');
    localStorage.setItem(FONT_FAMILY_STORAGE_KEY, 'serif');
    applySavedTypography();
    expect(root().style.getPropertyValue('font-size')).toBe('90%');
    expect(root().style.getPropertyValue('--font-sans')).toContain('Georgia');
  });

  it('restablece a Normal + Sistema', () => {
    applyFontScale('large');
    applyFontFamily('mono');
    resetTypography();
    expect(root().style.getPropertyValue('font-size')).toBe('');
    expect(root().style.getPropertyValue('--font-sans')).toBe('');
    expect(loadSavedFontScale()).toBe('normal');
    expect(loadSavedFontFamily()).toBe('system');
  });
});
