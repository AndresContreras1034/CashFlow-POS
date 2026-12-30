import { beforeEach, describe, expect, it, vi } from 'vitest';

const workday = { export_id: 'exp-1', worker: { id: 'w1', name: 'Ana' }, shift: { opened_at: '2026-12-09T09:00:00-05:00' } };
const inspect = vi.fn();
const pair = vi.fn();
const importSales = vi.fn();

vi.mock('./driveSync.service', () => ({
  ackDriveFiles: vi.fn(async () => undefined),
  buildAcks: vi.fn(() => []),
  fetchDriveFiles: vi.fn(async () => [{ fileName: 'a.json' }]),
  resultOfError: vi.fn(),
  resultOfReport: vi.fn(() => ({})),
  scanDriveNow: vi.fn(),
  toImportFiles: vi.fn(() => []),
  unresolvedExports: vi.fn(async () => new Set()),
}));
vi.mock('./fieldTeam.service', () => ({
  listFieldWorkers: vi.fn(async () => [{ id: 'w1', is_active: true }]),
  loadWorkdayBoard: vi.fn(async () => ({ imported: [] })),
}));
vi.mock('./workdayImport.service', () => ({
  getInventorySnapshot: vi.fn(async () => ({ products: [] })),
  importWorkdaySales: (...args: unknown[]) => importSales(...args),
  inspectWorkdayFile: (...args: unknown[]) => inspect(...args),
  pairWorkdayDevice: (...args: unknown[]) => pair(...args),
  revokeWorkdayDevice: vi.fn(),
}));
vi.mock('../utils/workday', () => ({
  previewImport: vi.fn(() => ({ accepted: [workday], items: [{ fileName: 'a.json', workday }] })),
}));
vi.mock('../utils/workdaySignature', () => ({ unwrapSignedFiles: vi.fn(() => ({ files: [], signedByExportId: new Map() })) }));
vi.mock('../utils/workdaySync', () => ({ expandBundles: vi.fn(() => []), workdayDate: () => '2026-12-09' }));

import { runAutoImport } from './autoImport';
import type { SignatureInspection } from './workdayImport.service';

const signed = (status: SignatureInspection['device_status'], accepted: boolean) => ({
  signed: true, device_id: 'movil-w1', fingerprint: 'ab12', public_key: 'k', device_status: status,
  require_signature: false, accepted, message: '',
});

describe('importación automática', () => {
  vi.stubGlobal('dispatchEvent', vi.fn());
  beforeEach(() => {
    inspect.mockReset(); pair.mockReset(); importSales.mockReset();
    importSales.mockResolvedValue({ replayed: false, imported: [{}], rejected: [] });
  });

  it('un celular nuevo firmado con clave propia no se vincula ni se importa solo', async () => {
    inspect.mockResolvedValue(signed('unpaired', false));
    const result = await runAutoImport(false);
    expect(pair).not.toHaveBeenCalled();
    expect(importSales).not.toHaveBeenCalled();
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0].inspection.device_status).toBe('unpaired');
  });

  it('un celular ya vinculado con la misma clave sigue importando solo', async () => {
    inspect.mockResolvedValue(signed('paired', true));
    const result = await runAutoImport(false);
    expect(pair).not.toHaveBeenCalled();
    expect(importSales).toHaveBeenCalledTimes(1);
    expect(result.saved).toBe(1);
    expect(result.blocked).toHaveLength(0);
  });

  it('tras vincularlo a mano (trustDevice) sí se importa', async () => {
    const { trustDevice } = await import('./autoImport');
    await trustDevice(signed('unpaired', false), 'Ana');
    expect(pair).toHaveBeenCalledWith({ device_id: 'movil-w1', public_key: 'k', label: 'Celular de Ana' });
    inspect.mockResolvedValue(signed('paired', true));
    const result = await runAutoImport(false);
    expect(result.saved).toBe(1);
  });
});
