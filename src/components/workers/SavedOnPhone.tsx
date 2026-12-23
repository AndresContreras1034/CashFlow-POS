import { useEffect, useState } from 'react';
import { ACTIVITY_EVENT, countUnsent } from '../../services/mobileApp.service';
import { SYNC_STATE_CHANGED } from '../../utils/driveSync';
import { isMobileApp } from '../../utils/mobileMode';
import { SAVED_LINE, waitingText } from '../../utils/savedNotice';

/** Ventas guardadas que el PC aún no confirmó, y si hay internet. Se relee con cada actividad o cambio de señal. */
export function useUnsent(): { unsent: number; online: boolean } {
  const [unsent, setUnsent] = useState(0);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let alive = true;
    const load = () => {
      setOnline(navigator.onLine);
      void countUnsent().then(count => { if (alive) setUnsent(count); }).catch(() => undefined);
    };
    load();
    const events = [ACTIVITY_EVENT, SYNC_STATE_CHANGED, 'online', 'offline'];
    events.forEach(name => window.addEventListener(name, load));
    return () => { alive = false; events.forEach(name => window.removeEventListener(name, load)); };
  }, []);
  return { unsent, online };
}

/** Parte visible, sin datos propios. */
export function SavedOnPhoneView({ unsent, online }: { unsent: number; online: boolean }) {
  const waiting = waitingText(unsent, online);
  return (
    <p className="saved-on-phone" role="status">
      <span aria-hidden="true">💾 </span>{SAVED_LINE}.
      {waiting && <> <strong>{waiting}.</strong></>}
    </p>
  );
}

/** Línea de la confirmación de venta: «Guardada en tu celular aunque se apague» y, sin internet, cuántas esperan. */
export function SavedOnPhone() {
  const { unsent, online } = useUnsent();
  return <SavedOnPhoneView unsent={unsent} online={online} />;
}
