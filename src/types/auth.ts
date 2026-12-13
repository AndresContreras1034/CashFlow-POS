export interface SessionUser {
  id: number;
  username: string;
  display_name: string;
}

export interface AuthStatus {
  /** No existe ningún usuario: hay que crear el administrador. */
  setup_required: boolean;
  user: SessionUser | null;
}

export interface AppUser {
  id: number;
  username: string;
  display_name: string;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  last_login_at: string | null;
}
