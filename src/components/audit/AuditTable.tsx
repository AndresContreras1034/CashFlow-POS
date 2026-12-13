import React from 'react';
import type { AuditEvent } from '../../types';
import {
  actionLabel,
  dayKeyInZone,
  formatActor,
  formatAuditDate,
  formatAuditTime,
  formatDayHeading,
  formatEntity,
  moduleLabel,
  OUTCOME_LABELS,
} from '../../utils/audit';

const COLUMNS = 6;

interface AuditTableProps {
  events: AuditEvent[];
  timeZone: string;
  /** Hoy en la zona del negocio, para rotular "Hoy" y "Ayer". */
  today: string | null;
  /** Evento abierto en el detalle, para resaltarlo. */
  selectedId?: number | null;
  /** Si se pasa, cada fila es seleccionable. */
  onSelect?: (event: AuditEvent) => void;
}

interface DayGroup {
  key: string;
  events: AuditEvent[];
}

const groupByDay = (events: AuditEvent[], timeZone: string): DayGroup[] => {
  const groups: DayGroup[] = [];
  for (const event of events) {
    const key = dayKeyInZone(event.created_at, timeZone) ?? 'sin-fecha';
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.events.push(event);
    else groups.push({ key, events: [event] });
  }
  return groups;
};

export const AuditTable: React.FC<AuditTableProps> = ({
  events,
  timeZone,
  today,
  selectedId,
  onSelect,
}) => {
  const groups = groupByDay(events, timeZone);

  return (
    <div className="audit-table-wrap">
      <table className="audit-table audit-table--events">
        <caption className="audit-sr-only">Eventos de auditoría agrupados por día</caption>
        <thead>
          <tr>
            <th scope="col" className="audit-col-time">Hora</th>
            <th scope="col">Evento</th>
            <th scope="col">Resumen</th>
            <th scope="col">Entidad</th>
            <th scope="col">Actor</th>
            <th scope="col" className="audit-col-outcome">Resultado</th>
          </tr>
        </thead>
        {groups.map(group => (
          <tbody key={group.key}>
            <tr className="audit-day-row">
              <th scope="colgroup" colSpan={COLUMNS}>
                {group.key === 'sin-fecha' ? 'Sin fecha' : formatDayHeading(group.key, today)}
                <span className="audit-day-count">
                  {group.events.length} evento{group.events.length !== 1 ? 's' : ''}
                </span>
              </th>
            </tr>
            {group.events.map(event => {
              const failed = event.outcome === 'failure';
              const classes = [
                'audit-row',
                onSelect ? 'audit-row--clickable' : '',
                failed ? 'audit-row--failure' : '',
                selectedId === event.id ? 'audit-row--selected' : '',
              ].filter(Boolean).join(' ');

              return (
                <tr
                  key={event.id}
                  className={classes}
                  onClick={onSelect ? () => onSelect(event) : undefined}
                >
                  <td className="audit-nowrap audit-col-time">
                    <time
                      dateTime={event.created_at}
                      title={formatAuditDate(event.created_at, timeZone)}
                    >
                      {formatAuditTime(event.created_at, timeZone)}
                    </time>
                  </td>
                  <td className="audit-col-event">
                    <span className="audit-event-action">{actionLabel(event.module, event.action)}</span>
                    <span className="audit-module-tag">{moduleLabel(event.module)}</span>
                  </td>
                  <td className="audit-summary">
                    {onSelect ? (
                      // El botón da acceso por teclado; el clic en la fila es un atajo de ratón.
                      <button
                        type="button"
                        className="audit-link"
                        onClick={clickEvent => {
                          clickEvent.stopPropagation();
                          onSelect(event);
                        }}
                      >
                        {event.summary}
                      </button>
                    ) : (
                      event.summary
                    )}
                    {failed && event.error_message && (
                      <span className="audit-row-error">{event.error_message}</span>
                    )}
                  </td>
                  <td className="audit-muted-cell">{formatEntity(event)}</td>
                  <td className="audit-muted-cell">{formatActor(event.actor)}</td>
                  <td className="audit-col-outcome">
                    <span className={`audit-badge audit-badge--${event.outcome}`}>
                      <span aria-hidden="true" className="audit-badge-dot" />
                      {OUTCOME_LABELS[event.outcome] ?? event.outcome}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
};
