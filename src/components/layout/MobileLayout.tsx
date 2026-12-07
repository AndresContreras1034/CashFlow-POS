import { Link, NavLink, Navigate, useLocation } from 'react-router-dom';
import { useSettings } from '../../context/AppContext';
import brandLogo from '../../assets/mundo-de-sabores-logo.png';
import './MobileLayout.css';

const tabs = [
  { to: '/inventory', label: 'Inventario', icon: '▦' },
  { to: '/sales', label: 'Ventas', icon: '$' },
  { to: '/sales-history', label: 'Historial', icon: '◷' },
  { to: '/worker-report', label: 'Informe', icon: '▤' },
  { to: '/worker-json', label: 'JSON', icon: '⇅' },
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
          <span className="mobile-layout__brand">{settings.business_name || 'Mundo de Sabores'}</span>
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
            <span className="mobile-layout__tab-icon" aria-hidden="true">{tab.icon}</span>
            <span>{tab.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
