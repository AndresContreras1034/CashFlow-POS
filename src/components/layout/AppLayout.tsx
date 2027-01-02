import React from 'react';
import { useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { BackupAlertBanner } from '../backup/BackupAlertBanner';
import { UpdateBanner } from '../updates/UpdateBanner';
import { AutoImport } from './AutoImport';
import './AppLayout.css';

interface AppLayoutProps { children: React.ReactNode; }

/** Única pantalla donde se ven los avisos de arriba; en las demás no estorban. */
const NOTICES_PATH = '/por-hacer';

export const AppLayout: React.FC<AppLayoutProps> = ({ children }) => {
  const { pathname } = useLocation();
  return (
  <div className="app-layout">
    <Sidebar />
    <main className="app-main">
      {/* Siempre montados: la recepción sigue trayendo jornadas en cualquier pantalla. */}
      <div hidden={pathname !== NOTICES_PATH}>
        <BackupAlertBanner />
        <UpdateBanner />
      </div>
      <AutoImport compact={pathname !== NOTICES_PATH} />
        {children}
    </main>
  </div>
  );
};