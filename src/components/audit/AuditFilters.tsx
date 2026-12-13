import React, { useEffect, useId, useRef, useState } from 'react';
import { useDebounce } from '../../hooks/useDebounce';
import {
  activePreset,
  AUDIT_CATEGORIES,
  AUDIT_MODULES,
  CATEGORY_LABELS,
  countAdvancedFilters,
  DATE_PRESETS,
  entityTypeLabel,
  MODULE_LABELS,
  moduleLabel,
  presetRange,
  type AuditFilterState,
} from '../../utils/audit';

interface DebouncedTextProps {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  type?: 'text' | 'search';
  className?: string;
  onCommit: (value: string) => void;
}

/** Input de texto que confirma el valor tras 400 ms sin teclear (o al instante con Enter). */
const DebouncedText: React.FC<DebouncedTextProps> = ({
  id,
  label,
  value,
  placeholder,
  type = 'text',
  className,
  onCommit,
}) => {
  const [local, setLocal] = useState(value);
  const lastCommitted = useRef(value);
  const debounced = useDebounce(local, 400);

  useEffect(() => {
    if (value !== lastCommitted.current) {
      lastCommitted.current = value;
      setLocal(value);
    }
  }, [value]);

  const commit = (raw: string) => {
    const next = raw.trim();
    if (next !== lastCommitted.current) {
      lastCommitted.current = next;
      onCommit(next);
    }
  };

  useEffect(() => {
    const next = debounced.trim();
    if (next !== lastCommitted.current) {
      lastCommitted.current = next;
      onCommit(next);
    }
  }, [debounced, onCommit]);

  return (
    <div className={`audit-field ${className ?? ''}`}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="audit-input"
        type={type}
        value={local}
        placeholder={placeholder}
        onChange={event => setLocal(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') commit(local);
          if (event.key === 'Escape' && local) {
            event.stopPropagation();
            setLocal('');
            commit('');
          }
        }}
      />
    </div>
  );
};

interface Chip {
  key: string;
  label: string;
  clear: Partial<AuditFilterState>;
}

const activeChips = (filter: AuditFilterState): Chip[] => {
  const chips: Chip[] = [];
  if (filter.search) chips.push({ key: 'q', label: `“${filter.search}”`, clear: { search: '' } });
  if (filter.module) {
    chips.push({ key: 'module', label: moduleLabel(filter.module), clear: { module: '' } });
  }
  if (filter.outcome) {
    chips.push({
      key: 'outcome',
      label: filter.outcome === 'failure' ? 'Solo fallidos' : 'Solo exitosos',
      clear: { outcome: '' },
    });
  }
  if (filter.dateFrom || filter.dateTo) {
    const label =
      filter.dateFrom && filter.dateTo
        ? filter.dateFrom === filter.dateTo
          ? filter.dateFrom
          : `${filter.dateFrom} → ${filter.dateTo}`
        : filter.dateFrom
          ? `Desde ${filter.dateFrom}`
          : `Hasta ${filter.dateTo}`;
    chips.push({ key: 'date', label, clear: { dateFrom: '', dateTo: '' } });
  }
  if (filter.category) {
    chips.push({
      key: 'category',
      label: CATEGORY_LABELS[filter.category as keyof typeof CATEGORY_LABELS] ?? filter.category,
      clear: { category: '' },
    });
  }
  if (filter.action) chips.push({ key: 'action', label: `Acción: ${filter.action}`, clear: { action: '' } });
  if (filter.entityType || filter.entityId) {
    const type = filter.entityType ? entityTypeLabel(filter.entityType) : 'Entidad';
    chips.push({
      key: 'entity',
      label: filter.entityId ? `${type} #${filter.entityId}` : type,
      clear: { entityType: '', entityId: '' },
    });
  }
  return chips;
};

interface AuditFiltersProps {
  filter: AuditFilterState;
  /** Hoy en la zona horaria del negocio ("YYYY-MM-DD"), para los rangos rápidos. */
  today: string | null;
  dateError: string | null;
  hasFilters: boolean;
  onChange: (patch: Partial<AuditFilterState>, replace?: boolean) => void;
  onReset: () => void;
}

const OUTCOME_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'Todos' },
  { value: 'success', label: 'Exitosos' },
  { value: 'failure', label: 'Fallidos' },
];

