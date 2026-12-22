import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useSlidingIndicator } from '../../hooks/useSlidingIndicator';
import { nextFocusIndex, trapTabIndex, useSidebarLayout, type SidebarLayout } from './sidebarLayout';
import { Modal } from '../ui/Modal';
import { useSettings } from '../../context/AppContext';
import {
  NAVIGATION_SHORTCUTS,
  onNavigationShortcutsChanged,
  onNavigationVisibilityChanged,
  readNavigationShortcuts,
  readNavigationVisibility,
  type NavigationVisibility,
} from '../../utils/shortcuts';
import { NavIcon } from './NavIcon';
import { BackupStatusBadge } from '../backup/BackupStatusBadge';
import { useAuth } from '../auth/AuthGate';
import '../auth/AuthGate.css';
import brandLogo from '../../assets/mundo-de-sabores-logo.png';
import { Notifications } from './Notifications';
import { SyncStatusBadge } from './SyncStatusBadge';
import './Sidebar.css';

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';
const focusables = (root: HTMLElement | null): HTMLElement[] =>
  root ? Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)) : [];

/** Menú de usuario: se despliega como una cortina que cae, con ítems en cascada (máx. 8). */
const SidebarUserMenu: React.FC<{ onOpenTerms: () => void }> = ({ onOpenTerms }) => {
  const { user, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    focusables(menuRef.current)[0]?.focus();
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const items = focusables(menuRef.current);
    const next = nextFocusIndex(event.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (next !== null) {
      event.preventDefault();
      items[next]?.focus();
    }
  };

  const item = (index: number) => ({ '--i': Math.min(index, 7) }) as React.CSSProperties;

  return (
    <div className="sidebar-session" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="sidebar-user-trigger"
        aria-expanded={open}
        aria-controls={menuId}
        aria-haspopup="true"
        title={`${user.display_name} (${user.username})`}
        onClick={() => setOpen(value => !value)}
      >
        <span className="sidebar-user-avatar" aria-hidden="true">
          {user.display_name.trim().charAt(0).toUpperCase() || '?'}
        </span>
        <span className="sidebar-session-user">{user.display_name}</span>
        <svg className="sidebar-user-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
      </button>
      <div
        id={menuId}
        ref={menuRef}
        className="sidebar-curtain"
        data-open={open ? 'true' : 'false'}
        role="group"
        aria-label="Menú de usuario"
        hidden={!open}
        onKeyDown={onMenuKeyDown}
      >
        <button
          type="button"
          className="sidebar-curtain-item"
          style={item(0)}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void logout().finally(() => setBusy(false));
          }}
        >
          Cerrar sesión
        </button>
        <button
          type="button"
          className="sidebar-curtain-item"
          style={item(1)}
          onClick={() => {
            close(false);
            onOpenTerms();
          }}
        >
          Términos y condiciones
        </button>
        <a className="sidebar-curtain-item" style={item(2)} href="tel:+573012249460">
          Contacto: 301 224 9460
        </a>
      </div>
    </div>
  );
};



/** Componente aparte: así el reloj no redibuja todo el menú cada segundo. */
const SidebarClock: React.FC<{ timezone: string }> = ({ timezone }) => {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let interval: number | undefined;
    let timeout: number | undefined;
    const updateClock = () => setNow(new Date());
    const startClock = () => {
      updateClock();
      if (timeout !== undefined) window.clearTimeout(timeout);
      if (interval !== undefined) window.clearInterval(interval);
      const delayToNextSecond = 1_000 - (Date.now() % 1_000);
      timeout = window.setTimeout(() => {
        timeout = undefined;
        updateClock();
        interval = window.setInterval(updateClock, 1_000);
      }, delayToNextSecond);
    };

    startClock();
    document.addEventListener('visibilitychange', startClock);
    return () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
      if (interval !== undefined) window.clearInterval(interval);
      document.removeEventListener('visibilitychange', startClock);
    };
  }, []);

  const dateLabel = new Intl.DateTimeFormat('es-CO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: timezone,
  }).format(now);
  const timeLabel = new Intl.DateTimeFormat('es-CO', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).format(now);

  return (
    <>
      <div className="sidebar-date" aria-label={`Fecha: ${dateLabel}`}>
        {dateLabel.charAt(0).toUpperCase() + dateLabel.slice(1)}
      </div>
      <time className="sidebar-clock" aria-label={`Hora: ${timeLabel}`}>
        {timeLabel}
      </time>
    </>
  );
};

