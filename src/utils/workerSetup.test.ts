import { describe, expect, it } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from './testing/workdayFixtures';
import { previewImport } from './workday';
import { buildWorkerSetup, similarWorkerId, workerSetupFileName } from './workerSetup';

describe('archivo de configuración del vendedor', () => {
  const worker = { id: 'w1', name: 'Andrés', role: 'Vendedor', is_active: true };

  it('lleva exactamente los campos acordados con el celular', () => {
    expect(buildWorkerSetup(worker, { email: ' a@b.com ', business_name: 'Negocio' })).toStrictEqual({
      format: 'cashflow-worker-setup',
      format_version: 1,
      worker: { id: 'w1', name: 'Andrés' },
      admin_email: 'a@b.com',
      business_name: 'Negocio',
    });
    expect(buildWorkerSetup(worker, { email: '  ', business_name: 'N' }).admin_email).toBeNull();
  });

  it('lleva el teléfono solo si Ajustes tiene uno', () => {
    const business = { email: null, business_name: 'N' };
    expect(buildWorkerSetup(worker, { ...business, phone: ' 601 000 0000 ' }).business_phone).toBe('601 000 0000');
    for (const phone of [undefined, null, '  ']) {
      expect(buildWorkerSetup(worker, { ...business, phone })).not.toHaveProperty('business_phone');
    }
  });

  it('usa un nombre de archivo válido', () => {
    const day = new Date(2026, 11, 15, 9, 0);
    expect(workerSetupFileName({ id: 'w1', name: 'Juan Pérez' }, day)).toBe('Configuracion_2026-12-15_Juan-Perez.json');
    expect(workerSetupFileName({ id: 'a/b:c', name: ' ' }, day)).toBe('Configuracion_2026-12-15_a-b-c.json');
  });

  it('reconoce IDs que solo difieren en mayúsculas, espacios o ceros', () => {
    for (const id of ['W1', ' w1 ', 'w 1', 'w01', 'W001']) expect(similarWorkerId(id, ['w1'])).toBe('w1');
    for (const id of ['w1', 'w10', 'w2', 'x1']) expect(similarWorkerId(id, ['w1'])).toBeNull();
    expect(similarWorkerId('0', ['00'])).toBe('00');
  });

  it('avisa en la vista previa sin rechazar la jornada', () => {
    const workday = MOCK_INITIAL_WORKDAYS[0];
    const known = workday.worker.id.toUpperCase();
    const preview = previewImport([{ fileName: 'a.json', raw: workday }], [], [], { registeredWorkerIds: [known] });
    expect(preview.items[0].status).toBe('ready');
    expect(preview.items[0].warnings[0]).toContain(`se parece a «${known}»`);
    const same = previewImport([{ fileName: 'a.json', raw: workday }], [], [], { registeredWorkerIds: [workday.worker.id] });
    expect(same.items[0].warnings.join()).not.toContain('se parece');
  });
});
