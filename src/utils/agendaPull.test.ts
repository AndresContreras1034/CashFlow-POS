import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearReadCache, pullFromFolder, type SyncFolder } from './driveSync';
import { parseAgenda } from './agenda';

function folderOf(files: Record<string, string>): SyncFolder {
  return {
    async list(path) {
      const prefix = path.length ? `${path.join('/')}/` : '';
      return Object.keys(files).filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(k => ({ name: k.slice(prefix.length), isDir: false, lastModified: 1, size: files[k].length }));
    },
    async read(path, name) { return files[[...path, name].join('/')]; },
    async write() { return 'created'; },
  };
}
const agendaText = (workerId = 'w-1') => JSON.stringify({ version: 1, workerId, role: 'seller', updatedAt: '2026-12-21T10:00:00-05:00', weeks: { '1': [{ id: 'a', kind: 'task', text: 'x', position: 1 }] } });
const deps = (extra: Record<string, unknown> = {}) => ({
  workerId: 'w-1', currentSnapshotId: async () => undefined as string | undefined,
  applyInventory: vi.fn(async () => ({ generatedOn: '2026-12-14', updated: 1 })), applySetup: vi.fn(() => true), ...extra,
});

beforeEach(() => clearReadCache());

describe('descarga de agenda.json', () => {
  it('un PC viejo sin agenda: no pasa nada y la sincronización queda igual', async () => {
    const applyAgenda = vi.fn(async () => 'applied' as const);
    const result = await pullFromFolder(folderOf({ 'configuracion/w-1/Configuracion_a.json': '{}' }), deps({ applyAgenda }));
    expect(result.agenda).toBe('missing');
    expect(result.setup).toBe('applied');
    expect(result.errors).toEqual([]);
    expect(applyAgenda).not.toHaveBeenCalled();
  });

  it('sin applyAgenda (celular sin la función) no se toca nada', async () => {
    const result = await pullFromFolder(folderOf({ 'configuracion/w-1/agenda.json': agendaText() }), deps());
    expect(result.agenda).toBeUndefined();
  });

  it('baja la agenda de configuracion/<id>/ junto a la configuración', async () => {
    const seen: string[] = [];
    const applyAgenda = vi.fn(async (text: string) => { seen.push(text); return 'applied' as const; });
    const result = await pullFromFolder(folderOf({
      'configuracion/w-1/Configuracion_a.json': '{}', 'configuracion/w-1/agenda.json': agendaText(),
    }), deps({ applyAgenda }));
    expect(result.agenda).toBe('applied');
    expect(parseAgenda(seen[0]).agenda.workerId).toBe('w-1');
  });

  it('una agenda de otro trabajador en carpeta compartida se ignora', async () => {
    const applyAgenda = vi.fn(async () => false as const);
    const result = await pullFromFolder(folderOf({ 'inventario/agenda.json': agendaText('w-9') }), deps({ applyAgenda }));
    expect(result.agenda).toBe('missing');
  });

  it('una agenda dañada no es falla de sincronización: va aparte', async () => {
    const applyAgenda = vi.fn(async (text: string) => { parseAgenda(text); return 'applied' as const; });
    const result = await pullFromFolder(folderOf({ 'configuracion/w-1/agenda.json': '{roto' }), deps({ applyAgenda }));
    expect(result.agenda).toBe('error');
    expect(result.agendaError).toMatch(/JSON/);
    expect(result.errors).toEqual([]);
    expect(result.setup).toBe('missing');
  });
});
