/**
 * Aviso de versión nueva en el celular. La app pregunta al canal público `movil-estable` y, si hay un APK más nuevo,
 * lo descarga con el navegador; Android pide confirmar la instalación encima (no se pierden datos).
 */
export const UPDATE_API = 'https://api.github.com/repos/AndresContreras1034/CashFlow-POS/releases/tags/movil-estable';
const DOWNLOAD_PREFIX = 'https://github.com/AndresContreras1034/CashFlow-POS/releases/download/movil-estable/';

export interface AppRelease { version: string; url: string }

export const isNewer = (candidate: string, current: string): boolean => {
  const a = candidate.split('.').map(Number);
  const b = current.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
};

/** El APK más nuevo que el instalado entre los archivos del canal, o `null`. */
export function newerRelease(release: unknown, current: string): AppRelease | null {
  const assets = (release as { assets?: { name?: unknown; browser_download_url?: unknown }[] } | null)?.assets ?? [];
  let best: AppRelease | null = null;
  for (const asset of assets) {
    const version = /^CashFlow-movil-(\d+\.\d+\.\d+)\.apk$/.exec(String(asset.name))?.[1];
    const url = String(asset.browser_download_url);
    if (!version || !url.startsWith(DOWNLOAD_PREFIX) || !isNewer(version, best?.version ?? current)) continue;
    best = { version, url };
  }
  return best;
}
