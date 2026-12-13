import { invoke } from '@tauri-apps/api/core';
import type { AppUser, AuthStatus, SessionUser } from '../types/auth';

export const getAuthStatus = (): Promise<AuthStatus> => invoke('auth_status');

export const setupAdmin = (dto: {
  username: string;
  display_name: string;
  password: string;
}): Promise<SessionUser> => invoke('auth_setup', { dto });

export const login = (dto: { username: string; password: string }): Promise<SessionUser> =>
  invoke('auth_login', { dto });

export const logout = (): Promise<void> => invoke('auth_logout');

export const changePassword = (dto: {
  current_password: string;
  new_password: string;
}): Promise<void> => invoke('auth_change_password', { dto });

export const listUsers = (): Promise<AppUser[]> => invoke('auth_list_users');

export const createUser = (dto: {
  username: string;
  display_name: string;
  password: string;
}): Promise<AppUser> => invoke('auth_create_user', { dto });

export const setUserActive = (dto: { id: number; is_active: boolean }): Promise<AppUser> =>
  invoke('auth_set_user_active', { dto });

export const resetUserPassword = (dto: { id: number; new_password: string }): Promise<void> =>
  invoke('auth_reset_user_password', { dto });
