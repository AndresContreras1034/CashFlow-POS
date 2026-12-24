import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));

import { SilentWorkersNotice } from './SilentWorkersNotice';
import { silentText } from '../../utils/silentWorkers';

const worker = (hours: number | null) => ({ worker_id: 'a', name: 'Ana', stores: 2, last_signal_at: null, hours_silent: hours });

describe('aviso de celular sin señal', () => {
  it('no pinta nada mientras no haya avisos', () => {
    expect(renderToStaticMarkup(<SilentWorkersNotice />)).toBe('');
  });

  it('redacta horas, días y «nunca»', () => {
    expect(silentText(worker(30))).toBe('Ana: sin señal desde hace 30 h');
    expect(silentText(worker(72))).toBe('Ana: sin señal desde hace 3 días');
    expect(silentText(worker(null))).toBe('Ana: aún no ha mandado nada al PC');
  });
});
