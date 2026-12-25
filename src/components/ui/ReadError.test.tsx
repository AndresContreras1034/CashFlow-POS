import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReadError } from './ReadError';
import { failedRead, loadingRead, okRead } from '../../utils/readState';

describe('ReadError', () => {
  it('con fallo dice «No se pudo leer» y ofrece Reintentar (type=button)', () => {
    const html = renderToStaticMarkup(<ReadError state={failedRead(okRead(2), 'x')} label="las ediciones" onRetry={() => undefined} />);
    expect(html).toContain('No se pudo leer las ediciones');
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Reintentar/);
  });
  it('si la lectura va bien o carga, no dibuja nada', () => {
    expect(renderToStaticMarkup(<ReadError state={okRead(1)} onRetry={() => undefined} />)).toBe('');
    expect(renderToStaticMarkup(<ReadError state={loadingRead<number>()} onRetry={() => undefined} />)).toBe('');
  });
});
