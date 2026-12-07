import { invoke } from '@tauri-apps/api/core';
import type { AppSettings, UpdateSettingsDto } from '../types';
import { isMobileMockEnabled } from '../utils/mobileMode';

export const getSettings = async (): Promise<AppSettings> => {
  if (isMobileMockEnabled()) {
    const mock = await import('./mobileMock.service');
    return mock.getMobileMockSettings();
  }
  return invoke('get_settings');
};

export const updateSettings = (dto: UpdateSettingsDto): Promise<AppSettings> =>
  invoke('update_settings', { dto });