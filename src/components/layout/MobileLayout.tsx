import { Link, NavLink, Navigate, useLocation } from 'react-router-dom';
import { useSettings } from '../../context/AppContext';
import brandLogo from '../../assets/mundo-de-sabores-logo.png';
import './MobileLayout.css';
import './MobilePolish.css';

const tabs = [
  { to: '/inventory', label: 'Inventario', icon: 'inventory' },
  { to: '/sales', label: 'Ventas', icon: 'sales' },
  { to: '/sales-history', label: 'Historial', icon: 'history' },
  { to: '/worker-report', label: 'Informe', icon: 'report' },
  { to: '/worker-json', label: 'Jornada', icon: 'json' },
];
const allowedPaths = new Set([...tabs.map(tab => tab.to), '/workers', '/worker-stores']);

export function MobileLayout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { settings } = useSettings();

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
            <small>PORTAL DE RUTA</small>
          </span>
        </Link>
      </header>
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
                {tab.icon === 'inventory' && <><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" /><path d="m4.5 7.7 7.5 4.4 7.5-4.4M12 12.1V21" /></>}
                {tab.icon === 'sales' && <><path d="M12 3v18" /><path d="M17 7.5c0-1.7-1.7-3-4.5-3S8 5.7 8 7.3s1.2 2.5 4.5 3.2 4.5 1.6 4.5 3.4-1.7 3.3-4.5 3.3S8 15.8 8 14" /></>}
                {tab.icon === 'history' && <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></>}
                {tab.icon === 'report' && <><path d="M7 3.5h8l4 4V20a1 1 0 0 1-1 1H7a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2Z" /><path d="M14.5 3.8V8H19M8.5 12h7M8.5 16h7" /></>}
                {tab.icon === 'json' && <><path d="M8 5H6a2 2 0 0 0-2 2v2a3 3 0 0 1-2 3 3 3 0 0 1 2 3v2a2 2 0 0 0 2 2h2M16 5h2a2 2 0 0 1 2 2v2a3 3 0 0 0 2 3 3 3 0 0 0-2 3v2a2 2 0 0 1-2 2h-2" /><path d="m10 15 4-6" /></>}
              </svg>
            </span>
            <span>{tab.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
