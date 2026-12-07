import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

import { AppLayout } from '../components/layout/AppLayout';
import { LicenseGate } from '../components/licensing/LicenseGate';
import { MockStoreAssignmentsProvider } from '../context/MockStoreAssignments';
import { TourHelpButton } from '../tour';
import { useMobileLayout } from '../utils/mobileMode';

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
const Cash = React.lazy(() => import('../pages/Cash/Cash'));
const Sales = React.lazy(() => import('../pages/Sales/Sales'));
const SalesHistory = React.lazy(() => import('../pages/SalesHistory/SalesHistory'));
const StocktakePage = React.lazy(() =>
  import('../pages/Stocktake/Stocktake').then(module => ({ default: module.StocktakePage })),
);
const Reports = React.lazy(() => import('../pages/Reports/Reports'));

const MobileWorkerSectionRoute: React.FC = () => (
  useMobileLayout() ? <Workers /> : <Navigate to="/inventory" replace />
);

export const AppRouter: React.FC = () => (
  <BrowserRouter>
    <MockStoreAssignmentsProvider>
      <LicenseGate>
        <AppLayout>
          <React.Suspense fallback={<p role="status" aria-live="polite">Cargando página…</p>}>
            <Routes>
            <Route
              path="/"
              element={<Navigate to={useMobileLayout() ? '/workers' : '/inventory'} replace />}
            />

            {/* Inventario */}
            <Route path="/inventory" element={<Inventory />} />
            <Route path="/inventory/:id" element={<ProductDetail />} />
            <Route path="/stocktake" element={<StocktakePage />} />

            {/* Ventas */}
            <Route path="/sales" element={<Sales />} />

            {/* Historial de ventas */}
            <Route path="/sales-history" element={<SalesHistory />} />

            {/* Caja */}
            <Route path="/cash" element={<Cash />} />

            {/* Clientes */}
            <Route path="/customers" element={<Customers />} />

            {/* Deudas */}
            <Route path="/debts" element={<Debts />} />

            {/* Proveedores */}
            <Route path="/suppliers" element={<Suppliers />} />

            {/* Trabajadores */}
            <Route path="/workers" element={<Workers />} />
            <Route path="/worker-stores" element={<MobileWorkerSectionRoute />} />
            <Route path="/worker-report" element={<MobileWorkerSectionRoute />} />
            <Route path="/worker-json" element={<MobileWorkerSectionRoute />} />

            {/* Reportes */}
            <Route path="/reports" element={<Reports />} />

            {/* Auditoría */}
            <Route path="/audit" element={<Audit />} />

            {/* Developer Mode */}
            <Route path="/developer" element={<Developer />} />

            {/* Configuración */}
            <Route path="/settings" element={<Settings />} />
            </Routes>
          </React.Suspense>
          <TourHelpButton />
        </AppLayout>
      </LicenseGate>
    </MockStoreAssignmentsProvider>
  </BrowserRouter>
);