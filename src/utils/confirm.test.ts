import { beforeEach, describe, expect, it, vi } from 'vitest';
import { askConfirm, runIfConfirmed } from './confirm';

const dialog = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => dialog);

// Con llaves: si se devuelve el mock, Vitest lo llama al terminar.
beforeEach(() => { dialog.confirm.mockReset(); });

describe('confirmaciones', () => {
  it('al cancelar no ejecuta la acción', async () => {
    dialog.confirm.mockResolvedValue(false);
    const action = vi.fn();
    await runIfConfirmed('¿Quitar?', action);
    expect(action).not.toHaveBeenCalled();
  });

  it('espera la respuesta antes de ejecutar', async () => {
    let answer: (value: boolean) => void = () => undefined;
    dialog.confirm.mockReturnValue(new Promise<boolean>(resolve => { answer = resolve; }));
    const action = vi.fn();
    const running = runIfConfirmed('¿Quitar?', action);
    await Promise.resolve();
    expect(action).not.toHaveBeenCalled();
    answer(true);
    await running;
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('si el diálogo falla tampoco ejecuta', async () => {
    dialog.confirm.mockRejectedValue(new Error('sin permiso'));
    const action = vi.fn();
    await expect(runIfConfirmed('¿Quitar?', action)).rejects.toThrow('sin permiso');
    expect(action).not.toHaveBeenCalled();
    await expect(askConfirm('¿Quitar?')).rejects.toThrow();
  });
});

describe('código de la app', () => {
  const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.*'], {
    query: '?raw', import: 'default', eager: true,
  });
  const files = Object.entries(sources).map(([path, text]) => ({ path, text }));

  it('revisa todo el código', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('no usa los diálogos del navegador', () => {
    const offenders = files
      .filter(file => /\bwindow\.(confirm|alert|prompt)\s*\(|(^|[^.\w])(alert|prompt)\s*\(/m.test(file.text))
      .map(file => file.path);
    expect(offenders).toEqual([]);
  });

  it('nunca usa una confirmación sin esperarla', () => {
    const offenders = files
      .filter(file => !file.path.endsWith('confirm.ts'))
      .flatMap(file => file.text.split('\n')
        .filter(line => /\baskConfirm\(/.test(line) && !/\bawait askConfirm\(/.test(line))
        .map(line => `${file.path}: ${line.trim()}`));
    expect(offenders).toEqual([]);
  });
});
