import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkdayExport } from '../types/workforce';
import { signWorkdays } from './signedWorkday';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const workday = (id: string) => ({ schema_version: 1, export_id: id }) as unknown as WorkdayExport;

describe('signWorkdays', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (_command: string, args: { workdayJson: string }) => ({
      payload: args.workdayJson,
    }));
  });

  it('firma el texto exacto de una sola jornada', async () => {
    const file = await signWorkdays([workday('exp-1')]);

    expect(invoke).toHaveBeenCalledWith('sign_workday', {
      workdayJson: '{"schema_version":1,"export_id":"exp-1"}',
    });
    expect(file).toEqual({ payload: '{"schema_version":1,"export_id":"exp-1"}' });
  });

  it('firma cada día por separado y conserva el orden', async () => {
    const file = await signWorkdays([workday('exp-1'), workday('exp-2')]);

    expect(file).toEqual({
      workdays: [
        { payload: '{"schema_version":1,"export_id":"exp-1"}' },
        { payload: '{"schema_version":1,"export_id":"exp-2"}' },
      ],
    });
  });

  it('no entrega un archivo sin firmar si la firma falla', async () => {
    invoke.mockRejectedValue('La clave de firma de este celular está dañada');

    await expect(signWorkdays([workday('exp-1')])).rejects.toContain('dañada');
  });
});
