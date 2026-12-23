// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setupDom, user } from '../../test/dom';
import { AccessibilitySettings } from './AccessibilitySettings';
import { BATTERY_SAVER_KEY, FONT_SCALE_KEY, SUN_MODE_KEY } from '../../utils/accessibility';

setupDom();
const stored = (key: string) => JSON.parse(globalThis.localStorage.getItem(key) ?? 'null');
const group = (name: string) => screen.getByRole('radiogroup', { name });

describe('Ajustes de accesibilidad (clics reales)', () => {
  it('tamaño de letra: arranca en Normal, «Grande» y «Muy grande» cambian <html> y se guardan', async () => {
    const u = user();
    render(<AccessibilitySettings />);
    expect(screen.getByRole('radio', { name: 'Normal' })).toHaveAttribute('aria-checked', 'true');

    await u.click(screen.getByRole('radio', { name: 'Grande' }));
    expect(screen.getByRole('radio', { name: 'Grande' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Normal' })).toHaveAttribute('aria-checked', 'false');
    expect(document.documentElement.style.fontSize).toBe('115%');
    expect(stored(FONT_SCALE_KEY)).toBe('large');

    await u.click(screen.getByRole('radio', { name: 'Muy grande' }));
    expect(document.documentElement.style.fontSize).toBe('130%');
    expect(stored(FONT_SCALE_KEY)).toBe('xlarge');

    await u.click(screen.getByRole('radio', { name: 'Normal' }));
    expect(document.documentElement.style.fontSize).toBe('');
  });

  it('modo sol: Activado/Apagado ponen y quitan la clase mobile-sun', async () => {
    const u = user();
    render(<AccessibilitySettings />);
    const sun = group('Modo sol (alto contraste)');
    await u.click(sun.querySelector('[role=radio]:first-child') as HTMLElement); // Activado
    expect(document.documentElement).toHaveClass('mobile-sun');
    expect(stored(SUN_MODE_KEY)).toBe(true);
    await u.click(sun.querySelector('[role=radio]:last-child') as HTMLElement); // Apagado
    expect(document.documentElement).not.toHaveClass('mobile-sun');
    expect(stored(SUN_MODE_KEY)).toBe(false);
  });

  it('ahorro de batería: es independiente del modo sol', async () => {
    const u = user();
    render(<AccessibilitySettings />);
    const saver = group('Ahorro de batería');
    await u.click(saver.querySelector('[role=radio]:first-child') as HTMLElement);
    expect(document.documentElement).toHaveClass('mobile-saver');
    expect(document.documentElement).not.toHaveClass('mobile-sun');
    expect(stored(BATTERY_SAVER_KEY)).toBe(true);
    expect(saver.querySelector('[role=radio]:first-child')).toHaveAttribute('aria-checked', 'true');
    await u.click(saver.querySelector('[role=radio]:last-child') as HTMLElement);
    expect(document.documentElement).not.toHaveClass('mobile-saver');
  });

  it('con teclado: Tab llega a una opción y Enter la activa', async () => {
    const u = user();
    render(<AccessibilitySettings />);
    screen.getByRole('radio', { name: 'Grande' }).focus();
    await u.keyboard('{Enter}');
    expect(screen.getByRole('radio', { name: 'Grande' })).toHaveAttribute('aria-checked', 'true');
  });

  it('lee lo guardado al abrir la pantalla', () => {
    globalThis.localStorage.setItem(FONT_SCALE_KEY, JSON.stringify('xlarge'));
    globalThis.localStorage.setItem(SUN_MODE_KEY, 'true');
    render(<AccessibilitySettings />);
    expect(screen.getByRole('radio', { name: 'Muy grande' })).toHaveAttribute('aria-checked', 'true');
    expect(group('Modo sol (alto contraste)').querySelector('[role=radio]:first-child')).toHaveAttribute('aria-checked', 'true');
  });
});