export const AuditFilters: React.FC<AuditFiltersProps> = ({
  filter,
  today,
  dateError,
  hasFilters,
  onChange,
  onReset,
}) => {
  const advancedCount = countAdvancedFilters(filter);
  const [advancedOpen, setAdvancedOpen] = useState(advancedCount > 0);
  const advancedId = useId();
  const preset = activePreset(filter, today);
  const chips = activeChips(filter);

  return (
    <section className="audit-filters" aria-label="Filtros de auditoría">
      <div className="audit-filters-main">
        <DebouncedText
          id="audit-search"
          label="Buscar"
          type="search"
          className="audit-field--search"
          value={filter.search}
          placeholder="Resumen, acción, id o mensaje de error…"
          onCommit={search => onChange({ search })}
        />

        <div className="audit-field">
          <label htmlFor="audit-module">Módulo</label>
          <select
            id="audit-module"
            className="audit-input"
            value={filter.module}
            onChange={event => onChange({ module: event.target.value })}
          >
            <option value="">Todos los módulos</option>
            {AUDIT_MODULES.map(module => (
              <option key={module} value={module}>{MODULE_LABELS[module]}</option>
            ))}
          </select>
        </div>

        <div className="audit-field">
          <span className="audit-field-label" id="audit-outcome-label">Resultado</span>
          <div className="audit-segmented" role="group" aria-labelledby="audit-outcome-label">
            {OUTCOME_OPTIONS.map(option => (
              <button
                key={option.value || 'all'}
                type="button"
                className={`audit-segment ${option.value === 'failure' ? 'audit-segment--failure' : ''}`}
                aria-pressed={filter.outcome === option.value}
                onClick={() => onChange({ outcome: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="audit-filters-dates">
        <div className="audit-field">
          <span className="audit-field-label" id="audit-period-label">Periodo</span>
          <div className="audit-segmented" role="group" aria-labelledby="audit-period-label">
            <button
              type="button"
              className="audit-segment"
              aria-pressed={!filter.dateFrom && !filter.dateTo}
              onClick={() => onChange({ dateFrom: '', dateTo: '' })}
            >
              Todo
            </button>
            {DATE_PRESETS.map(item => (
              <button
                key={item.id}
                type="button"
                className="audit-segment"
                disabled={!today}
                aria-pressed={preset === item.id}
                onClick={() => today && onChange(presetRange(item.id, today))}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="audit-field audit-field--date">
          <label htmlFor="audit-date-from">Desde</label>
          <input
            id="audit-date-from"
            className="audit-input"
            type="date"
            value={filter.dateFrom}
            max={filter.dateTo || today || undefined}
            aria-invalid={dateError ? true : undefined}
            onChange={event => onChange({ dateFrom: event.target.value })}
          />
        </div>

        <div className="audit-field audit-field--date">
          <label htmlFor="audit-date-to">Hasta</label>
          <input
            id="audit-date-to"
            className="audit-input"
            type="date"
            value={filter.dateTo}
            min={filter.dateFrom || undefined}
            max={today || undefined}
            aria-invalid={dateError ? true : undefined}
            onChange={event => onChange({ dateTo: event.target.value })}
          />
        </div>

        <button
          type="button"
          className="audit-advanced-toggle"
          aria-expanded={advancedOpen}
          aria-controls={advancedId}
          onClick={() => setAdvancedOpen(open => !open)}
        >
          <span aria-hidden="true" className="audit-chevron">{advancedOpen ? '▾' : '▸'}</span>
          Más filtros
          {advancedCount > 0 && <span className="audit-count">{advancedCount}</span>}
        </button>
      </div>

      {dateError && <p className="audit-error-text" role="alert">{dateError}</p>}

      {advancedOpen && (
        <div className="audit-filters-advanced" id={advancedId}>
          <div className="audit-field">
            <label htmlFor="audit-category">Categoría</label>
            <select
              id="audit-category"
              className="audit-input"
              value={filter.category}
              onChange={event => onChange({ category: event.target.value })}
            >
              <option value="">Todas</option>
              {AUDIT_CATEGORIES.map(category => (
                <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>
              ))}
            </select>
          </div>

          <DebouncedText
            id="audit-action"
            label="Acción (código)"
            value={filter.action}
            placeholder="Ej: open, stock_adjust"
            onCommit={action => onChange({ action })}
          />

          <DebouncedText
            id="audit-entity-type"
            label="Tipo de entidad (código)"
            value={filter.entityType}
            placeholder="Ej: variant, sale"
            onCommit={entityType => onChange({ entityType })}
          />

          <DebouncedText
            id="audit-entity-id"
            label="Id de entidad"
            value={filter.entityId}
            placeholder="Ej: 12"
            onCommit={entityId => onChange({ entityId })}
          />

          <div className="audit-field">
            <label htmlFor="audit-sort">Orden</label>
            <select
              id="audit-sort"
              className="audit-input"
              value={filter.sortDir}
              onChange={event =>
                onChange({ sortDir: event.target.value === 'asc' ? 'asc' : 'desc' })
              }
            >
              <option value="desc">Más recientes primero</option>
              <option value="asc">Más antiguos primero</option>
            </select>
          </div>
        </div>
      )}

      {hasFilters && (
        <div className="audit-chips" aria-label="Filtros activos">
          {chips.map(chip => (
            <button
              key={chip.key}
              type="button"
              className="audit-chip"
              aria-label={`Quitar filtro ${chip.label}`}
              onClick={() => onChange(chip.clear)}
            >
              {chip.label}
              <span aria-hidden="true" className="audit-chip-x">×</span>
            </button>
          ))}
          <button type="button" className="audit-chip-clear" onClick={onReset}>
            Limpiar todo
          </button>
        </div>
      )}
    </section>
  );
};
