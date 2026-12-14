import { describe, expect, it } from 'vitest';
import { parseWorkerSetup } from './workerSetupFile';

const file = (patch: Record<string, unknown> = {}) => JSON.stringify({
  format: 'cashflow-worker-setup',
  format_version: 1,
  worker: { id: ' w1 ', name: 'Andrés Rojas' },
  admin_email: 'a@b.com',
  business_name: 'Negocio',
  ...patch,
});

describe('parseWorkerSetup', () => {
  it('lee el archivo del PC, con o sin correo', () => {
    expect(parseWorkerSetup(file())).toEqual({
      worker: { id: 'w1', name: 'Andrés Rojas' }, adminEmail: 'a@b.com', businessName: 'Negocio', businessPhone: '',
    });
    expect(parseWorkerSetup(file({ admin_email: null })).adminEmail).toBeNull();
  });

  it('el teléfono del negocio es opcional', () => {
    expect(parseWorkerSetup(file({ business_phone: ' 601 000 0000 ' })).businessPhone).toBe('601 000 0000');
    expect(parseWorkerSetup(file({ business_phone: null })).businessPhone).toBe('');
  });

  it('rechaza lo que no es una configuración válida', () => {
    expect(() => parseWorkerSetup('')).toThrow('vacío');
    expect(() => parseWorkerSetup('{')).toThrow('No se pudo leer');
    expect(() => parseWorkerSetup(file({ format: 'otro' }))).toThrow('no es una configuración');
    expect(() => parseWorkerSetup(file({ format_version: 2 }))).toThrow('más nueva');
    expect(parseWorkerSetup(file({ worker: { id: 'x'.repeat(100), name: 'A' } })).worker.id).toHaveLength(100);
    expect(() => parseWorkerSetup(file({ worker: { id: 'x'.repeat(101), name: 'A' } }))).toThrow('inválidos');
    expect(() => parseWorkerSetup(file({ worker: { id: 'w1', name: 'x'.repeat(101) } }))).toThrow('inválidos');
    expect(() => parseWorkerSetup(file({ worker: { id: 'w1', name: ' ' } }))).toThrow('inválidos');
    expect(() => parseWorkerSetup(file({ admin_email: 'admin' }))).toThrow('inválidos');
  });
});
