import React from 'react';
import { Sidebar } from './Sidebar';
import { BackupAlertBanner } from '../backup/BackupAlertBanner';
import { UpdateBanner } from '../updates/UpdateBanner';
import { MobileLayout } from './MobileLayout';
import { useMobileLayout } from '../../utils/mobileMode';
import './AppLayout.css';

interface AppLayoutProps { children: React.ReactNode; }

export const AppLayout: React.FC<AppLayoutProps> = ({ children }) => {
  if (useMobileLayout()) return <MobileLayout>{children}</MobileLayout>;

  return (
    <div className="app-layout">
      <Sidebar />
      <main className="app-main">
        <UpdateBanner />
        <BackupAlertBanner />
        {children}
      </main>
    </div>
  );
};