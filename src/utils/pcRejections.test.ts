import { describe, expect, it } from 'vitest';
import { workdaySyncName, type FolderEntry, type SyncFolder } from './driveSync';
import { readRejections, rejectionAdvice } from './pcRejections';
import type { WorkdayExport } from '../types/workforce';

const workday = { export_id: 'exp-1', worker: { id: 'V001' }, shift: { opened_at: '2026-12-20T08:00:00' } } as WorkdayExport;
const name = workdaySyncName(workday);

const folder = (files: Record<string, Record<string, string>>): SyncFolder => ({
  list: async path => Object.keys(files[path.join('/')] ?? {}).map((file, index): FolderEntry => ({ name: file, isDir: false, lastModified: index, size: 1 })),
  read: async (path, file) => files[path.join('/')][file],
  write: async () => 'created',
});

describe('rechazos del PC', () => {
  it('cada motivo del PC dice qué hacer', () => {
    expect(rejectionAdvice('El celular movil-V001 no está vinculado. Comprueba la huella')).toContain('código de vinculación');
    expect(rejectionAdvice('La firma no corresponde a la clave vinculada para movil-V001.')).toContain('revoque el vínculo anterior');
    expect(rejectionAdvice('El celular movil-V001 fue revocado.')).toContain('revocó');
    expect(rejectionAdvice('Este equipo exige jornadas firmadas y el archivo no trae firma.')).toContain('Actualiza la app');
    expect(rejectionAdvice('export_id reutilizado')).toContain('administrador');
  });

  it('toma la nota más reciente de una jornada sin confirmar', async () => {
    const stem = name.replace('.json', '');
    const found = await readRejections(folder({
      'rechazadas/V001': {
        [`${name}.motivo.txt`]: 'Motivo: fue revocado\n',
        [`${stem}_0a1b2c3d.json.motivo.txt`]: 'Archivo: x\r\nMotivo: no está vinculado\r\n',
        'Jornada_otra.json.motivo.txt': 'Motivo: ajeno\n',
      },
    }), [workday]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ exportId: 'exp-1', day: '2026-12-20', reason: 'no está vinculado' });
  });

  it('no avisa si ya se reenvió o si no hay rechazo', async () => {
    const resent = folder({ 'rechazadas/V001': { [`${name}.motivo.txt`]: 'Motivo: x' }, 'jornadas/V001': { [name]: '{}' } });
    expect(await readRejections(resent, [workday])).toEqual([]);
    expect(await readRejections(folder({}), [workday])).toEqual([]);
  });
});

describe('lista por vendedor', () => {
  it('con varias jornadas del mismo vendedor lista rechazadas y jornadas una sola vez', async () => {
    const other = { export_id: 'exp-2', worker: { id: 'V001' }, shift: { opened_at: '2026-12-19T08:00:00' } } as WorkdayExport;
    const lists: string[] = [];
    const base = folder({
      'rechazadas/V001': { [`${name}.motivo.txt`]: 'Motivo: x', [`${workdaySyncName(other)}.motivo.txt`]: 'Motivo: y' },
    });
    const counting: SyncFolder = { ...base, list: async path => { lists.push(path.join('/')); return base.list(path); } };
    const found = await readRejections(counting, [workday, other]);
    expect(found).toHaveLength(2);
    expect(lists.sort()).toEqual(['jornadas/V001', 'rechazadas/V001']);
  });
});
