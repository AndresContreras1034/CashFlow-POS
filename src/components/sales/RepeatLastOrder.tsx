import { useEffect, useState } from 'react';
import { storeIdsOf } from '../../services/mobileApp.service';
import { getSale, listSales } from '../../services/sales.service';
import { bogotaDate } from '../../utils/mobileWorkday';
import { formatMoney } from '../../utils/format';
import { buildRepeatLines, findLastSaleIdOfStore, type RepeatResult } from '../../utils/repeatOrder';
import type { SaleDetail, VariantWithProduct } from '../../types';
import type { CartLine } from '../../utils/cart';
import { ActionButton } from '../ui/ActionButton';
import './StoreDebt.css';

const dayLabel = (iso: string) => { const [, month, date] = bogotaDate(iso).split('-'); return `${date}/${month}`; };

/** Texto del botón: «Repetir último pedido · 18/12 · 6 productos · $96.500». */
export function repeatLabel(sale: Pick<SaleDetail, 'created_at' | 'items' | 'total'>): string {
  const count = new Set(sale.items.map(item => item.variant_id)).size;
  return `Repetir último pedido · ${dayLabel(sale.created_at)} · ${count} ${count === 1 ? 'producto' : 'productos'} · ${formatMoney(sale.total)}`;
}

export function RepeatLastOrderView({ sale, disabled, onRepeat, report }: {
  sale: SaleDetail; disabled: boolean; onRepeat: () => RepeatResult | Promise<RepeatResult>; report: string[];
}) {
  return (
    <div className="repeat-order">
      <ActionButton
        className="repeat-order__btn"
        label={repeatLabel(sale)}
        pendingLabel="Cargando…"
        disabled={disabled}
        onAction={async () => {
          const { lines, notes } = await onRepeat();
          if (lines.length === 0) return { message: 'No se pudo agregar nada: ya no hay esos productos.', failed: true };
          return notes.length > 0
            ? `Se agregaron ${lines.length} al carrito. Revisa los avisos.`
            : `Se agregaron ${lines.length} ${lines.length === 1 ? 'producto' : 'productos'} al carrito.`;
        }}
      />
      {report.length > 0 && (
        <ul className="repeat-order__notes" aria-label="Avisos del pedido repetido">
          {report.map(note => <li key={note}>{note}</li>)}
        </ul>
      )}
    </div>
  );
}

/**
 * Cabecera de la venta: carga al carrito las líneas de la última venta de ESTE negocio.
 * Solo se ofrece con el carrito vacío (no mezcla ni pisa un pedido a medias).
 */
export function RepeatLastOrder({ storeId, catalog, cartEmpty, refreshKey, onApply, fractionalOn = false, decimals = 0 }: {
  storeId: string; catalog: readonly VariantWithProduct[]; cartEmpty: boolean; refreshKey: unknown;
  onApply: (lines: CartLine[]) => void;
  /** El PC declara `fractionalSales`: las cantidades fraccionarias de «Caja» también se repiten. */
  fractionalOn?: boolean;
  /** Decimales de la moneda del PC para el importe de las líneas fraccionarias. */
  decimals?: number;
}) {
  const [last, setLast] = useState<SaleDetail | null>(null);
  const [report, setReport] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    setLast(null);
    setReport([]);
    void (async () => {
      const id = await findLastSaleIdOfStore(
        async (page, pageSize) => listSales({ status: 'completed', page, page_size: pageSize }),
        await storeIdsOf(storeId).catch(() => [storeId]),
      );
      const sale = id === null ? null : await getSale(id);
      if (live) setLast(sale);
    })().catch(() => { /* Es una ayuda: sin ella se vende igual. */ });
    return () => { live = false; };
  }, [storeId, refreshKey]);
  if (!last || (!cartEmpty && report.length === 0)) return null;
  return (
    <RepeatLastOrderView
      sale={last}
      disabled={!cartEmpty || catalog.length === 0}
      report={report}
      onRepeat={() => {
        const result = buildRepeatLines(last, catalog, { fractionalOn, decimals });
        setReport(result.notes);
        if (result.lines.length > 0) onApply(result.lines);
        return result;
      }}
    />
  );
}
