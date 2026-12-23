import { useEffect, useState } from 'react';
import type { SaleDetail } from '../../types';
import { ConfirmActionButton } from '../ui/ConfirmActionButton';
import { playFeedback } from '../../utils/actionFeedback';
import { askConfirm } from '../../utils/askConfirm';
import { errorMessage } from '../../utils/audit';
import { undoBlockedText, undoLeftText, type UndoVerdict } from '../../utils/undoSale';
import { undoSale, undoSaleVerdict } from '../../services/mobileApp.service';

/**
 * «Deshacer venta» (celular): visible ≤ 5 min y mientras la venta no haya viajado. Reutiliza la anulación
 * existente (stock inmediato, dinero cuadrado). Pasado el plazo explica el camino ya existente (editar / arrepentimiento).
 */
export function UndoSale({ saleId, onUndone, onGuide, guideLabel = 'Ir al Historial' }: {
  saleId: number;
  onUndone?: (sale: SaleDetail) => void;
  /** Si se da, junto al texto de «ya no se puede» sale un botón que lleva al flujo existente. */
  onGuide?: () => void;
  guideLabel?: string;
}) {
  const [verdict, setVerdict] = useState<UndoVerdict | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [undone, setUndone] = useState(false);

  useEffect(() => {
    let live = true;
    setVerdict(null); setUndone(false);
    undoSaleVerdict(saleId).then(found => { if (live) { setVerdict(found); setNow(Date.now()); } }).catch(() => { if (live) setVerdict(null); });
    return () => { live = false; };
  }, [saleId]);

  useEffect(() => {
    if (verdict?.kind !== 'can') return undefined;
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [verdict]);

  if (undone || verdict?.kind === 'done') {
    return <p className="sales-undo-done" role="status" data-testid="undo-done">✓ Venta #{saleId} deshecha: el stock ya volvió.</p>;
  }
  if (!verdict) return null;
  const effective: UndoVerdict = verdict.kind === 'can' && now > verdict.expiresAt ? { kind: 'late' } : verdict;
  if (effective.kind === 'can') {
    return (
      <div className="sales-undo">
        <ConfirmActionButton
          className="btn"
          label={`Deshacer venta (${undoLeftText(effective.expiresAt, now)})`}
          pendingLabel="Deshaciendo…"
          confirm={() => askConfirm(`¿Deshacer la venta #${saleId}? Se anula y el stock vuelve ahora.`, 'Deshacer')}
          onAction={async () => {
            try {
              const sale = await undoSale(saleId);
              // El botón desaparece al deshacer: el aviso y el sonido se dan aquí (ya no queda quien los dé).
              playFeedback('success');
              setUndone(true);
              onUndone?.(sale);
              return `Venta #${saleId} deshecha: el stock ya volvió`;
            } catch (error) {
              return { message: errorMessage(error), failed: true };
            }
          }}
        />
      </div>
    );
  }
  const text = undoBlockedText(effective);
  if (!text) return null;
  return (
    <div className="sales-undo sales-undo--blocked">
      <p className="sales-meta" role="status" data-testid="undo-blocked">{text}</p>
      {onGuide && <button type="button" className="btn" onClick={onGuide}>{guideLabel}</button>}
    </div>
  );
}
