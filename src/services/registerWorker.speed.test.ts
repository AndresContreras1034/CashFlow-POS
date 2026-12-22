import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
const saveProfile = vi.fn();
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }), saveMobileBusiness: () => undefined,
  saveWorkerProfile: (...args: unknown[]) => saveProfile(...args),
}));
const claim = vi.fn(async (_id: string): Promise<void> => undefined);
vi.mock('./mobileApp.service', () => ({
  claimWorkerId: (id: string) => claim(id),
  advanceSales: async () => [], listReports: async () => [], listStores: async () => [],
  getPendingSummary: async () => ({ sales: 0, reports: 0 }), closeWorkday: async () => [],
  listSales: async () => ({ data: [] }), getSale: vi.fn(), applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: vi.fn(), refreshProducts: () => undefined, unconfirmedWorkdays: async () => [],
}));

import { forgetRoster, prefetchRoster, registerWorker } from './driveSync.service';
import { forgetBatchSupport } from '../utils/driveLink';
import { clearReadCache, loadSyncState } from '../utils/driveSync';

const CODE = `https://script.google.com/macros/s/abc/exec#${'k'.repeat(40)}`;
const memory = new Map<string, string>();

/** Drive de mentira con latencia: 8 vendedores creados en el PC y 12 perfiles en jornadas/. */
function slowDrive(latency: number, mode: { down?: boolean; hangFirst?: number } = {}) {
  const files: Record<string, Record<string, string>> = {};
  for (let i = 1; i <= 8; i += 1) {
    files[`configuracion/pc${i}`] = { 'Configuracion_1.json': JSON.stringify({ format: 'cashflow-worker-setup', format_version: 1, business_name: 'T', admin_email: null, worker: { id: `pc${i}`, name: `Vendedor Pc${i}` } }) };
  }
  for (let i = 1; i <= 12; i += 1) {
    const id = `V${String(i).padStart(3, '0')}`;
    files[`jornadas/${id}`] = { [`Perfil_${id}.json`]: JSON.stringify({ name: `Persona ${i}` }) };
  }
  const answer = (request: { command: string; path?: string[]; name?: string }) => {
    const path = (request.path ?? []).join('/');
    if (request.command === 'list') {
      const dirs = new Set<string>();
      for (const key of Object.keys(files)) if (key.startsWith(`${path}/`)) dirs.add(key.slice(path.length + 1).split('/')[0]);
      return { entries: [
        ...[...dirs].map(name => ({ name, isDir: true, lastModified: 1, size: 0 })),
        ...Object.keys(files[path] ?? {}).map(name => ({ name, isDir: false, lastModified: 1, size: 10 })),
      ] };
    }
    if (request.command === 'read') {
      const content = files[path]?.[request.name!];
      if (content === undefined) throw new Error(`No existe ${request.name}.`);
      return { content };
    }
    return { result: 'created' };
  };
  const safely = (request: never) => {
    try { return { ok: true, ...answer(request) }; } catch (cause) { return { ok: false, error: (cause as Error).message }; }
  };
  const stats = { calls: 0, writes: 0 };
  let hung = 0;
  vi.stubGlobal('fetch', (_: string, init: { body: string; signal: AbortSignal }) => new Promise((resolve, reject) => {
    stats.calls += 1;
    const body = JSON.parse(init.body) as { command: string; ops?: never[] };
    if (body.command === 'write' || body.ops?.some(op => (op as { command: string }).command === 'write')) stats.writes += 1;
    init.signal.addEventListener('abort', () => reject(new Error('abortado')));
    if (mode.down) return; // nunca responde
    if (hung < (mode.hangFirst ?? 0)) { hung += 1; return; }
    setTimeout(() => resolve({
      text: async () => JSON.stringify(body.command === 'batch' ? { ok: true, results: (body.ops ?? []).map(op => safely(op)) } : safely(body as never)),
    }), latency);
  }));
  return stats;
}

/** Corre la promesa con el reloj falso y devuelve cuántos segundos «virtuales» pasaron. */
async function timed<T>(work: Promise<T>): Promise<{ value: T | null; error: Error | null; seconds: number }> {
  const start = Date.now();
  let value: T | null = null;
  let error: Error | null = null;
  const done = work.then(v => { value = v; }, (e: Error) => { error = e; });
  let finished = false;
  void done.then(() => { finished = true; });
  while (!finished) await vi.advanceTimersByTimeAsync(100);
  return { value, error, seconds: (Date.now() - start) / 1000 };
}

