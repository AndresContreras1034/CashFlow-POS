import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

import { AppLayout } from '../components/layout/AppLayout';
import { AuthGate } from '../components/auth/AuthGate';
import { AppProvider } from '../context/AppContext';
import { LicenseGate } from '../components/licensing/LicenseGate';
import { DbSetupGate } from '../components/setup/DbSetupGate';
import { RouteErrorBoundary } from '../components/ui/ErrorBoundary';
import { TourHelpButton } from '../tour';
import { TrainingWelcome } from '../training';

const Audit = React.lazy(() =>
  import('../pages/Audit/Audit').then(module => ({ default: module.Audit })),
);
const Customers = React.lazy(() => import('../pages/Customers/Customers'));
const Cuentas = React.lazy(() => import('../pages/Cuentas/Cuentas'));
const LegacyCuentasRedirect = React.lazy(() =>
  import('../pages/Cuentas/Cuentas').then(module => ({ default: module.LegacyCuentasRedirect })),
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
const SupplierPurchases = React.lazy(() => import('../pages/SupplierPurchases/SupplierPurchases'));
const Workers = React.lazy(() => import('../pages/Workers/Workers'));
const Deliveries = React.lazy(() => import('../pages/Deliveries/Deliveries'));
const Settings = React.lazy(() =>
  import('../pages/Settings/Settings').then(module => ({ default: module.Settings })),
);
const SalesHistory = React.lazy(() => import('../pages/SalesHistory/SalesHistory'));
const Returns = React.lazy(() => import('../pages/Returns/Returns'));
const Reports = React.lazy(() => import('../pages/Reports/Reports'));
const PorHacer = React.lazy(() => import('../pages/PorHacer/PorHacer'));
const TrainingCenter = React.lazy(() => import('../training/TrainingCenter'));

export const AppRouter: React.FC = () => (
  <BrowserRouter>
    <DbSetupGate>
      <LicenseGate>
        <AuthGate>
        <AppProvider>
        <AppLayout>
          <RouteErrorBoundary>
          <React.Suspense fallback={<p role="status" aria-live="polite">Cargando página…</p>}>
            <Routes>
            <Route path="/" element={<Navigate to="/inventory" replace />} />

            {/* Bandeja «Por hacer» (ADM-05) */}
            <Route path="/por-hacer" element={<PorHacer />} />

            {/* Inventario */}
            <Route path="/inventory" element={<Inventory />} />
            <Route path="/inventory/:id" element={<ProductDetail />} />
            <Route path="/stocktake" element={<Navigate to="/inventory" replace />} />

            {/* Ventas */}

            {/* Historial de ventas */}
            <Route path="/sales-history" element={<SalesHistory />} />


            {/* Devoluciones */}
            <Route path="/returns" element={<Returns />} />

            {/* Clientes */}
            <Route path="/customers" element={<Customers />} />

            {/* Cuentas: Por cobrar (Fiados) y Por pagar (Deudas) en una sola página con pestañas */}
            <Route path="/cuentas/:tab?" element={<Cuentas />} />
            {/* Rutas antiguas: siguen funcionando y llevan a su pestaña con sus parámetros */}
            <Route path="/debts" element={<LegacyCuentasRedirect />} />
            <Route path="/fiados" element={<LegacyCuentasRedirect />} />

            {/* Proveedores */}
            <Route path="/suppliers" element={<Suppliers />} />
            <Route path="/suppliers/purchases" element={<SupplierPurchases />} />

            {/* Trabajadores */}
            <Route path="/workers" element={<Workers />} />
            <Route path="/deliveries" element={<Deliveries />} />

            {/* Reportes */}
            <Route path="/reports" element={<Reports />} />

            {/* Auditoría */}
            <Route path="/audit" element={<Audit />} />

            {/* Developer Mode */}
            <Route path="/developer" element={<Developer />} />

            {/* Configuración */}
            <Route path="/training" element={<TrainingCenter />} />
            <Route path="/settings" element={<Settings />} />
            </Routes>
          </React.Suspense>
          </RouteErrorBoundary>
          <TourHelpButton />
          <TrainingWelcome />
        </AppLayout>
        </AppProvider>
        </AuthGate>
      </LicenseGate>
    </DbSetupGate>
  </BrowserRouter>
);