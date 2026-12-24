import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useSettings } from '../../context/AppContext';
import { getDebtSummary } from '../../services/debts.service';
import { getFiadoTotals } from '../../services/fiados.service';
import { errorMessage } from '../../utils/audit';
import {
  CUENTAS_PAGE_NAME,
  CUENTAS_TABS,
  cuentasTabLabel,
  cuentasTabPath,
  isCuentasTab,
  legacyRedirectTarget,
  rememberTab,
  rememberedTabTarget,
  type CuentasTab,
} from '../../utils/cuentas';
import { todayInTimeZone } from '../../utils/debts';
import { PaymentsCalendarPanel } from '../../components/cuentas/PaymentsCalendarPanel';
import { CuentasSummary, type CuentasTotals } from './CuentasSummary';
import './Cuentas.css';

const Fiados = React.lazy(() => import('../Fiados/Fiados'));
const Debts = React.lazy(() => import('../Debts/Debts').then(module => ({ default: module.Debts })));

/** Rutas antiguas (debts y fiados): redirige a su pestaña conservando parámetros y estado. */
export const LegacyCuentasRedirect: React.FC = () => {
  const location = useLocation();
  const target = legacyRedirectTarget(location.pathname, location.search, location.hash);
  return <Navigate to={target ?? rememberedTabTarget(location.search, location.hash)} replace state={location.state} />;
};

export default function Cuentas() {
  const { tab: tabParam } = useParams<{ tab?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { settings } = useSettings();
  const today = todayInTimeZone(settings.timezone);

  const [totals, setTotals] = useState<CuentasTotals | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [showCalendar, setShowCalendar] = useState(false);
  const request = useRef(0);
  const refreshSummary = useCallback(() => setReload(value => value + 1), []);

  const tab: CuentasTab | null = isCuentasTab(tabParam) ? tabParam : null;

  useEffect(() => {
    if (tab) rememberTab(tab);
  }, [tab]);

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    // El total sale de una suma en la base: la lista de fiados se corta en 2.000 filas.
    Promise.all([getDebtSummary({}), getFiadoTotals(today)])
      .then(([debts, owed]) => {
        if (id !== request.current) return;
        setTotals({
          receivable: owed.balance,
          receivableOverdue: owed.overdue_balance,
          receivableOverdueCount: owed.overdue_count,
          payable: debts.pending_total,
          payableOverdue: debts.overdue_total,
          payableOverdueCount: debts.overdue_count,
        });
      })
      .catch(cause => { if (id === request.current) setError(errorMessage(cause)); })
      .finally(() => { if (id === request.current) setLoading(false); });
  }, [today, reload]);

  // `/cuentas` (o una pestaña inválida): la última usada, con los parámetros que traiga.
  if (!tab) return <Navigate to={rememberedTabTarget(location.search, location.hash)} replace />;

  const selectTab = (next: CuentasTab) => {
    if (next !== tab) navigate(cuentasTabPath(next));
  };

  const overdueOf = (key: CuentasTab) =>
    key === 'cobrar' ? totals?.receivableOverdueCount ?? 0 : totals?.payableOverdueCount ?? 0;

  return (
    <div className="cuentas-page">
      <header className="cuentas-header">
        <h1 className="cuentas-title">{CUENTAS_PAGE_NAME}</h1>
        <p className="cuentas-subtitle">
          «Me deben» es lo que los clientes le deben al negocio; «Debo» es lo que el negocio debe pagar.
        </p>
        <button type="button" className="cuentas-tab" aria-expanded={showCalendar} onClick={() => setShowCalendar(value => !value)}>
          {showCalendar ? 'Ocultar calendario de pagos' : 'Calendario de pagos'}
        </button>
      </header>
      {showCalendar && <PaymentsCalendarPanel />}

      <CuentasSummary
        totals={totals}
        error={error}
        loading={loading}
        activeTab={tab}
        onSelect={selectTab}
        onRetry={refreshSummary}
      />

      <div className="cuentas-tabs" role="tablist" aria-label={`Secciones de ${CUENTAS_PAGE_NAME}`}>
        {CUENTAS_TABS.map(item => {
          const overdue = overdueOf(item.key);
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              id={`cuentas-tab-${item.key}`}
              aria-selected={tab === item.key}
              aria-controls="cuentas-panel"
              title={item.hint}
              className={`cuentas-tab${tab === item.key ? ' cuentas-tab--active' : ''}`}
              onClick={() => selectTab(item.key)}
            >
              {item.label}
              {overdue > 0 && (
                <span className="cuentas-tab-badge" aria-label={`${overdue} vencido${overdue === 1 ? '' : 's'}`}>
                  {overdue}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <p className="cuentas-live" role="status" aria-live="polite">
        Mostrando: {cuentasTabLabel(tab)}
      </p>

      <div className="cuentas-panel" id="cuentas-panel" role="tabpanel" aria-labelledby={`cuentas-tab-${tab}`} key={tab}>
        <Suspense fallback={<p role="status" aria-live="polite">Cargando {cuentasTabLabel(tab)}…</p>}>
          {tab === 'cobrar' ? <Fiados onChanged={refreshSummary} /> : <Debts onChanged={refreshSummary} />}
        </Suspense>
      </div>
    </div>
  );
}
