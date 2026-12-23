import { useEffect, useRef, useState } from 'react';
import { playSound } from '../../utils/sound';

interface Props {
  name: string;
  /** La fila ya tiene cantidad o costo escritos: pide una confirmación breve antes de quitar. */
  needsConfirm: boolean;
  disabled: boolean;
  onRemove: () => void;
}

/**
 * ✕ «Quitar» de una fila de la compra (F-02). Solo quita la fila en pantalla: no toca stock ni
 * deudas hasta confirmar la compra. Con datos escritos pregunta en la misma fila; sin datos quita
 * directo. Siempre da feedback (sonido y, en la pantalla, el aviso «quitado · Deshacer»).
 */
export const PurchaseRemoveButton: React.FC<Props> = ({ name, needsConfirm, disabled, onRemove }) => {
  const [asking, setAsking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  // Si la fila cambia y ya no hay datos, la pregunta deja de tener sentido.
  useEffect(() => { if (!needsConfirm) setAsking(false); }, [needsConfirm]);

  const remove = () => {
    playSound('success');
    onRemove();
  };

  const ask = () => {
    setAsking(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setAsking(false), 6000);
  };

  if (asking) {
    return (
      <span className="supplier-purchase-remove-confirm" role="group" aria-label={`Confirmar quitar ${name}`}>
        <span className="supplier-purchase-hint">¿Quitar «{name}»?</span>
        <button type="button" className="suppliers-btn suppliers-btn-danger" disabled={disabled} onClick={remove}>
          Sí, quitar
        </button>
        <button type="button" className="suppliers-btn" onClick={() => setAsking(false)}>No</button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="suppliers-btn supplier-purchase-remove"
      aria-label={`Quitar ${name}`}
      title="Quitar de la compra"
      disabled={disabled}
      onClick={needsConfirm ? ask : remove}
    >
      <span aria-hidden="true">✕</span> Quitar
    </button>
  );
};
