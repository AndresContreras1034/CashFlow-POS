import { useState } from 'react';
import { searchVariants } from '../../services/inventory.service';
import type { VariantWithProduct } from '../../types';
import { errorMessage } from '../../utils/audit';
import { formatAttributes, formatMoney } from '../../utils/format';

export interface ReplacementLine {
  variant: VariantWithProduct;
  quantity: number;
}

export const replacementTotal = (lines: ReplacementLine[]): number =>
  lines.reduce((sum, line) => sum + line.variant.price * line.quantity, 0);

const nameOf = (variant: VariantWithProduct) =>
  [variant.product_name, formatAttributes(variant.attributes)].filter(Boolean).join(' · ');

/** Lo que se lleva el cliente a cambio de lo que devuelve. */
export function ReplacementPicker({ lines, onChange }: { lines: ReplacementLine[]; onChange: (lines: ReplacementLine[]) => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<VariantWithProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const search = async () => {
    setError(null);
    try {
      setFound(await searchVariants(query.trim()));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  const add = (variant: VariantWithProduct) => {
    if (!lines.some(line => line.variant.id === variant.id)) onChange([...lines, { variant, quantity: 1 }]);
    setFound(null);
    setQuery('');
  };

  return (
    <div className="returns-exchange">
      <div className="returns-exchange__search">
        <input className="form-input" aria-label="Buscar el producto que se lleva" placeholder="Nombre o código del producto que se lleva"
          value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void search(); } }} />
        <button type="button" className="btn" onClick={() => void search()}>Buscar producto</button>
      </div>
      {error && <div className="returns-error" role="alert">{error}</div>}
      {found && found.length === 0 && <p className="returns-muted">No hay productos con ese nombre o código.</p>}
      {found && found.map(variant => (
        <button type="button" key={variant.id} className="returns-exchange__option" onClick={() => add(variant)}>
          <span>{nameOf(variant)}</span>
          <span className="returns-muted">{formatMoney(variant.price)} · hay {variant.stock}</span>
        </button>
      ))}
      {lines.map(line => (
        <div className="returns-exchange__line" key={line.variant.id}>
          <span>{nameOf(line.variant)}</span>
          <input className="form-input returns-qty" type="number" min={1} aria-label={`Unidades de ${line.variant.product_name}`}
            value={line.quantity}
            onChange={event => {
              const quantity = Math.max(1, Math.trunc(Number(event.target.value)) || 1);
              onChange(lines.map(item => item === line ? { ...item, quantity } : item));
            }} />
          <strong>{formatMoney(line.variant.price * line.quantity)}</strong>
          <button type="button" className="btn" onClick={() => onChange(lines.filter(item => item !== line))}>Quitar</button>
        </div>
      ))}
    </div>
  );
}
