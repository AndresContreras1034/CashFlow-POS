import { useEffect, useState } from 'react';
import { listSaleEdits } from '../../services/saleEdits.service';
import type { SaleEdit } from '../../types/saleEdits';
import { errorMessage } from '../../utils/audit';
import { SaleEditCard } from '../workers/SaleEditsPanel';
import './SaleChangesCard.css';

/** Tarjeta «Cambios»: antes → ahora de cada edición del celular, quién decidió y cuándo. Solo lectura. */
export function SaleChangesView({ edits }: { edits: SaleEdit[] }) {
  const shown = edits.filter(edit => edit.status !== 'superseded');
  if (shown.length === 0) return null;
  const waiting = shown.filter(edit => edit.status === 'en_revision' || edit.status === 'orphan').length;
  const rejected = shown.filter(edit => edit.status === 'rejected').length;
  return (
    <section className="sale-changes" aria-label="Cambios de la venta">
      <h3>Cambios</h3>
      <p className="sale-changes__summary">
        {shown.length} {shown.length === 1 ? 'edición' : 'ediciones'} del vendedor
        {waiting > 0 ? ` · ${waiting} por decidir` : ''}
        {rejected > 0 ? ` · ${rejected} ${rejected === 1 ? 'rechazada' : 'rechazadas'}` : ''}.
        {' '}Los importes de la venta son los de la última edición aplicada.
      </p>
      <ul className="sale-changes__list">
        {shown.map(edit => (
          <SaleEditCard key={edit.id} edit={edit} />
        ))}
      </ul>
    </section>
  );
}

export function SaleChangesCard({ saleId }: { saleId: number }) {
  const [edits, setEdits] = useState<SaleEdit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setEdits(null);
    setError(null);
    listSaleEdits({ sale_id: saleId, status: 'all', limit: 50 })
      .then(rows => { if (live) setEdits(rows); })
      .catch(cause => { if (live) setError(errorMessage(cause)); });
    return () => { live = false; };
  }, [saleId]);
  if (error) return <p className="sale-changes__error" role="alert">No se pudieron leer los cambios: {error}</p>;
  if (!edits) return null;
  return <SaleChangesView edits={edits} />;
}
