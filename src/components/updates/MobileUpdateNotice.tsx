import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import { newerRelease, UPDATE_API, type AppRelease } from '../../utils/appUpdate';

/** Franja «hay una versión nueva». Sin internet o sin canal publicado no muestra nada. */
export function MobileUpdateNotice() {
  const [release, setRelease] = useState<AppRelease | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isTauri()) return undefined;
    let live = true;
    void (async () => {
      const [current, response] = await Promise.all([getVersion(), fetch(UPDATE_API, { cache: 'no-store' })]);
      if (!response.ok) return;
      const found = newerRelease(await response.json(), current);
      if (live) setRelease(found);
    })().catch(() => undefined);
    return () => { live = false; };
  }, []);

  if (!release) return null;
  return (
    <div role="status" className="mobile-update">
      <span>
        {failed ? 'No se pudo abrir la descarga. Inténtalo de nuevo.'
          : `Hay una versión nueva (${release.version}). Descárgala y ábrela para instalar; tus datos se quedan.`}
      </span>
      <button type="button" className="btn btn-primary" onClick={() => {
        setFailed(false);
        openUrl(release.url).catch(() => setFailed(true));
      }}>Actualizar</button>
    </div>
  );
}
