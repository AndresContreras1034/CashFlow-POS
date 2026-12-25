import { beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceAlreadyPublished, exchangeAdvances, forgetPublishedAdvance, loadPeers, peerSold, type Advance, type AdvanceSale } from './advances';
import { clearReadCache, type SyncFolder } from './driveSync';

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  });
});

const NOW = new Date('2026-12-18T15:00:00Z');
const sale = (key: string, shift: string | null, quantity: number): AdvanceSale =>
  ({ key, shift_id: shift, items: [{ barcode: 'a', quantity }] });
const advance = (worker: string, sales: AdvanceSale[], at = NOW): Advance =>
  ({ format: 'cashflow-advance', format_version: 1, worker_id: worker, generated_at: at.toISOString(), sales });

function folderWith(files: Record<string, string>): SyncFolder {
  return {
    list: async path => path.length === 0
      ? [{ name: 'avances', isDir: true, lastModified: 1, size: 0 }]
      : Object.keys(files).map(name => ({ name, isDir: false, lastModified: 1, size: 1 })),
    read: async (_, name) => files[name],
    write: async (_, name, content) => { files[name] = content; return 'created'; },
  };
}

describe('avances', () => {
  it('resta solo lo que el inventario propio aún no incluye', () => {
    const peers = [advance('b', [
      sale('local-1', null, 1), sale('sale-s1-2', 's1', 2),
      sale('sale-s2-3', 's2', 4), sale('sale-s2-4', 's2', 8), sale('sale-s3-5', 's3', 16),
    ])];
    const counted = { applied: new Set(['s1']), partial: new Set(['s2']), unapplied: new Set(['sale-s2-4']) };
    expect(peerSold(peers, counted, NOW.getTime()).get('a')).toBe(1 + 8 + 16);
  });

  it('publica el propio, lee los demás y no se cuenta a sí mismo', async () => {
    const files = { 'Avance_b.json': JSON.stringify(advance('b', [sale('local-1', null, 3)])) };
    const result = await exchangeAdvances(folderWith(files), 'a', [], { now: NOW, retryDelayMs: -1 });
    expect(Object.keys(files).sort()).toEqual(['Avance_a.json', 'Avance_b.json']);
    expect(result).toEqual({ changed: true, peers: 1 });
    expect(loadPeers(NOW.getTime()).map(peer => peer.worker_id)).toEqual(['b']);
  });

  it('si no puede publicar el propio, igual lee los demás y avisa', async () => {
    const folder = folderWith({ 'Avance_b.json': JSON.stringify(advance('b', [sale('local-1', null, 3)])) });
    folder.write = async () => { throw new Error('sin permiso'); };
    const result = await exchangeAdvances(folder, 'a', [], { now: NOW, retryDelayMs: -1 });
    expect(result.writeError).toEqual(new Error('sin permiso'));
    expect(loadPeers(NOW.getTime())).toHaveLength(1);
  });

  it('un archivo a medias conserva lo anterior y uno viejo se descarta', async () => {
    const files: Record<string, string> = { 'Avance_b.json': JSON.stringify(advance('b', [sale('local-1', null, 3)])) };
    await exchangeAdvances(folderWith(files), 'a', [], { now: NOW, retryDelayMs: -1 });
    files['Avance_b.json'] = '{"format":';
    await exchangeAdvances(folderWith(files), 'a', [], { now: NOW, retryDelayMs: -1 });
    expect(loadPeers(NOW.getTime())).toHaveLength(1);
    const later = new Date(NOW.getTime() + 8 * 86_400_000);
    await exchangeAdvances(folderWith(files), 'a', [], { now: later, retryDelayMs: -1 });
    expect(loadPeers(later.getTime())).toEqual([]);
  });
});

