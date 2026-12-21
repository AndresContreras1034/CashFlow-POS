import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ErrorBoundary, ErrorFallback } from './ErrorBoundary';

describe('ErrorBoundary', () => {
  it('convierte cualquier cosa lanzada en un Error', () => {
    expect(ErrorBoundary.getDerivedStateFromError(new Error('x')).error?.message).toBe('x');
    expect(ErrorBoundary.getDerivedStateFromError('texto').error?.message).toBe('texto');
  });

  it('el aviso ofrece reintentar y recargar, y muestra el detalle', () => {
    const html = renderToString(
      <ErrorFallback error={new Error('falló el reporte')} onRetry={() => {}} scope="page" />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Reintentar');
    expect(html).toContain('Recargar la aplicación');
    expect(html).toContain('falló el reporte');
  });

  it('sin error, deja pasar a los hijos', () => {
    const html = renderToString(
      <ErrorBoundary>
        <p>contenido</p>
      </ErrorBoundary>,
    );
    expect(html).toContain('contenido');
  });
});
