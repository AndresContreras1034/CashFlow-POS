import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AGENDA_CHANGED, getAgenda, listStores } from '../../services/mobileApp.service';
import { useStoreDebts } from '../../hooks/useStoreDebts';
import {
  agendaStoreIds, diffRoute, oldRouteDebtLine, oldRouteDebts, routeNoticeFrom, routeNoticeTitle,
  ROUTE_BASELINE_KEY, ROUTE_PENDING_KEY, type OldRouteDebt, type PendingRouteNotice,
} from '../../utils/routeChange';
import { isMobileApp } from '../../utils/mobileMode';
import { readStored, removeStored, writeStored } from '../../utils/mobileStorage';
import { getWorkerProfile } from '../../utils/workerProfile';
import { ActionButton } from '../ui/ActionButton';
import './InventoryNotice.css';

const baselineKey = (workerId: string) => `${ROUTE_BASELINE_KEY}:${workerId}`;
const pendingKey = (workerId: string) => `${ROUTE_PENDING_KEY}:${workerId}`;

/** Detecta una agenda con tiendas distintas a la anterior; el aviso queda guardado hasta que se cierre. */
export function useRouteChange(workerId: string): [PendingRouteNotice | null, () => void] {
  const [notice, setNotice] = useState<PendingRouteNotice | null>(() => readStored<PendingRouteNotice>(pendingKey(workerId)));
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let alive = true;
    const check = () => {
      void getAgenda(workerId).then(stored => {
        if (!alive || !stored) return;
        const next = agendaStoreIds(stored.agenda);
        const previous = readStored<string[]>(baselineKey(workerId));
        const found = routeNoticeFrom(diffRoute(previous, next), Date.now());
        writeStored(baselineKey(workerId), next);
        if (found) {
          writeStored(pendingKey(workerId), found);
          setNotice(found);
        }
      }).catch(() => undefined);
    };
    check();
    globalThis.addEventListener(AGENDA_CHANGED, check);
    return () => { alive = false; globalThis.removeEventListener(AGENDA_CHANGED, check); };
  }, [workerId]);
  return [notice, () => { removeStored(pendingKey(workerId)); setNotice(null); }];
}

/** Vista sin estado de datos: título, tiendas de la ruta anterior con fiado abierto y botones. */
export function RouteChangeNoticeView({ notice, debts, onDismiss, onSeeCredits }: {
  notice: PendingRouteNotice | null; debts: OldRouteDebt[]; onDismiss: () => void; onSeeCredits: () => void;
}) {
  if (!notice) return null;
  return (
    <section className="inventory-notice route-notice" role="status" aria-label="Cambio de ruta">
      <p className="inventory-notice__title">{routeNoticeTitle(notice)}</p>
      {debts.length > 0 ? (
        <>
          <p className="inventory-notice__line">
            {debts.length === 1 ? 'Tienes fiado abierto en 1 tienda de tu ruta anterior:' : `Tienes fiado abierto en ${debts.length} tiendas de tu ruta anterior:`}
          </p>
          <ul className="inventory-notice__list">
            {debts.map(debt => <li key={debt.storeId}>{oldRouteDebtLine(debt)}</li>)}
          </ul>
        </>
      ) : (
        <p className="inventory-notice__line">No tienes fiado abierto en tiendas de la ruta anterior.</p>
      )}
      <div className="inventory-notice__actions">
        {debts.length > 0 && (
          <ActionButton
            className="inventory-notice__btn"
            label="Ver fiados para cobrar"
            pendingLabel="Abriendo…"
            inlineMessage={false}
            onAction={() => { onSeeCredits(); return 'Abriendo fiados'; }}
          />
        )}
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

export function RouteChangeNotice() {
  const workerId = getWorkerProfile().id;
  const [notice, dismiss] = useRouteChange(workerId);
  const debts = useStoreDebts();
  const navigate = useNavigate();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!notice || !isMobileApp()) return;
    listStores(workerId).then(stores => setNames(new Map(stores.map(store => [store.id, store.name])))).catch(() => undefined);
  }, [notice, workerId]);
  return (
    <RouteChangeNoticeView
      notice={notice}
      debts={notice ? oldRouteDebts(notice.removedIds, debts, names) : []}
      onDismiss={dismiss}
      onSeeCredits={() => navigate('/fiados')}
    />
  );
}
