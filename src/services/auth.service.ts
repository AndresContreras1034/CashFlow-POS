import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { invoke } from './tauri';
import type {
  AuthStatus,
  CreateUserDto,
  SessionUser,
  UpdateUserDto,
  UserSummary,
} from '../types/auth';

// Entrada, salida y autorización van directo a Tauri: no deben disparar
// el cuadro de autorización ni el aviso de sesión perdida.

export function getAuthStatus(): Promise<AuthStatus> {
  return tauriInvoke('auth_status');
}

export function setupFirstAdmin(name: string, pin: string): Promise<SessionUser> {
  return tauriInvoke('auth_setup', { dto: { name, pin } });
}

export function login(userId: number, pin: string): Promise<SessionUser> {
  return tauriInvoke('auth_login', { dto: { user_id: userId, pin } });
}

export function logout(): Promise<void> {
  return tauriInvoke('auth_logout');
}

export function authorize(command: string, userId: number, pin: string): Promise<void> {
  return tauriInvoke('auth_authorize', { dto: { command, user_id: userId, pin } });
}

export function changeOwnPin(currentPin: string, newPin: string): Promise<void> {
  return invoke('auth_change_own_pin', { dto: { current_pin: currentPin, new_pin: newPin } });
}

export function listUsers(): Promise<UserSummary[]> {
  return invoke('list_users');
}

export function createUser(dto: CreateUserDto): Promise<UserSummary> {
  return invoke('create_user', { dto });
}

export function updateUser(id: number, dto: UpdateUserDto): Promise<UserSummary> {
  return invoke('update_user', { id, dto });
}
