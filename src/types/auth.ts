export type Role = 'cashier' | 'supervisor' | 'admin';

export const ROLE_LABELS: Record<Role, string> = {
  cashier: 'Cajero',
  supervisor: 'Supervisor',
  admin: 'Administrador',
};

const ROLE_RANK: Record<Role, number> = { cashier: 0, supervisor: 1, admin: 2 };

/** `true` si `role` tiene al menos los privilegios de `required`. */
export function hasRole(role: Role | null | undefined, required: Role): boolean {
  return role != null && ROLE_RANK[role] >= ROLE_RANK[required];
}

export interface SessionUser {
  id: number;
  name: string;
  role: Role;
}

export interface UserSummary extends SessionUser {
  is_active: boolean;
}

export interface AuthStatus {
  needs_setup: boolean;
  user: SessionUser | null;
  users: UserSummary[];
}

export interface CreateUserDto {
  name: string;
  role: Role;
  pin: string;
}

export interface UpdateUserDto {
  name?: string;
  role?: Role;
  is_active?: boolean;
  pin?: string;
}
