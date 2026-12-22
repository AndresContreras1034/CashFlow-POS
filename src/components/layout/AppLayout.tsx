import React, { useLayoutEffect, useRef } from 'react';
import { Sidebar } from './Sidebar';
import { useSidebarLayout } from './sidebarLayout';
import { BackupAlertBanner } from '../backup/BackupAlertBanner';
import { UpdateBanner } from '../updates/UpdateBanner';
import { AutoImport } from './AutoImport';
import './AppLayout.css';

interface AppLayoutProps { children: React.ReactNode; }

const prefersReducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Barra lateral «push»: al expandir/colapsar la barra el área principal cambia de
 * ancho al instante y se anima solo su desplazamiento (transform, técnica FLIP),
 * sin reflujo por fotograma. En modo cajón el contenido se empuja con transform (CSS).
 */
export const AppLayout: React.FC<AppLayoutProps> = ({ children }) => {
  const layout = useSidebarLayout();
  const mainRef = useRef<HTMLElement>(null);
  const last = useRef<{ left: number | null; collapsed: boolean }>({ left: null, collapsed: layout.collapsed });

  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const left = main.getBoundingClientRect().left;
    const previous = last.current;
    if (
      !layout.narrow && previous.left !== null && previous.collapsed !== layout.collapsed &&
      previous.left !== left && !prefersReducedMotion() && typeof main.animate === 'function'
    ) {
      main.animate(
        [{ transform: `translateX(${previous.left - left}px)` }, { transform: 'translateX(0)' }],
        { duration: 300, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
      );
    }
    last.current = { left, collapsed: layout.collapsed };
  });

  return (
    <div
      className="app-layout"
      data-narrow={layout.narrow ? 'true' : 'false'}
      data-collapsed={layout.collapsed ? 'true' : 'false'}
      data-drawer={layout.drawerOpen ? 'open' : 'closed'}
    >
      <Sidebar layout={layout} />
      <main ref={mainRef} className="app-main">
        <BackupAlertBanner />
        <UpdateBanner />
        <AutoImport />
        {children}
      </main>
      {layout.narrow && (
        <button
          type="button"
          className="sidebar-scrim"
          tabIndex={-1}
          aria-label="Cerrar menú"
          hidden={!layout.drawerOpen}
          onClick={layout.closeDrawer}
        />
      )}
    </div>
  );
};
