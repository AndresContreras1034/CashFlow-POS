import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkdayExport } from '../types/workforce';
import { isEmail, shareWorkdays, workdayFileName } from './workdayFile';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const workday = (id: string, workerId = 'w1') => ({
  export_id: id,
  worker: { id: workerId, name: 'Andrés Rojas' },
  shift: { opened_at: '2026-12-09T08:00:00-05:00' },
}) as unknown as WorkdayExport;

describe('archivo de jornada', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (command: string, args: { workdayJson?: string }) =>
      command === 'sign_workday' ? { payload: args.workdayJson } : undefined);
  });

  it('lleva la fecha de la jornada y la hora de guardado', () => {
    expect(workdayFileName([workday('a')], new Date(2026, 11, 9, 18, 5, 7)))
      .toBe('Jornada_2026-12-09_18-05_Andres-Rojas.json');
  });

  it('comparte las jornadas firmadas, con el correo del administrador', async () => {
    await shareWorkdays([workday('a', 'vendedor 1')], ' admin@ejemplo.com ');

    const [command, args] = invoke.mock.calls[invoke.mock.calls.length - 1] as [string, Record<string, string>];
    expect(command).toBe('share_file');
    expect(args.fileName).toMatch(/^Jornada_2026-12-09_\d{2}-\d{2}_Andres-Rojas\.json$/);
    expect(JSON.parse(args.content).payload).toContain('"export_id":"a"');
    expect(args.subject).toBe('Jornada de Andrés Rojas - 2026-12-09');
    expect(args.email).toBe('admin@ejemplo.com');
  });

  it('no precarga un correo mal escrito', async () => {
    await shareWorkdays([workday('a')], 'admin');

    expect(invoke.mock.calls[invoke.mock.calls.length - 1][1]).toMatchObject({ email: null });
    expect(isEmail('a@b.co')).toBe(true);
  });
});
