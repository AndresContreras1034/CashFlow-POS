import { useEffect, useState } from 'react';
import { CAPABILITIES_CHANGED, getCapabilities } from '../services/mobileApp.service';
import { isMobileApp } from '../utils/mobileMode';
import { NO_CAPABILITIES, type PcCapabilities } from '../utils/pcCapabilities';

/** Capacidades que declara el PC. Mientras se leen (o si falla la lectura) = todo apagado: lo seguro. */
export function useCapabilities(): PcCapabilities {
  const [capabilities, setCapabilities] = useState<PcCapabilities>(NO_CAPABILITIES);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let live = true;
    const load = () => { getCapabilities().then(value => { if (live) setCapabilities(value); }).catch(() => undefined); };
    load();
    globalThis.addEventListener(CAPABILITIES_CHANGED, load);
    return () => { live = false; globalThis.removeEventListener(CAPABILITIES_CHANGED, load); };
  }, []);
  return capabilities;
}
