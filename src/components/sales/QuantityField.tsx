import { useEffect, useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import { lineMilli, type CartLine } from '../../utils/cart';
import { QTY_CHIPS, amountText, applyChip, commitText, stepLine, type FieldResult } from '../../utils/quantityField';
import { formatQty } from '../../utils/quantity';
import './QuantityField.css';

const FEEDBACK = { minMs: 0, successMs: 700 } as const;

/** Parte visible, sin estado: campo decimal + «−/+» + atajos ½ ¼ ⅛ 1 + importe de la línea + error. */
export function QuantityFieldView({ line, text, error, disabled, hideAmount, amountLabel, onText, onCommit, onStep, onChip }: {
  line: CartLine;
  text: string;
  error: string | null;
  disabled?: boolean;
  /** Sin importe (p. ej. no se conoce el precio de la venta). */
  hideAmount?: boolean;
  /** Texto del importe ya calculado (devoluciones: valor estimado igual al del PC); sin él, «cantidad × precio = importe». */
  amountLabel?: string;
  onText: (text: string) => void;
  onCommit: () => void;
  onStep: (delta: 1 | -1) => string | { message: string; failed: boolean };
  onChip: (milli: number) => string | { message: string; failed: boolean };
}) {
  const errorId = `qty-error-${line.variant_id}`;
  return (
    <div className="qty-field">
      <div className="sales-quantity-controls">
        <ActionButton className="btn" label="−" aria-label="Disminuir cantidad" disabled={disabled}
          inlineMessage={false} feedbackOptions={FEEDBACK} onAction={() => onStep(-1)} />
        <input
          className={`form-input sales-qty-input qty-field__input${error ? ' qty-field__input--error' : ''}`}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          aria-label={`Cantidad de ${line.product_name} (admite decimales: 0,5 o 0.125)`}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          value={text}
          disabled={disabled}
          onChange={event => onText(event.target.value)}
          onFocus={event => event.target.select()}
          onBlur={onCommit}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onCommit(); } }}
        />
        <ActionButton className="btn" label="+" aria-label="Aumentar cantidad" disabled={disabled}
          inlineMessage={false} feedbackOptions={FEEDBACK} onAction={() => onStep(1)} />
      </div>
      <div className="qty-field__chips" role="group" aria-label="Cantidades rápidas">
        {QTY_CHIPS.map(chip => (
          <ActionButton key={chip.milli} className="btn qty-field__chip" label={chip.glyph} aria-label={chip.aria}
            disabled={disabled} inlineMessage={false} feedbackOptions={FEEDBACK} onAction={() => onChip(chip.milli)} />
        ))}
      </div>
      {!hideAmount && <small className="qty-field__amount" aria-live="polite">{amountLabel ?? amountText(line)}</small>}
      {error && <p id={errorId} className="qty-field__error" role="alert">{error}</p>}
    </div>
  );
}

/**
 * Campo de cantidad decimal del carrito. Mientras se escribe se guarda el TEXTO; al salir del campo o con Enter se parsea
 * (coma o punto, hasta 3 decimales). Si no es válido, la línea conserva la cantidad previa y se ve el error.
 */
export function QuantityField({ line, disabled, onChange }: { line: CartLine; disabled?: boolean; onChange: (line: CartLine) => void }) {
  const milli = lineMilli(line);
  const [text, setText] = useState(formatQty(milli));
  const [error, setError] = useState<string | null>(null);
  // Un cambio de cantidad desde fuera (otro atajo, refresco del catálogo) reemplaza el texto.
  useEffect(() => { setText(formatQty(milli)); setError(null); }, [milli]);

  const settle = (result: FieldResult & { text: string }): string | { message: string; failed: boolean } => {
    setText(result.text);
    if (result.error) { setError(result.error); return { message: result.error, failed: true }; }
    setError(null);
    onChange(result.line);
    return `Cantidad: ${formatQty(lineMilli(result.line))}`;
  };

  return (
    <QuantityFieldView
      line={line}
      text={text}
      error={error}
      disabled={disabled}
      onText={value => { setText(value); setError(null); }}
      onCommit={() => { settle(commitText(line, text)); }}
      onStep={delta => settle(stepLine(line, delta))}
      onChip={value => settle(applyChip(line, value))}
    />
  );
}
