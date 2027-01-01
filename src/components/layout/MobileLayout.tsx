import { useSyncExternalStore } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useSettings } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useAction } from '../../hooks/useAction';
import { getWorkerProfile } from '../../utils/workerProfile';
import { useDriveSync } from '../workers/SyncFolderCard';
import { PhoneNotifications } from './PhoneNotifications';
import { SyncAlerts } from '../workers/SyncAlerts';
import { InventoryNotice } from '../workers/InventoryNotice';
import { RouteChangeNotice } from '../workers/RouteChangeNotice';
import brandLogo from '../../assets/mundo-de-sabores-logo.jpg';
import { MobileNav } from './MobileNav';
import { MobileUpdateNotice } from '../updates/MobileUpdateNotice';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { allowedPathsFor, mobileTabs } from './mobileTabs';
import { getNavMode, subscribeNavMode } from '../../utils/navPreference';
import './MobileLayout.css';
import './MobilePolish.css';

const allowedPaths = allowedPathsFor(mobileTabs);

export function MobileLayout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { settings } = useSettings();
  // Solo en escritorio con ventana angosta: el celular no tiene usuarios.
  const { user, logout } = useAuth();
  const closeSession = useAction(async () => { await logout(); return 'Sesión cerrada'; });

  const navMode = useSyncExternalStore(subscribeNavMode, getNavMode, getNavMode);

  useDriveSync();

  const initials = getWorkerProfile().name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toLocaleUpperCase();

  if (!allowedPaths.has(pathname)) {
    return <Navigate to="/workers" replace />;
  }

  return (
    <div className={`mobile-layout${navMode === 'side' ? ' mobile-layout--side' : ''}`}>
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
            disabled={closeSession.state === 'pending'}
            aria-busy={closeSession.state === 'pending'}
            onClick={() => void closeSession.run()}
          >
            {user.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toLocaleUpperCase()}
          </button>
        ) : (
          <span className="mobile-layout__user" aria-hidden="true">{initials}</span>
        )}
      </header>
      {/* Todos los avisos comparten una fila: sueltos se quedaban con la del contenido. */}
      <div className="mobile-layout__notices">
        <MobileUpdateNotice />
        {closeSession.state === 'error' && (
          <p className="mobile-layout__session-error" role="alert">
            {closeSession.message}{' '}
            <button type="button" onClick={() => void closeSession.run()}>Reintentar</button>
          </p>
        )}
        <SyncAlerts />
        <InventoryNotice />
        <RouteChangeNotice />
      </div>
      <main className="mobile-layout__main"><ErrorBoundary label="esta pantalla" resetKey={pathname}>{children}</ErrorBoundary></main>
      <MobileNav tabs={mobileTabs} mode={navMode} />
    </div>
  );
}