beforeEach(() => {
  vi.useFakeTimers();
  memory.clear();
  saveProfile.mockReset();
  claim.mockReset();
  claim.mockResolvedValue(undefined);
  clearReadCache(); forgetBatchSupport(); forgetRoster();
  vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('primer ingreso del vendedor: velocidad', () => {
  it('con Drive lento (2 s por llamada) entra en 5 llamadas, no en decenas', async () => {
    const stats = slowDrive(2_000);
    const run = await timed(registerWorker('Camilo Nuevo', CODE));
    expect(run.error).toBeNull();
    expect(run.value).toEqual({ id: 'V013', name: 'Camilo Nuevo' });
    expect(stats.calls).toBe(5); // listas, listas+perfiles (2 tandas en paralelo), setups del PC, reservar ID
    expect(run.seconds).toBeLessThanOrEqual(9);
    console.log(`[medido] ingreso nuevo, 2 s/llamada: ${run.seconds} s, ${stats.calls} llamadas`);
  });

  it('con la lectura adelantada mientras escribe el nombre, tocar «Conectar» solo espera la reserva del ID', async () => {
    const stats = slowDrive(2_000);
    prefetchRoster(CODE);
    await vi.advanceTimersByTimeAsync(10_000); // lo que tarda en teclear el nombre
    const callsBefore = stats.calls;
    const run = await timed(registerWorker('Camilo Nuevo', CODE));
    expect(run.error).toBeNull();
    expect(stats.calls - callsBefore).toBe(1);
    expect(run.seconds).toBeLessThanOrEqual(2.2);
    console.log(`[medido] ingreso nuevo con prefetch: ${run.seconds} s tras tocar Conectar`);
  });

  it('un vendedor que ya existe (reinstalación o creado en el PC) entra sin escribir nada', async () => {
    const stats = slowDrive(2_000);
    const run = await timed(registerWorker('persona 5', CODE));
    expect(run.value).toEqual({ id: 'V005', name: 'persona 5' });
    expect(stats.writes).toBe(0);
    const pc = await timed(registerWorker('Vendedor Pc3', CODE));
    expect(pc.value).toMatchObject({ id: 'pc3' });
    console.log(`[medido] reinstalación: ${run.seconds} s`);
  });
});

describe('primer ingreso: Drive caído o tardío', () => {
  it('con Drive caído avisa en menos de 81 s, no guarda nada y deja reintentar', async () => {
    slowDrive(0, { down: true });
    const run = await timed(registerWorker('Camilo', CODE));
    expect(run.error?.message).toContain('Drive tarda en responder');
    expect(run.seconds).toBeLessThanOrEqual(81);
    expect(loadSyncState().folderUri).toBeNull();
    expect(saveProfile).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    // Vuelve la señal: el mismo botón funciona.
    slowDrive(500);
    const again = await timed(registerWorker('Camilo', CODE));
    expect(again.error).toBeNull();
    expect(again.value).toMatchObject({ id: 'V013' });
  });

  it('si la primera respuesta llega tarde, el reintento automático lo resuelve y el estado se completa', async () => {
    const stats = slowDrive(1_000, { hangFirst: 1 });
    const run = await timed(registerWorker('Camilo', CODE));
    expect(run.error).toBeNull();
    expect(run.seconds).toBeGreaterThanOrEqual(40); // esperó el tope de la primera
    expect(run.seconds).toBeLessThan(81);
    expect(stats.writes).toBe(1); // y la reserva se hizo una sola vez
    expect(saveProfile).toHaveBeenCalledWith('V013', 'Camilo');
  });

  it('la escritura del perfil no se repite sola: un fallo no reserva dos números', async () => {
    // Drive lee bien pero la escritura nunca responde.
    const stats = slowDrive(500);
    const ok = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: { body: string; signal: AbortSignal }) => (JSON.parse(init.body).command === 'write'
      ? new Promise((_, reject) => { stats.writes += 1; init.signal.addEventListener('abort', () => reject(new Error('abortado'))); })
      : (ok as (...a: unknown[]) => unknown)(url, init)));
    const run = await timed(registerWorker('Camilo', CODE));
    expect(run.error?.message).toContain('Drive tarda en responder');
    expect(stats.writes).toBe(1);
    expect(saveProfile).not.toHaveBeenCalled();
  });

  it('el candado de identidad se conserva: con ventas sin confirmar de otro ID no cambia de vendedor', async () => {
    slowDrive(500);
    claim.mockRejectedValueOnce(new Error('Este celular tiene ventas sin confirmar del ID "V002". Usa ese ID o avisa al administrador.'));
    const run = await timed(registerWorker('persona 5', CODE));
    expect(run.error?.message).toContain('ventas sin confirmar');
    expect(saveProfile).not.toHaveBeenCalled();
  });
});
