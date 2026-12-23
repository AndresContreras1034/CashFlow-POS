import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const played: string[] = [];
vi.mock('./sound', () => ({ playSound: (k: string) => { played.push(k); return true; } }));

import { createActionRunner, buildErrorMessage, type ActionSnapshot } from './actionRunner';

const setup = () => {
  const seen: ActionSnapshot[] = [];
  const runner = createActionRunner(s => seen.push(s));
  return { seen, runner };
};

describe('actionRunner', () => {
  beforeEach(() => { vi.useFakeTimers(); played.length = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it('acción lenta: pending, luego éxito con el resultado y un sonido', async () => {
    const { seen, runner } = setup();
    const p = runner.run(() => new Promise<string>(r => setTimeout(() => r('Sincronizado: 3 jornadas recibidas'), 2000)));
    expect(runner.snapshot().state).toBe('pending');
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toBe(true);
    expect(runner.snapshot()).toEqual({ state: 'success', message: 'Sincronizado: 3 jornadas recibidas' });
    expect(played).toEqual(['success']);
    expect(seen.map(s => s.state)).toEqual(['pending', 'success']);
  });

  it('acción instantánea: pending se ve al menos 500 ms', async () => {
    const { runner } = setup();
    const p = runner.run(() => 'Sin novedades');
    await vi.advanceTimersByTimeAsync(499);
    expect(runner.snapshot().state).toBe('pending');
    await vi.advanceTimersByTimeAsync(2);
    await p;
    expect(runner.snapshot()).toEqual({ state: 'success', message: 'Sin novedades' });
  });

  it('el éxito desaparece solo; el error NO', async () => {
    const { runner } = setup();
    await vi.advanceTimersByTimeAsync(0);
    const p = runner.run(() => 'Celular aceptado');
    await vi.advanceTimersByTimeAsync(500);
    await p;
    await vi.advanceTimersByTimeAsync(6000);
    expect(runner.snapshot()).toEqual({ state: 'idle', message: null });
    const q = runner.run(() => { throw new Error('Sin conexión'); });
    await vi.advanceTimersByTimeAsync(500);
    expect(await q).toBe(false);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(runner.snapshot().state).toBe('error');
    expect(runner.snapshot().message).toBe('Sin conexión. Puedes reintentar.');
    expect(played).toEqual(['success', 'error']);
  });

  it('acción que falla (promesa rechazada con texto) y reintento', async () => {
    const { runner } = setup();
    const p = runner.run(() => Promise.reject('timeout de red'), { errorPrefix: 'No se pudo sincronizar' });
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(runner.snapshot().message).toBe('No se pudo sincronizar: timeout de red. Puedes reintentar.');
    const q = runner.run(() => 'ok');
    await vi.advanceTimersByTimeAsync(500);
    expect(await q).toBe(true);
    expect(runner.snapshot().state).toBe('success');
  });

  it('doble clic: la segunda llamada se ignora y la acción corre una sola vez', async () => {
    const { runner } = setup();
    const fn = vi.fn(() => 'hecho');
    const a = runner.run(fn);
    const b = runner.run(fn);
    expect(await b).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    await a;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(played).toEqual(['success']);
  });

  it('desmontar durante pending: no avisa, no suena, no deja temporizadores', async () => {
    const { seen, runner } = setup();
    const p = runner.run(() => new Promise<string>(r => setTimeout(() => r('x'), 1000)));
    const before = seen.length;
    runner.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(seen.length).toBe(before);
    expect(played).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(await runner.run(() => 'otra')).toBe(false);
  });

  it('silent no suena; objeto {message} y sin texto usan el mensaje por defecto', async () => {
    const { runner } = setup();
    let p = runner.run(() => ({ message: 'Guardado' }), { silent: true });
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(runner.snapshot().message).toBe('Guardado');
    expect(played).toEqual([]);
    p = runner.run(() => undefined, { successMessage: 'Ajustes guardados' });
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(runner.snapshot().message).toBe('Ajustes guardados');
  });

  it('buildErrorMessage no duplica puntos', () => {
    expect(buildErrorMessage(new Error('Falló.'))).toBe('Falló. Puedes reintentar.');
    expect(buildErrorMessage({ a: 1 }, 'X')).toBe('X: {"a":1}. Puedes reintentar.');
  });

  it('resultado { silent: true } (cancelado por el usuario): muestra el texto pero no suena', async () => {
    const { runner } = setup();
    const p = runner.run(() => ({ message: 'Cancelado', silent: true }));
    await vi.advanceTimersByTimeAsync(600);
    expect(await p).toBe(true);
    expect(runner.snapshot()).toEqual({ state: 'success', message: 'Cancelado' });
    expect(played).toEqual([]);
  });

  it('soundOnUnmount: si el diálogo se cerró al terminar, el sonido igual suena; sin la opción, no', async () => {
    const a = setup();
    const p1 = a.runner.run(() => { a.runner.dispose(); return 'ok'; }, { soundOnUnmount: true });
    await vi.advanceTimersByTimeAsync(600);
    await p1;
    expect(played).toEqual(['success']);
    played.length = 0;
    const b = setup();
    const p2 = b.runner.run(() => { b.runner.dispose(); return 'ok'; });
    await vi.advanceTimersByTimeAsync(600);
    await p2;
    expect(played).toEqual([]);
  });
});
