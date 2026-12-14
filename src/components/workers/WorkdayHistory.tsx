import { useEffect, useState } from 'react';
import { getWorkdayExport, listWorkdayExports } from '../../services/mobileApp.service';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { localDate } from '../../utils/salesFilters';
import { shareWorkdays } from '../../utils/workdayFile';

const PAGE_SIZE = 10;
/** Por defecto se ven los últimos 90 días; las anteriores siguen guardadas. */
const RECENT_DAYS = 90;

const daysAgo = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return localDate(date);
};

const formatDay = (day: string) =>
  new Date(`${day}T12:00:00-05:00`).toLocaleDateString('es-CO', { dateStyle: 'medium' });

type Page = Awaited<ReturnType<typeof listWorkdayExports>>;

/** Jornadas cerradas en este celular. `version` cambia cuando hay que volver a leerlas. */
export function WorkdayHistory({ version }: { version: unknown }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listWorkdayExports({ from: all ? undefined : daysAgo(RECENT_DAYS), page, pageSize: PAGE_SIZE })
      .then(result => { if (!cancelled) setData(result); })
      .catch(cause => { if (!cancelled) setError(errorMessage(cause)); });
    return () => { cancelled = true; };
  }, [open, all, page, version]);

  const share = async (exportId: string) => {
    setBusy(true);
    setError(null);
    try {
      await shareWorkdays([await getWorkdayExport(exportId)]);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  return (
    <section className="worker-portal-card worker-portal-transfer">
      <div className="worker-portal-section-heading">
        <h2>Historial de jornadas</h2>
        <span>{all ? 'Todas' : `Últimos ${RECENT_DAYS} días`}</span>
      </div>
      <button type="button" className="worker-portal-file" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {open ? 'Ocultar' : 'Ver jornadas'}
      </button>
      {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
      {open && data && (
        <>
          {data.items.length === 0 && <p>No hay jornadas cerradas en este período.</p>}
          <ul className="worker-portal-workdays">
            {data.items.map(item => (
              <li key={item.exportId}>
                <div>
                  <strong>{formatDay(item.date)}</strong>
                  <span>{item.sales} venta(s) · {formatMoney(item.amount)}</span>
                  <small data-confirmed={item.confirmed}>
                    {item.confirmed ? 'Confirmada por el PC' : 'Sin confirmar'}
                  </small>
                </div>
                <button type="button" className="worker-portal-file" disabled={busy} onClick={() => void share(item.exportId)}>
                  Compartir
                </button>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="worker-portal-pages">
              <button type="button" className="worker-portal-file" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Anterior
              </button>
              <span>Página {page} de {pages}</span>
              <button type="button" className="worker-portal-file" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                Siguiente
              </button>
            </div>
          )}
          <button type="button" className="worker-portal-file" onClick={() => { setAll(value => !value); setPage(1); }}>
            {all ? `Ver solo los últimos ${RECENT_DAYS} días` : 'Ver todas'}
          </button>
        </>
      )}
    </section>
  );
}