export const Sidebar: React.FC<{ layout?: SidebarLayout }> = ({ layout }) => {
  const ownLayout = useSidebarLayout();
  const { narrow, collapsed, drawerOpen, toggle, closeDrawer } = layout ?? ownLayout;
  const panelRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const { settings } = useSettings();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [shortcuts, setShortcuts] = useState(() => {
    try {
      return readNavigationShortcuts();
    } catch (error) {
      console.error('No se pudieron leer los atajos:', error);
      return {};
    }
  });
  const [navigationVisibility, setNavigationVisibility] = useState<NavigationVisibility>(() => {
    try {
      return readNavigationVisibility();
    } catch (error) {
      console.error('No se pudo leer la visibilidad del menú:', error);
      return {};
    }
  });

  const refreshShortcuts = useCallback(() => {
    try {
      setShortcuts(readNavigationShortcuts());
    } catch (error) {
      console.error('No se pudieron leer los atajos:', error);
    }
  }, []);

  useEffect(() => onNavigationShortcutsChanged(refreshShortcuts), [refreshShortcuts]);

  const refreshNavigationVisibility = useCallback(() => {
    try {
      setNavigationVisibility(readNavigationVisibility());
    } catch (error) {
      console.error('No se pudo leer la visibilidad del menú:', error);
    }
  }, []);

  useEffect(
    () => onNavigationVisibilityChanged(refreshNavigationVisibility),
    [refreshNavigationVisibility],
  );

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (document.body.hasAttribute('data-tour-active')) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      ) {
        return;
      }

      const key = event.key.toUpperCase();
      const destination = NAVIGATION_SHORTCUTS.find(item => shortcuts[item.path] === key);
      if (!destination) return;
      event.preventDefault();
      navigate(destination.path);
    };

    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [navigate, shortcuts]);

  const navRef = useSlidingIndicator<HTMLElement>(`${pathname}|${Object.keys(navigationVisibility).length}|${collapsed}`);
  const panelClosed = narrow && !drawerOpen;

  // Cajón: se cierra al navegar; el foco entra al abrir y vuelve al botón al cerrar.
  useEffect(() => {
    if (narrow) closeDrawer();
  }, [pathname, narrow, closeDrawer]);

  useEffect(() => {
    if (drawerOpen) {
      focusables(panelRef.current)[0]?.focus();
    } else if (wasOpen.current) {
      menuButtonRef.current?.focus();
    }
    wasOpen.current = drawerOpen;
  }, [drawerOpen]);

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!narrow || !drawerOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDrawer();
      return;
    }
    if (event.key === 'Tab') {
      const items = focusables(panelRef.current);
      const target = trapTabIndex(event.shiftKey, items.indexOf(document.activeElement as HTMLElement), items.length);
      if (target !== null) {
        event.preventDefault();
        items[target]?.focus();
      }
    }
  };

  const onNavKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const links = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a[href]'));
    const next = nextFocusIndex(event.key, links.indexOf(document.activeElement as HTMLElement), links.length);
    if (next !== null) {
      event.preventDefault();
      links[next]?.focus();
    }
  };

  const toggleLabel = narrow ? 'Cerrar menú' : collapsed ? 'Expandir menú' : 'Contraer menú';

  return (
    <aside
      className="sidebar"
      data-collapsed={!narrow && collapsed ? 'true' : 'false'}
      data-narrow={narrow ? 'true' : 'false'}
      data-open={drawerOpen ? 'true' : 'false'}
    >
      {narrow && (
        <button
          ref={menuButtonRef}
          type="button"
          className="sidebar-menu-button"
          aria-label="Abrir menú"
          aria-expanded={drawerOpen}
          aria-controls="sidebar-panel"
          onClick={toggle}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>
      )}
      <div
        id="sidebar-panel"
        ref={panelRef}
        className="sidebar-panel"
        onKeyDown={onPanelKeyDown}
        {...(panelClosed ? { inert: true } : {})}
      >
      <button
        type="button"
        className="sidebar-toggle"
        aria-label={toggleLabel}
        aria-expanded={narrow ? drawerOpen : !collapsed}
        aria-controls="sidebar-panel"
        title={toggleLabel}
        onClick={toggle}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={narrow ? 'M6 6l12 12M18 6L6 18' : 'M15 6l-6 6 6 6'} />
        </svg>
      </button>
      <div className="sidebar-logo">
        <img
          className="sidebar-logo-image"
          src={brandLogo}
          alt="Mundo de Sabores Dulcería"
        />
      </div>
      <SidebarClock timezone={settings.timezone} />
      <Notifications />

      <nav ref={navRef} className="sidebar-nav" aria-label="Navegación principal" onKeyDown={onNavKeyDown}>
        {NAVIGATION_SHORTCUTS.filter(item => navigationVisibility[item.path] !== false).map(item => (
          <NavLink
            key={item.path}
            to={item.path}
            title={collapsed ? item.label : undefined}
            className={({ isActive }) =>
              `sidebar-link ${isActive ? 'sidebar-link--active' : ''}`
            }
          >
            <NavIcon path={item.path} />
            <span className="sidebar-link-label">{item.label}</span>
            {shortcuts[item.path] && (
              <kbd className="sidebar-link-key" aria-hidden="true">{shortcuts[item.path]}</kbd>
            )}
          </NavLink>
        ))}
        <NavLink
          to="/training"
          title={collapsed ? 'Capacitación' : undefined}
          className={({ isActive }) => `sidebar-link ${isActive ? 'sidebar-link--active' : ''}`}
        >
          <NavIcon path="/training" />
          <span className="sidebar-link-label">Capacitación</span>
        </NavLink>
      </nav>

      <SyncStatusBadge />
      <BackupStatusBadge />

      <footer className="sidebar-footer">
        <SidebarUserMenu onOpenTerms={() => setTermsOpen(true)} />
        <span className="sidebar-footer-credit">Desarrollado por <strong>AFCM</strong></span>
        <div className="sidebar-footer-row">
          <span className="sidebar-footer-version">Versión 1.12</span>
        </div>
      </footer>
      </div>

      {termsOpen && (
        <Modal title="Términos y condiciones de licencia" onClose={() => setTermsOpen(false)} width={720}>
          <div className="sidebar-terms-content">
            <p className="sidebar-terms-intro">
              Estos términos resumen las condiciones de uso de CashFlow POS. La modalidad,
              el precio, el periodo de alquiler y los datos de las partes deben quedar
              confirmados en el acuerdo de compra o alquiler.
            </p>

            <section>
              <h3>1. Modalidades y activación</h3>
              <p>
                La licencia se concede en modalidad de compra perpetua o alquiler por el
                periodo acordado. Cada licencia activa una instalación identificada por
                un código único. La activación se realiza sin conexión mediante un archivo
                firmado emitido para ese código.
              </p>
              <p>
                La compra perpetua no tiene vencimiento. El alquiler termina en la fecha
                indicada en la licencia; desde ese momento, el acceso al sistema queda
                bloqueado hasta importar una renovación válida.
              </p>
            </section>

            <section>
              <h3>2. Uso permitido y restricciones</h3>
              <p>
                El titular puede usar CashFlow POS en la instalación licenciada para la
                operación de su negocio. No debe copiar la activación para habilitar
                instalaciones adicionales, compartir la licencia con terceros ni alterar
                el mecanismo de firma o vencimiento para evadir estas condiciones.
                Para trasladar la licencia a otro equipo, debe coordinar la reactivación
                con AFCM.
              </p>
            </section>

            <section>
              <h3>3. Información y copias de seguridad</h3>
              <p>
                El titular es responsable de la exactitud de la información registrada,
                de proteger sus credenciales y de mantener copias de seguridad periódicas
                de sus datos. Antes de actualizar el sistema o cambiar de equipo, debe
                verificar que cuenta con una copia recuperable.
              </p>
            </section>

            <section>
              <h3>4. Soporte, cambios y disponibilidad</h3>
              <p>
                El soporte, las actualizaciones, las integraciones y los tiempos de atención
                se rigen por lo que se acuerde por escrito. La licencia no implica por sí
                sola servicios de instalación, capacitación, personalización o soporte
                permanente.
              </p>
            </section>

            <section>
              <h3>5. Aceptación y acuerdo comercial</h3>
              <p>
                La compra o el alquiler deben documentar el titular, la modalidad, el
                importe y las fechas aplicables.
                Si existe una diferencia entre este resumen y el acuerdo firmado, prevalece
                lo pactado expresamente por las partes, dentro de la legislación aplicable.
              </p>
            </section>

            <p className="sidebar-terms-note">
              Este texto es informativo y debe revisarse y formalizarse antes de utilizarse
              como contrato comercial.
            </p>
          </div>
        </Modal>
      )}
    </aside>
  );
};