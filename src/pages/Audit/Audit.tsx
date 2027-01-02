import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AuditDetail } from '../../components/audit/AuditDetail';
import { AuditFilters } from '../../components/audit/AuditFilters';
import { AuditTable } from '../../components/audit/AuditTable';
import { useSettings } from '../../context/AppContext';
import { listAuditEvents } from '../../services/audit.service';
import type { AuditEvent, PaginatedResponse } from '../../types';
import {
  buildAuditFilter,
  dayKeyInZone,
  DEFAULT_PAGE_SIZE,
  EMPTY_FILTER,
  errorMessage,
  filterToSearchParams,
  hasActiveFilters,
  searchParamsToFilter,
  validateDateRange,
  type AuditFilterState,
} from '../../utils/audit';
import './Audit.css';

const formatCount = (value: number) => value.toLocaleString('es-CO');

/** Hasta cuándo se ocultaron los fallidos. El registro no se borra: la base no lo permite. */
const HIDDEN_KEY = 'cashflow-audit-hidden-failures';

const SkeletonRows: React.FC = () => (
  <div className="audit-table-wrap" aria-hidden="true">
    <div className="audit-skeleton">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="audit-skeleton-row">
          <span style={{ width: 64 }} />
          <span style={{ width: 140 }} />
          <span style={{ flex: 1 }} />
          <span style={{ width: 90 }} />
          <span style={{ width: 70 }} />
        </div>
      ))}
    </div>
  </div>
);

