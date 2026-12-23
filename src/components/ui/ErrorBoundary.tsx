import { Component, type ErrorInfo, type ReactNode } from 'react';
import './ErrorBoundary.css';

/**
 * Límite de error: si una parte de la pantalla falla al dibujarse, en vez de dejarla EN BLANCO
 * muestra el motivo y un botón «Reintentar». `resetKey` lo reinicia solo cuando cambia (p. ej. la ruta).
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label?: string; resetKey?: unknown },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`Falló al dibujar ${this.props.label ?? 'la pantalla'}:`, error, info.componentStack);
  }

  componentDidUpdate(previous: { resetKey?: unknown }): void {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <strong>No se pudo mostrar {this.props.label ?? 'esta pantalla'}.</strong>
        <p>{error.message || 'Error desconocido.'}</p>
        <button type="button" className="btn btn-primary" onClick={() => this.setState({ error: null })}>
          Reintentar
        </button>
      </div>
    );
  }
}

export default ErrorBoundary;
