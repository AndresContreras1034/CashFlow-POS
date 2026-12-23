import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionController, runAction, type ActionSnapshot } from './actionRunner';

const collect = () => {
  const seen: ActionSnapshot[] = [];
  return { seen, emit: (s: ActionSnapshot) => { seen.push(s); } };
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('runAction', () => {
  it('acción instantánea: se queda «pending» al menos 500 ms', async () => {
    const { seen, emit } = collect();
    const done = runAction(async () => 'Sin novedades', emit);
    await vi.advanceTimersByTimeAsync(499);
    expect(seen.map(s => s.state)).toEqual(['pending']);
    await vi.advanceTimersByTimeAsync(2);
    await done;
    expect(seen[seen.length - 1]).toEqual({ state: 'success', message: 'Sin novedades' });
  });

  it('acción lenta: no añade espera extra', async () => {
    const { seen, emit } = collect();
    const done = runAction(() => new Promise<string>(resolve => setTimeout(() => resolve('Sincronizado: 3 ventas'), 2000)), emit);
    await vi.advanceTimersByTimeAsync(1999);
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(seen[seen.length - 1]?.message).toBe('Sincronizado: 3 ventas');
  });

  it('acción que falla: error con el motivo, también respetando el mínimo', async () => {
    const { seen, emit } = collect();
    const done = runAction(async () => { throw new Error('Sin internet'); }, emit);
    await vi.advanceTimersByTimeAsync(500);
    expect(await done).toBe('error');
    expect(seen[seen.length - 1]).toEqual({ state: 'error', message: 'Sin internet' });
  });

  it('{ failed: true } es error sin lanzar; sin texto usa el de respaldo', async () => {
    const a = collect();
    const p1 = runAction(async () => ({ message: 'No se pudo reenviar', failed: true }), a.emit, { minMs: 0 });
    await vi.runAllTimersAsync();
    await p1;
    expect(a.seen[a.seen.length - 1]).toEqual({ state: 'error', message: 'No se pudo reenviar' });
    const b = collect();
    const p2 = runAction(async () => undefined, b.emit, { minMs: 0, successMessage: 'Huella aceptada' });
    await vi.runAllTimersAsync();
    await p2;
    expect(b.seen[b.seen.length - 1]).toEqual({ state: 'success', message: 'Huella aceptada' });
  });
});

describe('createActionController', () => {
  const make = (action: () => Promise<string>, options = {}) => {
    const seen: ActionSnapshot[] = [];
    const play = vi.fn();
    const prime = vi.fn();
    const controller = createActionController({ getAction: () => action, getOptions: () => options, onChange: s => seen.push(s), prime, play });
    return { controller, seen, play, prime };
  };

  it('doble clic: la acción corre una sola vez', async () => {
    const action = vi.fn(async () => 'ok');
    const { controller } = make(action);
    const first = controller.run();
    const second = controller.run();
    await vi.advanceTimersByTimeAsync(600);
    await first;
    expect(await second).toBeUndefined();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('suena una vez por resultado; éxito → idle solo; error se queda', async () => {
    const ok = make(async () => 'Hecho', { successMs: 1000 });
    const p = ok.controller.run();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(ok.prime).toHaveBeenCalledTimes(1);
    expect(ok.play).toHaveBeenCalledOnce();
    expect(ok.play).toHaveBeenCalledWith('success');
    await vi.advanceTimersByTimeAsync(1000);
    expect(ok.seen[ok.seen.length - 1]?.state).toBe('idle');

    const bad = make(async () => { throw new Error('Falló'); });
    const q = bad.controller.run();
    await vi.advanceTimersByTimeAsync(500);
    await q;
    expect(bad.play).toHaveBeenCalledWith('error');
    await vi.advanceTimersByTimeAsync(600000);
    expect(bad.seen[bad.seen.length - 1]).toEqual({ state: 'error', message: 'Falló' });
  });

  it('desmontar durante pending: la acción termina pero no cambia estado ni suena', async () => {
    const action = vi.fn(async () => 'ok');
    const { controller, seen, play } = make(action);
    const p = controller.run();
    controller.dispose();
    await vi.advanceTimersByTimeAsync(600);
    await p;
    expect(action).toHaveBeenCalledTimes(1);
    expect(seen.map(s => s.state)).toEqual(['pending']);
    expect(play).not.toHaveBeenCalled();
  });

  it('silent: ni prepara ni reproduce audio; onPendingChange avisa true/false', async () => {
    const onPendingChange = vi.fn();
    const { controller, play, prime } = make(async () => 'ok', { silent: true, onPendingChange });
    const p = controller.run();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(prime).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(onPendingChange.mock.calls).toEqual([[true], [false]]);
  });

  it('tras un error se puede reintentar', async () => {
    let calls = 0;
    const { controller, seen } = make(async () => { calls += 1; if (calls === 1) throw new Error('uno'); return 'bien'; });
    let p = controller.run();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    p = controller.run();
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(seen[seen.length - 1]).toEqual({ state: 'success', message: 'bien' });
  });
});