export const Audit: React.FC = () => {
  const { settings } = useSettings();
  const timeZone = settings.timezone;
  const [searchParams, setSearchParams] = useSearchParams();

  const queryKey = searchParams.toString();
  const filter = useMemo(() => searchParamsToFilter(new URLSearchParams(queryKey)), [queryKey]);
  const dateError = useMemo(
    () => validateDateRange(filter.dateFrom, filter.dateTo),
    [filter.dateFrom, filter.dateTo],
  );

  const [result, setResult] = useState<PaginatedResponse<AuditEvent> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [failureCount, setFailureCount] = useState<number | null>(null);
  const requestRef = useRef(0);
  const failureRequestRef = useRef(0);
  const closeDetail = useCallback(() => setSelectedId(null), []);
  const [hiddenBefore, setHiddenBefore] = useState(() => localStorage.getItem(HIDDEN_KEY));
  // Con fallidos ocultos, la vista normal trae solo lo que salió bien.
  const onlyOk = !!hiddenBefore && !filter.outcome;

  const hideFailures = () => {
    const now = new Date().toISOString();
    localStorage.setItem(HIDDEN_KEY, now);
    setHiddenBefore(now);
    updateFilter({ outcome: '' });
  };
  const showFailures = () => {
    localStorage.removeItem(HIDDEN_KEY);
    setHiddenBefore(null);
  };

  // Se calcula en cada render (es barato) para que "Hoy" siga siendo correcto
  // si la página queda abierta de un día para otro.
  const today = dayKeyInZone(new Date(), timeZone);

  /** Cambia filtros en la URL. Salvo que el patch traiga `page`, vuelve a la página 1. */
  const updateFilter = useCallback(
    (patch: Partial<AuditFilterState>, replace = true) => {
      setSearchParams(
        previous => {
          const current = searchParamsToFilter(previous);
          return filterToSearchParams({ ...current, ...patch, page: patch.page ?? 1 });
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  const resetFilters = useCallback(() => {
    setSearchParams(
      previous => {
        const current = searchParamsToFilter(previous);
        return filterToSearchParams({ ...EMPTY_FILTER, sortDir: current.sortDir });
      },
      { replace: true },
    );
  }, [setSearchParams]);

  const reload = () => setReloadToken(token => token + 1);

  useEffect(() => {
    if (dateError) {
      requestRef.current += 1;
      setLoading(false);
      setError(null);
      setResult(null);
      return;
    }

    const requestId = ++requestRef.current;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const request = buildAuditFilter(filter);
        const response = await listAuditEvents(onlyOk ? { ...request, outcome: 'success' } : request);
        if (requestId !== requestRef.current) return;

        if (
          response.data.length === 0 &&
          response.page > 1 &&
          response.total_pages > 0 &&
          response.page > response.total_pages
        ) {
          updateFilter({ page: response.total_pages });
          return;
        }
        setResult(response);
        setLoading(false);
      } catch (cause) {
        if (requestId !== requestRef.current) return;
        setResult(null);
        setError(errorMessage(cause));
        setLoading(false);
      }
    };
    void load();

    return () => {
      requestRef.current += 1;
    };
  }, [filter, dateError, reloadToken, updateFilter, onlyOk]);

  // Cuántos fallos hay con los mismos filtros, para avisar sin obligar a filtrar.
  // Solo depende de los filtros, no de la página ni del orden.
  const failureKey = useMemo(
    () => JSON.stringify(buildAuditFilter({ ...filter, outcome: 'failure', page: 1, sortDir: 'desc' }, 1)),
    [filter],
  );
  useEffect(() => {
    const requestId = ++failureRequestRef.current;
    if (dateError || filter.outcome) {
      setFailureCount(null);
      return;
    }
    const request = JSON.parse(failureKey);
    listAuditEvents(hiddenBefore ? { ...request, page_size: 200 } : request)
      .then(response => {
        if (requestId !== failureRequestRef.current) return;
        // Con fallidos ocultos solo se avisa de los nuevos.
        setFailureCount(hiddenBefore
          ? response.data.filter(event => Date.parse(event.created_at) > Date.parse(hiddenBefore)).length
          : response.total);
      })
      .catch(() => {
        if (requestId === failureRequestRef.current) setFailureCount(null);
      });
  }, [failureKey, filter.outcome, dateError, reloadToken, hiddenBefore]);

  const events = result?.data ?? [];
  const total = result?.total ?? 0;
  const totalPages = Math.max(result?.total_pages ?? 0, 1);
  const goToPage = (page: number) => updateFilter({ page }, false);
  const firstLoad = loading && !result && !error;
  const filtersActive = hasActiveFilters(filter);

  const pageSize = result?.page_size ?? DEFAULT_PAGE_SIZE;
  const rangeStart = total === 0 ? 0 : (filter.page - 1) * pageSize + 1;
  const rangeEnd = Math.min(filter.page * pageSize, total);

  let status = '';
  if (loading) status = 'Cargando eventos…';
  else if (error) status = 'No se pudieron cargar los eventos';
  else if (result) status = `${formatCount(total)} evento${total !== 1 ? 's' : ''}`;

  return (
    <div className="audit-page">
      <header className="audit-header">
        <div>
          <h1 className="audit-title">Auditoría</h1>
          <p className="audit-subtitle">
            Registro de solo lectura de todo lo que pasa en el sistema. Toca un evento para ver el detalle.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost audit-refresh"
          onClick={reload}
          disabled={loading}
        >
          <span aria-hidden="true" className={loading ? 'audit-spin' : undefined}>↻</span>
          Actualizar
        </button>
      </header>

      <AuditFilters
        filter={filter}
        today={today}
        dateError={dateError}
        hasFilters={filtersActive}
        onChange={updateFilter}
        onReset={resetFilters}
      />

      {failureCount !== null && failureCount > 0 && !error && (
        <div className="audit-alert" role="note">
          <span aria-hidden="true" className="audit-alert-icon">!</span>
          <p>
            <strong>
              {formatCount(failureCount)} evento{failureCount !== 1 ? 's' : ''} fallido
              {failureCount !== 1 ? 's' : ''}
            </strong>{' '}
            {hiddenBefore ? 'desde que limpiaste.' : filtersActive ? 'con estos filtros.' : 'en todo el registro.'}
          </p>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => updateFilter({ outcome: 'failure' })}
          >
            Ver solo fallidos
          </button>
          <button type="button" className="btn btn-ghost" onClick={hideFailures}>
            Limpiar fallidos
          </button>
        </div>
      )}

      <div className="audit-toolbar">
        <p className="audit-status" role="status" aria-live="polite">{status}</p>
        {onlyOk && (
          <button type="button" className="btn btn-ghost" onClick={showFailures}>
            Fallidos ocultos · Mostrarlos
          </button>
        )}
      </div>

      {error && (
        <div className="audit-error-block" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={reload}>
            Reintentar
          </button>
        </div>
      )}

      {firstLoad && <SkeletonRows />}

      {!error && !dateError && !loading && events.length === 0 && (
        <div className="audit-empty">
          <p className="audit-empty-title">
            {filtersActive ? 'Ningún evento coincide con los filtros' : 'Aún no hay eventos registrados'}
          </p>
          <p className="audit-empty-text">
            {filtersActive
              ? 'Prueba con un periodo más amplio o quita algún filtro.'
              : 'Las ventas, cambios de inventario y demás operaciones aparecerán aquí.'}
          </p>
          {filtersActive && (
            <button type="button" className="btn btn-primary" onClick={resetFilters}>
              Limpiar filtros
            </button>
          )}
        </div>
      )}

      {events.length > 0 && (
        <div
          className={loading ? 'audit-results audit-results--loading' : 'audit-results'}
          aria-busy={loading}
        >
          <AuditTable
            events={events}
            timeZone={timeZone}
            today={today}
            selectedId={selectedId}
            onSelect={event => setSelectedId(event.id)}
          />
        </div>
      )}

      {result && total > 0 && (
        <nav className="audit-pagination" aria-label="Paginación">
          <span className="audit-pagination-range">
            Mostrando {formatCount(rangeStart)}–{formatCount(rangeEnd)} de {formatCount(total)}
          </span>
          <div className="audit-pagination-buttons">
            <button
              type="button"
              className="btn btn-ghost"
              aria-label="Primera página"
              disabled={loading || filter.page <= 1}
              onClick={() => goToPage(1)}
            >
              «
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={loading || filter.page <= 1}
              onClick={() => goToPage(filter.page - 1)}
            >
              ← Anterior
            </button>
            <span className="audit-pagination-page">
              Página {filter.page} de {totalPages}
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={loading || filter.page >= totalPages}
              onClick={() => goToPage(filter.page + 1)}
            >
              Siguiente →
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              aria-label="Última página"
              disabled={loading || filter.page >= totalPages}
              onClick={() => goToPage(totalPages)}
            >
              »
            </button>
          </div>
        </nav>
      )}

      {selectedId !== null && (
        <AuditDetail eventId={selectedId} timeZone={timeZone} onClose={closeDetail} />
      )}
    </div>
  );
};
