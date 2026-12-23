import { useMemo, useState } from 'react';
import type { RouteStore } from '../../utils/routeStores';
import { pickStores } from '../../utils/storePicker';
import './StoreSearchSelect.css';

/** Máximo de tiendas dibujadas a la vez; con más se pide escribir para acotar. */
export const MAX_SHOWN = 30;
const NONE: ReadonlySet<string> = new Set();

/**
 * Selector de tienda con búsqueda (reemplaza al `<select>` de ~60 opciones en Devoluciones y Visitas).
 * Reutiliza la misma búsqueda del selector de Vender (`pickStores`: sin tildes, todas las palabras).
 * Con una tienda elegida muestra su nombre y «Cambiar»; sin elegir (o al cambiar) muestra buscador y lista.
 */
export function StoreSearchSelect({ stores, value, onChange, label = 'Tienda', emptyText }: {
  stores: readonly RouteStore[]; value: string; onChange: (storeId: string) => void; label?: string; emptyText?: string;
}) {
  const [query, setQuery] = useState('');
  const [changing, setChanging] = useState(false);
  const chosen = stores.find(store => store.id === value) ?? null;
  const sorted = useMemo(() => [...stores].sort((a, b) => a.name.localeCompare(b.name, 'es')), [stores]);
  const found = useMemo(() => pickStores(sorted, { query, municipality: '', visited: NONE }), [sorted, query]);
  const shown = found.slice(0, MAX_SHOWN);

  if (chosen && !changing) {
    return (
      <div className="store-select" role="group" aria-label={label}>
        <span className="store-select__label">{label}</span>
        <div className="store-select__chosen">
          <span><strong>{chosen.name}</strong><small>{[chosen.address, chosen.municipality].filter(Boolean).join(' · ')}</small></span>
          <button type="button" onClick={() => { setQuery(''); setChanging(true); }}>Cambiar</button>
        </div>
      </div>
    );
  }
  return (
    <div className="store-select" role="group" aria-label={label}>
      <span className="store-select__label">{label}</span>
      {stores.length === 0 ? (
        <p className="store-select__hint">{emptyText ?? 'No hay tiendas para elegir.'}</p>
      ) : (
        <>
          <input
            type="search"
            className="form-input"
            placeholder="Buscar tienda, dirección o municipio"
            aria-label={`Buscar ${label.toLocaleLowerCase('es')}`}
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          <p className="store-select__hint" aria-live="polite">
            {found.length === stores.length ? `${stores.length} tiendas` : `${found.length} de ${stores.length}`}
            {found.length > shown.length ? ` · se ven ${shown.length}, escribe más para acotar` : ''}
          </p>
          <ul className="store-select__list">
            {shown.map(store => (
              <li key={store.id}>
                <button
                  type="button"
                  aria-pressed={store.id === value}
                  onClick={() => { setChanging(false); setQuery(''); onChange(store.id); }}
                >
                  <strong>{store.name}</strong>
                  <small>{[store.address, store.municipality].filter(Boolean).join(' · ')}</small>
                </button>
              </li>
            ))}
          </ul>
          {found.length === 0 && <p className="store-select__hint" role="status">No hay tiendas con esa búsqueda.</p>}
          {chosen && <button type="button" className="store-select__cancel" onClick={() => setChanging(false)}>Dejar {chosen.name}</button>}
        </>
      )}
    </div>
  );
}
