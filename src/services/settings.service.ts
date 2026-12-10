import { invoke } from '@tauri-apps/api/core';
import type { AppSettings, UpdateSettingsDto } from '../types';
import { isMobileApp } from '../utils/mobileMode';

export const getSettings = async (): Promise<AppSettings> => {
  if (isMobileApp()) {
    const mobile = await import('./mobileApp.service');
    return mobile.getSettings();
  }
  return invoke('get_settings');
};

export const updateSettings = (dto: UpdateSettingsDto): Promise<AppSettings> =>
  invoke('update_settings', { dto });