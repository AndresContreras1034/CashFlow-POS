import { useEffect, useState } from 'react';
import { currentSnapshotId, PRODUCTS_CHANGED, searchVariants } from '../../services/mobileApp.service';
import {
  abbreviatedNames, evaluateInventory, inventoryNoticeText, readBaseline, writeBaseline, type InventoryChanges,
} from '../../utils/inventoryChanges';
import { isMobileApp } from '../../utils/mobileMode';
import { ActionButton } from '../ui/ActionButton';
import './InventoryNotice.css';

/** Detecta un inventario nuevo (otro snapshot) y devuelve lo que cambió; null si no hay nada que avisar. */
export function useInventoryChanges(): [InventoryChanges | null, () => void] {
  const [changes, setChanges] = useState<InventoryChanges | null>(null);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let alive = true;
    let round = 0;
    const check = () => {
      const mine = ++round;
      void Promise.all([currentSnapshotId(), searchVariants('')]).then(([snapshotId, variants]) => {
        if (!alive || mine !== round) return;
        const entries = variants.map(variant => ({ id: variant.id, name: variant.product_name, stock: variant.stock }));
        const result = evaluateInventory(readBaseline(), snapshotId ?? 'sin-inventario', entries);
        writeBaseline(result.baseline);
        if (result.changes) setChanges(result.changes);
      }).catch(() => undefined);
    };
    check();
    window.addEventListener(PRODUCTS_CHANGED, check);
    return () => { alive = false; window.removeEventListener(PRODUCTS_CHANGED, check); };
  }, []);
  return [changes, () => setChanges(null)];
}

/** Parte visible: aviso corto, lista abreviada y botón para ver todo. Sin cambios no dibuja nada. */
export function InventoryNoticeView({ changes, onDismiss }: { changes: InventoryChanges | null; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  if (!changes) return null;
  return (
    <section className="inventory-notice" role="status" aria-label="Cambios en el inventario">
      <p className="inventory-notice__title">{inventoryNoticeText(changes)}</p>
      {changes.risen.length > 0 && <p className="inventory-notice__line">{`Subieron: ${abbreviatedNames(changes.risen)}`}</p>}
      {changes.soldOut.length > 0 && <p className="inventory-notice__line">{`Se agotaron: ${abbreviatedNames(changes.soldOut)}`}</p>}
      {open && (
        <ul className="inventory-notice__list" aria-label="Lista completa de cambios">
          {changes.risen.map(item => <li key={`up-${item.id}`}>⬆ {item.name}: de {item.from} a {item.to}</li>)}
          {changes.soldOut.map(item => <li key={`out-${item.id}`}>⛔ {item.name}: se agotó (había {item.from})</li>)}
        </ul>
      )}
      <div className="inventory-notice__actions">
        <ActionButton
          className="inventory-notice__btn"
          label={open ? 'Ocultar lista' : 'Ver lista'}
          pendingLabel="Abriendo…"
          inlineMessage={false}
          onAction={() => { setOpen(value => !value); return open ? 'Lista oculta' : 'Lista abierta'; }}
        />
        <ActionButton
          className="inventory-notice__btn"
          label="Entendido"
          pendingLabel="Guardando…"
          inlineMessage={false}
          onAction={() => { onDismiss(); return 'Aviso cerrado'; }}
        />
      </div>
    </section>
  );
}

export function InventoryNotice() {
  const [changes, dismiss] = useInventoryChanges();
  return <InventoryNoticeView changes={changes} onDismiss={dismiss} />;
}
