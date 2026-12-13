import React, { useCallback } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { useAuth } from '../context/AuthContext';
import { hasRole, type Role } from '../types/auth';
import { isMobileApp } from '../utils/mobileMode';

/**
 * Rol mínimo para ver cada sección. Es solo para no mostrar pantallas que no
 * servirían: la protección real está en el backend (permissions.rs).
 * Las secciones de cajero pueden tener acciones de supervisor; esas piden
 * autorización con PIN al usarlas.
 */
export const ROUTE_ROLES: Record<string, Role> = {
  '/inventory': 'cashier',
  '/stocktake': 'cashier',
  '/sales': 'cashier',
  '/sales-history': 'cashier',
  '/cash': 'cashier',
  '/customers': 'cashier',
  '/debts': 'cashier',
  '/training': 'cashier',
  '/suppliers': 'supervisor',
  '/workers': 'supervisor',
  '/reports': 'supervisor',
  '/audit': 'supervisor',
  '/settings': 'admin',
  '/developer': 'admin',
};

export function roleForPath(path: string): Role {
  const section = `/${path.split('/')[1] ?? ''}`;
  return ROUTE_ROLES[section] ?? 'admin';
}

/** Devuelve si el usuario actual puede ver una ruta. Sin control de usuarios
 * (celular, navegador) todo es visible. */
export function useRouteAccess(): (path: string) => boolean {
  const role = useAuth().user?.role;
  return useCallback(
    (path: string) => isMobileApp() || !isTauri() || hasRole(role, roleForPath(path)),
    [role],
  );
}

const ROLE_PLURALS: Record<Role, string> = {
  cashier: 'cajeros',
  supervisor: 'supervisores',
  admin: 'administradores',
};

export const RequireRole: React.FC<{ role: Role; children: React.ReactNode }> = ({ role, children }) => {
  const { user } = useAuth();
  if (isMobileApp() || !isTauri() || hasRole(user?.role, role)) return <>{children}</>;
  return (
    <div className="auth-forbidden" role="alert">
      <h1>Sin permiso</h1>
      <p>Esta sección es solo para {ROLE_PLURALS[role]}{role === 'admin' ? '' : ' o superior'}.</p>
    </div>
  );
};
