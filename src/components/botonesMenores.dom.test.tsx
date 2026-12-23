// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../test/dom';

vi.mock('../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('../utils/confirm', () => ({ askConfirm: vi.fn().mockResolvedValue(true) }));
vi.mock('../services/backup.service', () => ({
  addBackupRecipient: vi.fn(), deleteBackupRecipient: vi.fn(), listBackupDeliveries: vi.fn().mockResolvedValue([]),
  listBackupRecipients: vi.fn(), sendBackupTestEmail: vi.fn(), updateBackupRecipient: vi.fn(),
}));
vi.mock('../services/commercialCalendar.service', () => ({
  createCommercialEvent: vi.fn(), deleteCommercialEvent: vi.fn(), listCommercialEvents: vi.fn(), updateCommercialEvent: vi.fn(),
}));

import * as backup from '../services/backup.service';
import * as calendar from '../services/commercialCalendar.service';
import { BackupRecipients } from './backup/BackupRecipients';
import { CommercialEventsSettings } from './settings/CommercialEventsSettings';
import { DeliveryResultsView } from './workers/UnresolvedDeliveryResults';

setupDom();

describe('botones «Quitar/Eliminar» y «Dar por resuelto»', () => {
  it('Quitar destinatario: doble clic borra UNA vez, muestra «Quitando…» y deshabilita', async () => {
    vi.mocked(backup.listBackupRecipients).mockResolvedValue([
      { id: 1, email: 'a@x.co', name: null, active: true, send_attachment: true, created_at: '', updated_at: '' },
    ]);
    let finish!: () => void;
    vi.mocked(backup.deleteBackupRecipient).mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const onToast = vi.fn();
    const u = user();
    render(<BackupRecipients onToast={onToast} />);
    await u.dblClick(await screen.findByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Quitando…/ })).toBeDisabled());
    expect(backup.deleteBackupRecipient).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('a@x.co quitado de la lista', 'success'));
  });

  it('Quitar destinatario con error: avisa y se puede reintentar', async () => {
    vi.mocked(backup.listBackupRecipients).mockResolvedValue([
      { id: 1, email: 'a@x.co', name: null, active: true, send_attachment: true, created_at: '', updated_at: '' },
    ]);
    vi.mocked(backup.deleteBackupRecipient).mockRejectedValueOnce(new Error('falló'));
    const onToast = vi.fn();
    const u = user();
    render(<BackupRecipients onToast={onToast} />);
    await u.click(await screen.findByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining('falló'), 'error'));
    expect(screen.getByRole('button', { name: 'Quitar' })).toBeEnabled();
  });

  it('Eliminar evento («Sí»): doble clic una vez, «Eliminando…» y deshabilitado', async () => {
    vi.mocked(calendar.listCommercialEvents).mockResolvedValue([
      { id: 5, name: 'Día de la madre', kind: 'holiday' as never, rule: 'fixed' as never, event_date: null, month: 5, day: 10, weekday: null, nth: null, prep_days: 7, is_active: true },
    ]);
    let finish!: () => void;
    vi.mocked(calendar.deleteCommercialEvent).mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const onToast = vi.fn();
    const u = user();
    render(<CommercialEventsSettings onToast={onToast} />);
    await u.click(await screen.findByRole('button', { name: 'Eliminar' }));
    await u.dblClick(screen.getByRole('button', { name: 'Sí' }));
    expect(calendar.deleteCommercialEvent).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Eliminando…/ })).toBeDisabled();
    finish();
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Evento comercial eliminado', 'success'));
  });

  it('«Dar por resuelto» que falla conserva el editor y la nota; si va bien lo cierra', async () => {
    const item = {
      id: 3, worker_id: 'e1', worker_name: 'Luis', export_id: 'x', result_key: 'k', sale_id: 41, status: 'delivered',
      reason: 'La venta no existe', result_at: '2026-12-22T15:00:00Z', received_at: '2026-12-23T13:20:00Z',
      resolved_at: null, resolution_note: null,
    } as never;
    const onResolve = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const u = user();
    render(<DeliveryResultsView items={[item]} onResolve={onResolve} />);
    await u.click(screen.getByRole('button', { name: 'Dar por resuelto…' }));
    await u.type(screen.getByLabelText('Nota de la resolución'), 'ya lo revisé');
    await u.click(screen.getByRole('button', { name: 'Dar por resuelto' }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Nota de la resolución')).toHaveValue('ya lo revisé');
    await u.click(screen.getByRole('button', { name: 'Dar por resuelto' }));
    await waitFor(() => expect(screen.queryByLabelText('Nota de la resolución')).toBeNull());
  });
});
