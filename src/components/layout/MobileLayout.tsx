import { Link, Navigate, useLocation } from 'react-router-dom';
import { useSettings } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { getWorkerProfile } from '../../utils/workerProfile';
import { useDriveSync } from '../workers/SyncFolderCard';
import { MOBILE_TABS, MobileTabBar } from './MobileTabBar';
import { PhoneNotifications } from './PhoneNotifications';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import './MobileLayout.css';
import './MobilePolish.css';

const allowedPaths = new Set([...MOBILE_TABS.map(tab => tab.to), '/worker-stores', '/training']);

export function MobileLayout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { settings } = useSettings();
  // Solo en escritorio con ventana angosta: el celular no tiene usuarios.
  const { user, logout } = useAuth();

  useDriveSync();

  const initials = getWorkerProfile().name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toLocaleUpperCase();

  if (!allowedPaths.has(pathname)) {
    return <Navigate to="/workers" replace />;
  }

  return (
    <div className="mobile-layout">
      <header className="mobile-layout__header">
        <Link
          to="/workers"
          className="mobile-layout__home"
          aria-label="Ir a mi perfil y mis tiendas"
        >
          <img className="mobile-layout__logo" src={brandLogo} alt="" />
          <span className="mobile-layout__brand">
            {settings.business_name || 'Mundo de Sabores'}
            <small>Portal de ruta</small>
          </span>
        </Link>
        <PhoneNotifications />
        {user ? (
          <button
            type="button"
            className="mobile-layout__user"
            title={`Cerrar sesión de ${user.name}`}
            aria-label={`Cerrar sesión de ${user.name}`}
            onClick={() => void logout()}
          >
            {user.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toLocaleUpperCase()}
          </button>
        ) : (
          <span className="mobile-layout__user" aria-hidden="true">{initials}</span>
        )}
      </header>
      <main className="mobile-layout__main">{children}</main>
      <MobileTabBar />
    </div>
  );
}
