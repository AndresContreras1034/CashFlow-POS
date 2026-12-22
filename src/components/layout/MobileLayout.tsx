import { Link, NavLink, Navigate, useLocation } from 'react-router-dom';
import { useSettings } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { getWorkerProfile } from '../../utils/workerProfile';
import { useDriveSync } from '../workers/SyncFolderCard';
import { PhoneNotifications } from './PhoneNotifications';
import { SyncAlerts } from '../workers/SyncAlerts';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import './MobileLayout.css';
import './MobilePolish.css';

const tabs = [
  { to: '/workers', label: 'Inicio', icon: 'home' },
  { to: '/sales', label: 'Vender', icon: 'sales' },
  { to: '/inventory', label: 'Inventario', icon: 'inventory' },
  { to: '/sales-history', label: 'Historial', icon: 'history' },
  { to: '/worker-report', label: 'Informes', icon: 'report' },
  { to: '/worker-json', label: 'Hoy', icon: 'json' },
];
const allowedPaths = new Set([...tabs.map(tab => tab.to), '/worker-stores', '/training']);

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
      <SyncAlerts />
      <main className="mobile-layout__main">{children}</main>
      <nav className="mobile-layout__tabs" aria-label="Navegación principal">
        {tabs.map(tab => (
          <NavLink
            key={tab.to}
            to={tab.to}
            className={({ isActive }) => `mobile-layout__tab${isActive ? ' is-active' : ''}`}
          >
            <span className="mobile-layout__tab-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {tab.icon === 'home' && <><path d="m4 11 8-7 8 7" /><path d="M6 10v9a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-9" /><path d="M10 20v-5h4v5" /></>}
                {tab.icon === 'inventory' && <><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" /><path d="m4.5 7.7 7.5 4.4 7.5-4.4M12 12.1V21" /></>}
                {tab.icon === 'sales' && <><circle cx="9" cy="20" r="1.2" /><circle cx="17" cy="20" r="1.2" /><path d="M3 4h2.2l2 11.5h10.6L20 8H6" /></>}
                {tab.icon === 'history' && <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></>}
                {tab.icon === 'report' && <><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></>}
                {tab.icon === 'json' && <><path d="M12 15V4m0 0L8 8m4-4 4 4" /><path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" /></>}
              </svg>
            </span>
            <span>{tab.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
