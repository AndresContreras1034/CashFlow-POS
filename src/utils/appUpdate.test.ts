import { describe, expect, it } from 'vitest';
import { isNewer, newerRelease } from './appUpdate';

const base = 'https://github.com/AndresContreras1034/CashFlow-POS/releases/download/movil-estable/';
const asset = (version: string, url = `${base}CashFlow-movil-${version}.apk`) => ({ name: `CashFlow-movil-${version}.apk`, browser_download_url: url });

describe('aviso de versión nueva del celular', () => {
  it('compara por número, no por texto', () => {
    expect(isNewer('0.1.10', '0.1.9')).toBe(true);
    expect(isNewer('0.1.3', '0.1.3')).toBe(false);
    expect(isNewer('0.1.2', '0.1.3')).toBe(false);
  });
  it('elige el APK más nuevo que el instalado', () => {
    expect(newerRelease({ assets: [asset('0.1.4'), asset('0.1.6'), asset('0.1.5')] }, '0.1.3'))
      .toEqual({ version: '0.1.6', url: `${base}CashFlow-movil-0.1.6.apk` });
  });
  it('ignora lo que no es del canal, lo viejo y las respuestas raras', () => {
    expect(newerRelease({ assets: [asset('0.1.3')] }, '0.1.3')).toBeNull();
    expect(newerRelease({ assets: [asset('0.2.0', 'https://otro.sitio/x.apk')] }, '0.1.3')).toBeNull();
    expect(newerRelease({ message: 'Not Found' }, '0.1.3')).toBeNull();
    expect(newerRelease(null, '0.1.3')).toBeNull();
  });
});