describe('avances hostiles', () => {
  const run = async (files: Record<string, string>) => {
    clearReadCache();
    memory.clear();
    await exchangeAdvances(folderWith(files), 'a', [], { now: NOW, retryDelayMs: -1 });
    return loadPeers(NOW.getTime());
  };

  it('descarta un avance con fecha futura, pero tolera unos minutos de reloj', async () => {
    const future = new Date('2100-01-01T00:00:00Z');
    expect(await run({ 'Avance_b.json': JSON.stringify(advance('b', [sale('local-1', null, 999)], future)) })).toEqual([]);
    const slight = new Date(NOW.getTime() + 5 * 60_000);
    expect(await run({ 'Avance_c.json': JSON.stringify(advance('c', [sale('local-1', null, 1)], slight)) })).toHaveLength(1);
  });

  it('peerSold no cuenta un avance futuro', () => {
    const future = advance('b', [sale('local-1', null, 5)], new Date('2100-01-01T00:00:00Z'));
    const counted = { applied: new Set<string>(), partial: new Set<string>(), unapplied: new Set<string>() };
    expect(peerSold([future], counted, NOW.getTime()).size).toBe(0);
  });

  it('descarta cantidades absurdas, negativas o no numéricas', async () => {
    const bad = (quantity: unknown) => JSON.stringify({ ...advance('b', []), sales: [{ key: 'k', shift_id: null, items: [{ barcode: 'a', quantity }] }] });
    for (const quantity of [1e9, -3, 0, '5', 1.5, null]) {
      expect(await run({ 'Avance_b.json': bad(quantity) })).toEqual([]);
    }
  });

  it('el worker_id debe coincidir con el nombre del archivo', async () => {
    expect(await run({ 'Avance_x.json': JSON.stringify(advance('b', [sale('local-1', null, 1)])) })).toEqual([]);
  });

  it('lo ya guardado se filtra al cargar', () => {
    memory.set('cashflow.mobile.peerAdvances', JSON.stringify([
      advance('b', [sale('k', null, 1)]), advance('c', [sale('k', null, 1)], new Date('2100-01-01T00:00:00Z')),
      advance('d', [sale('k', null, 10 ** 9)]), { basura: true },
    ]));
    expect(loadPeers(NOW.getTime()).map(peer => peer.worker_id)).toEqual(['b']);
  });
});

describe('avance ya publicado', () => {
  it('recuerda lo publicado y detecta una venta nueva', async () => {
    forgetPublishedAdvance();
    const files: Record<string, string> = {};
    const mine = [sale('local-1', null, 1)];
    expect(advanceAlreadyPublished('a', mine, 120_000, NOW.getTime())).toBe(false);
    await exchangeAdvances(folderWith(files), 'a', mine, { now: NOW });
    expect(advanceAlreadyPublished('a', mine, 120_000, NOW.getTime() + 1000)).toBe(true);
    expect(advanceAlreadyPublished('a', [...mine, sale('local-2', null, 1)], 120_000, NOW.getTime() + 1000)).toBe(false);
    expect(advanceAlreadyPublished('a', mine, 120_000, NOW.getTime() + 200_000)).toBe(false);
    expect(advanceAlreadyPublished('b', mine, 120_000, NOW.getTime() + 1000)).toBe(false);
  });

  it('si no se pudo publicar, no se da por publicado', async () => {
    forgetPublishedAdvance();
    const folder = folderWith({});
    folder.write = async () => { throw new Error('sin permiso'); };
    await exchangeAdvances(folder, 'a', [], { now: NOW });
    expect(advanceAlreadyPublished('a', [], 120_000, NOW.getTime())).toBe(false);
  });

  it('lee todos los avances a la vez y no baja el propio ni los que no cambiaron', async () => {
    forgetPublishedAdvance();
    clearReadCache();
    const files = { 'Avance_a.json': '{}', 'Avance_b.json': JSON.stringify(advance('b', [])), 'Avance_c.json': JSON.stringify(advance('c', [])) };
    const reads: string[] = [];
    const folder = folderWith({ ...files });
    const read = folder.read;
    folder.read = async (path, name) => { reads.push(name); return read(path, name); };
    await exchangeAdvances(folder, 'a', [], { now: NOW });
    expect(reads.sort()).toEqual(['Avance_b.json', 'Avance_c.json']);
    await exchangeAdvances(folder, 'a', [], { now: NOW });
    expect(reads).toHaveLength(2);
  });
});
