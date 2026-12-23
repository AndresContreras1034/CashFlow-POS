// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom } from '../../test/dom';

vi.mock('../../services/backup.service', () => ({
  addBackupRecipient: vi.fn(),
  deleteBackupRecipient: vi.fn(),
  listBackupDeliveries: vi.fn(),
  listBackupRecipients: vi.fn(),
  sendBackupTestEmail: vi.fn(),
  updateBackupRecipient: vi.fn(),
}));

import * as backup from '../../services/backup.service';
import { BackupRecipients } from './BackupRecipients';

setupDom();

describe('Destinatarios de copia: «Quitar»', () => {
  beforeEach(() => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(backup.listBackupDeliveries).mockResolvedValue([]);
    vi.mocked(backup.listBackupRecipients).mockResolvedValue([
      { id: 3, email: 'a@b.co', name: null, active: true, send_attachment: true, created_at: '', updated_at: '' },
    ]);
  });

  it('dos toques borran UNA vez y el botón dice «Quitando…» mientras corre', async () => {
    let finish!: () => void;
    vi.mocked(backup.deleteBackupRecipient).mockReturnValue(new Promise<void>(r => { finish = r; }) as never);
    render(<BackupRecipients onToast={vi.fn()} />);
    const button = await screen.findByRole('button', { name: 'Quitar' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByRole('button', { name: 'Quitando…' })).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Quitar' })).toBeEnabled());
    expect(backup.deleteBackupRecipient).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledTimes(1);
  });
});
