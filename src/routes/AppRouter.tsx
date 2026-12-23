import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

import { AppLayout } from '../components/layout/AppLayout';
import { LicenseGate } from '../components/licensing/LicenseGate';
import { LoginGate } from '../components/auth/LoginGate';
import { AuthProvider } from '../context/AuthContext';
import { RequireRole, ROUTE_ROLES } from './access';
import { StoreAssignmentsProvider } from '../context/StoreAssignments';
import { TourHelpButton } from '../tour';
import { TrainingWelcome } from '../training';
import { isMobileApp, useMobileLayout } from '../utils/mobileMode';

const Audit = React.lazy(() =>
  import('../pages/Audit/Audit').then(module => ({ default: module.Audit })),
);
const Customers = React.lazy(() => import('../pages/Customers/Customers'));
const Debts = React.lazy(() =>
  import('../pages/Debts/Debts').then(module => ({ default: module.Debts })),
);
const Developer = React.lazy(() =>
  import('../pages/Developer/Developer').then(module => ({ default: module.Developer })),
);
const Inventory = React.lazy(() =>
  import('../pages/Inventory/Inventory').then(module => ({ default: module.Inventory })),
);
const ProductDetail = React.lazy(() =>
  import('../pages/ProductDetail/ProductDetail').then(module => ({
    default: module.ProductDetail,
  })),
);
const Suppliers = React.lazy(() => import('../pages/Suppliers/Suppliers'));
const Workers = React.lazy(() => import('../pages/Workers/Workers'));
const Settings = React.lazy(() =>
  import('../pages/Settings/Settings').then(module => ({ default: module.Settings })),
);
const Fiados = React.lazy(() => import('../pages/Fiados/Fiados'));
const Cash = React.lazy(() => import('../pages/Cash/Cash'));
const Sales = React.lazy(() => import('../pages/Sales/Sales'));
const SalesHistory = React.lazy(() => import('../pages/SalesHistory/SalesHistory'));
const StocktakePage = React.lazy(() =>
  import('../pages/Stocktake/Stocktake').then(module => ({ default: module.StocktakePage })),
);
const Reports = React.lazy(() => import('../pages/Reports/Reports'));
const TrainingCenter = React.lazy(() => import('../training/TrainingCenter'));

const MobileWorkerSectionRoute: React.FC = () => (
  useMobileLayout() ? <Workers /> : <Navigate to="/inventory" replace />
);

/** En el celular baja en segundo plano las pantallas de uso diario, para que abran sin esperar. */
const PrefetchMobileScreens: React.FC = () => {
  React.useEffect(() => {
    if (!isMobileApp()) return;
    const timer = window.setTimeout(() => {
      void import('../pages/Inventory/Inventory');
      void import('../pages/Sales/Sales');
      void import('../pages/SalesHistory/SalesHistory');
      void import('../pages/Workers/Workers');
    }, 800);
    return () => window.clearTimeout(timer);
  }, []);
  return null;
};

export const AppRouter: React.FC = () => (
  <BrowserRouter>
    <PrefetchMobileScreens />
    <StoreAssignmentsProvider>
      <LicenseGate>
        <AuthProvider>
        <LoginGate>
        <AppLayout>
          <React.Suspense fallback={<p role="status" aria-live="polite">Cargando página…</p>}>
            <Routes>
            <Route
              path="/"
              element={<Navigate to={useMobileLayout() ? '/workers' : '/inventory'} replace />}
            />

            {/* Inventario */}
            <Route path="/inventory" element={<RequireRole role={ROUTE_ROLES['/inventory']}><Inventory /></RequireRole>} />
            <Route path="/inventory/:id" element={<RequireRole role={ROUTE_ROLES['/inventory']}><ProductDetail /></RequireRole>} />
            <Route path="/stocktake" element={<RequireRole role={ROUTE_ROLES['/stocktake']}><StocktakePage /></RequireRole>} />

            {/* Ventas */}
            <Route path="/sales" element={<RequireRole role={ROUTE_ROLES['/sales']}><Sales /></RequireRole>} />

            {/* Historial de ventas */}
            <Route path="/sales-history" element={<RequireRole role={ROUTE_ROLES['/sales-history']}><SalesHistory /></RequireRole>} />

            {/* Caja */}
            <Route path="/cash" element={<RequireRole role={ROUTE_ROLES['/cash']}><Cash /></RequireRole>} />

            {/* Clientes */}
            <Route path="/customers" element={<RequireRole role={ROUTE_ROLES['/customers']}><Customers /></RequireRole>} />

            {/* Deudas */}
            <Route path="/debts" element={<RequireRole role={ROUTE_ROLES['/debts']}><Debts /></RequireRole>} />

            {/* Fiados del celular (separado de Deudas) */}
            <Route path="/fiados" element={<Fiados />} />

            {/* Proveedores */}
            <Route path="/suppliers" element={<RequireRole role={ROUTE_ROLES['/suppliers']}><Suppliers /></RequireRole>} />

            {/* Trabajadores */}
            <Route path="/training" element={<RequireRole role={ROUTE_ROLES['/training']}><TrainingCenter /></RequireRole>} />
            <Route path="/workers" element={<RequireRole role={ROUTE_ROLES['/workers']}><Workers /></RequireRole>} />
            <Route path="/worker-stores" element={<MobileWorkerSectionRoute />} />
            <Route path="/worker-report" element={<MobileWorkerSectionRoute />} />
            <Route path="/worker-json" element={<MobileWorkerSectionRoute />} />

            {/* Reportes */}
            <Route path="/reports" element={<RequireRole role={ROUTE_ROLES['/reports']}><Reports /></RequireRole>} />

            {/* Auditoría */}
            <Route path="/audit" element={<RequireRole role={ROUTE_ROLES['/audit']}><Audit /></RequireRole>} />

            {/* Developer Mode */}
            <Route path="/developer" element={<RequireRole role={ROUTE_ROLES['/developer']}><Developer /></RequireRole>} />

            {/* Configuración */}
            <Route path="/settings" element={<RequireRole role={ROUTE_ROLES['/settings']}><Settings /></RequireRole>} />
            </Routes>
          </React.Suspense>
          <TourHelpButton />
          <TrainingWelcome />
        </AppLayout>
        </LoginGate>
        </AuthProvider>
      </LicenseGate>
    </StoreAssignmentsProvider>
  </BrowserRouter>
);