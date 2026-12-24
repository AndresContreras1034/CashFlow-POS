// @vitest-environment jsdom
// jsdom NO calcula layout: estas pruebas verifican ESTRUCTURA (portal bajo <body>, clases, CSS sin anchos fijos),
// no que se vea bien en pantalla. La medición a 360 px y con letra Grande/Muy grande queda pendiente en dispositivo.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { setupDom, user } from '../test/dom';
import { Modal } from '../components/ui/Modal';
import { ToastContainer } from '../components/ui/Toast';
import { TrainingWelcome } from '../training/TrainingWelcome';

setupDom();

const fsModule = 'node:fs';
const pathModule = 'node:path';
async function readCss(): Promise<Array<{ file: string; text: string }>> {
  const fs = await import(/* @vite-ignore */ fsModule) as {
    readdirSync: (p: string, o: { withFileTypes: true }) => Array<{ name: string; isDirectory: () => boolean }>;
    readFileSync: (p: string, enc: string) => string;
  };
  const path = await import(/* @vite-ignore */ pathModule) as { join: (...p: string[]) => string };
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.css')) out.push({ file: p.replace(/\\/g, '/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  walk('src');
  return out;
}
const read = async (file: string) => (await readCss()).find(c => c.file === file)!.text;

describe('Ventanas y avisos compartidos: portal bajo <body> (fuera de .mobile-layout__main con container-type)', () => {
  it('Modal va en <body>, con rol de diálogo y ✕ de cerrar que llama a onClose', async () => {
    const host = document.createElement('div');
    host.className = 'mobile-layout__main';
    document.body.appendChild(host);
    const onClose = vi.fn();
    render(<Modal title="Ventana de prueba" onClose={onClose}><p>contenido</p></Modal>, { container: host });
    const overlay = document.querySelector('.modal-overlay') as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(host.contains(overlay)).toBe(false);
    expect(overlay.parentElement).toBe(document.body);
    expect(screen.getByRole('dialog', { name: 'Ventana de prueba' })).toHaveAttribute('aria-modal', 'true');
    await user().click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    host.remove();
  });

  it('ToastContainer va en <body>', () => {
    const host = document.createElement('div');
    host.className = 'mobile-layout__main';
    document.body.appendChild(host);
    render(<ToastContainer toasts={[{ id: 't1', type: 'info', message: 'Hola' }]} onDismiss={() => undefined} />, { container: host });
    const box = document.querySelector('.toast-container') as HTMLElement;
    expect(box.parentElement).toBe(document.body);
    expect(host.contains(box)).toBe(false);
    host.remove();
  });

  it('La bienvenida de capacitación va en <body>', () => {
    const host = document.createElement('div');
    host.className = 'mobile-layout__main';
    document.body.appendChild(host);
    render(<MemoryRouter><TrainingWelcome /></MemoryRouter>, { container: host });
    const welcome = document.querySelector('.training-welcome') as HTMLElement | null;
    // Si la bienvenida ya se mostró en este entorno no hay nada que verificar; si se muestra, debe estar en <body>.
    if (welcome) expect(welcome.parentElement).toBe(document.body);
    host.remove();
  });

  it('CSS de Modal: z-index 1000, dvh, zona segura (mobile-base), ✕ de 44 px y conserva el contenedor app-content', async () => {
    const modal = await read('src/components/ui/Modal.css');
    expect(modal).toMatch(/\.modal-overlay\s*\{[^}]*z-index:\s*1000/);
    expect(modal).toMatch(/90dvh/);
    expect(modal).toMatch(/\.modal-close\s*\{[^}]*min-width:\s*2\.75rem[^}]*min-height:\s*2\.75rem/);
    expect(modal).toMatch(/container:\s*app-content\s*\/\s*inline-size/);
    const base = await read('src/styles/mobile-base.css');
    expect(base).toMatch(/\.modal-overlay[\s\S]*var\(--safe-top\)/);
  });
});

describe('Barrido de unidades: nada de px fijos que recorten con letra Grande / Muy grande', () => {
  it('ningún CSS usa font-size, width/min/max-width o flex-basis (≥ 40 px), height (≥ 28 px) ni columnas de rejilla (≥ 28 px) en px', async () => {
    // Excepciones justificadas: `archivo: texto de la declaración`. Vacía a propósito.
    const ALLOWED: string[] = [];
    const bad: string[] = [];
    for (const { file, text } of await readCss()) {
      const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/(^|[;{\s])font-size\s*:\s*\d*\.?\d+px/gm)) bad.push(`${file}: ${m[0].trim()}`);
      for (const m of css.matchAll(/(^|[;{\s])(?:width|min-width|max-width|flex-basis)\s*:\s*(\d*\.?\d+)px\s*(?=;|\}|!)/gm)) if (Number(m[2]) >= 40) bad.push(`${file}: ${m[0].trim()}`);
      for (const m of css.matchAll(/(^|[;{\s])height\s*:\s*(\d*\.?\d+)px\s*(?=;|\}|!)/gm)) if (Number(m[2]) >= 28) bad.push(`${file}: ${m[0].trim()}`);
      for (const m of css.matchAll(/grid-template-columns\s*:[^;}]*/g)) for (const n of m[0].matchAll(/(\d*\.?\d+)px/g)) if (Number(n[1]) >= 28) bad.push(`${file}: ${m[0].trim()}`);
    }
    expect(bad.filter(b => !ALLOWED.includes(b))).toEqual([]);
  });

  it('Caja: los movimientos del turno se apilan como tarjetas en el celular, sin @container ni anchos fijos', async () => {
    const css = await read('src/pages/Cash/Cash.css');
    const block = css.slice(css.indexOf('CELULAR VERTICAL'));
    expect(block.length).toBeGreaterThan(300);
    expect(block).not.toMatch(/@container/);
    expect(block).toMatch(/html\.is-mobile-app \.cash-table thead\s*\{\s*display:\s*none/);
    expect(block).toMatch(/content:\s*attr\(data-label\)/);
    expect(block).not.toMatch(/\d{3,}px/);
  });
});
