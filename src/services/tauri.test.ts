import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { tauriInvoke } = vi.hoisted(() => ({ tauriInvoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauriInvoke }));

import {
  invoke,
  isReadOnlyCommand,
  parsePermissionError,
  setAuthorizer,
  setSessionLostHandler,
} from './tauri';

const DENIED = 'PERMISO_REQUERIDO:supervisor: Esta acción requiere autorización de un supervisor.';

describe('parsePermissionError', () => {
  it('lee el rol y el mensaje', () => {
    expect(parsePermissionError(DENIED)).toEqual({
      role: 'supervisor',
      message: 'Esta acción requiere autorización de un supervisor.',
    });
  });

  it('ignora otros errores y roles desconocidos', () => {
    expect(parsePermissionError('Stock insuficiente')).toBeNull();
    expect(parsePermissionError('PERMISO_REQUERIDO:root: x')).toBeNull();
    expect(parsePermissionError(new Error(DENIED))).toBeNull();
  });
});

describe('isReadOnlyCommand', () => {
  it('distingue consultas de acciones', () => {
    expect(isReadOnlyCommand('list_sales')).toBe(true);
    expect(isReadOnlyCommand('get_dashboard_kpis')).toBe(true);
    expect(isReadOnlyCommand('void_sale')).toBe(false);
    expect(isReadOnlyCommand('export_inventory')).toBe(false);
  });
});

describe('invoke', () => {
  const authorizer = vi.fn<(request: unknown) => Promise<boolean>>();
  const sessionLost = vi.fn();

  beforeEach(() => {
    tauriInvoke.mockReset();
    authorizer.mockReset();
    sessionLost.mockReset();
    setAuthorizer(authorizer);
    setSessionLostHandler(sessionLost);
  });

  afterEach(() => {
    setAuthorizer(null);
    setSessionLostHandler(null);
  });

  it('pasa la llamada tal cual, sin argumentos si no los hay', async () => {
    tauriInvoke.mockResolvedValue('ok');
    await expect(invoke('get_debt_options')).resolves.toBe('ok');
    expect(tauriInvoke).toHaveBeenCalledWith('get_debt_options');
    await invoke('get_sale', { id: 3 });
    expect(tauriInvoke).toHaveBeenLastCalledWith('get_sale', { id: 3 });
  });

  it('pide autorización para una acción y la repite si se concede', async () => {
    tauriInvoke.mockRejectedValueOnce(DENIED).mockResolvedValueOnce('anulada');
    authorizer.mockResolvedValue(true);

    await expect(invoke('void_sale', { id: 9 })).resolves.toBe('anulada');
    expect(authorizer).toHaveBeenCalledWith({
      command: 'void_sale',
      role: 'supervisor',
      message: 'Esta acción requiere autorización de un supervisor.',
    });
    expect(tauriInvoke).toHaveBeenCalledTimes(2);
    expect(tauriInvoke).toHaveBeenLastCalledWith('void_sale', { id: 9 });
  });

  it('no repite la acción si se cancela la autorización', async () => {
    tauriInvoke.mockRejectedValueOnce(DENIED);
    authorizer.mockResolvedValue(false);

    await expect(invoke('void_sale', { id: 9 })).rejects.toBe('Acción cancelada: no se autorizó.');
    expect(tauriInvoke).toHaveBeenCalledTimes(1);
  });

  it('en consultas no abre el cuadro de PIN: devuelve el mensaje', async () => {
    tauriInvoke.mockRejectedValueOnce(DENIED);

    await expect(invoke('list_audit_events')).rejects.toBe(
      'Esta acción requiere autorización de un supervisor.',
    );
    expect(authorizer).not.toHaveBeenCalled();
  });

  it('avisa cuando el backend ya no tiene sesión', async () => {
    tauriInvoke.mockRejectedValueOnce('SESION_REQUERIDA: Inicia sesión para continuar.');

    await expect(invoke('create_sale', {})).rejects.toBe('Inicia sesión para continuar.');
    expect(sessionLost).toHaveBeenCalledTimes(1);
  });

  it('deja pasar los demás errores sin tocarlos', async () => {
    const original = new Error('se cayó la base');
    tauriInvoke.mockRejectedValueOnce(original);

    await expect(invoke('create_sale', {})).rejects.toBe(original);
    expect(authorizer).not.toHaveBeenCalled();
    expect(sessionLost).not.toHaveBeenCalled();
  });
});
