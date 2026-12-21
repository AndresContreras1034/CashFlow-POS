import React from 'react';
import { useLocation } from 'react-router-dom';
import './ErrorBoundary.css';

interface FallbackProps {
  error: Error;
  onRetry: () => void;
  /** Pantalla completa (error en toda la app) o solo el área de la página. */
  scope: 'app' | 'page';
}

/** Lo que ve el usuario cuando una pantalla falla al dibujarse. */
export const ErrorFallback: React.FC<FallbackProps> = ({ error, onRetry, scope }) => (
  <div className={`error-boundary error-boundary--${scope}`} role="alert">
    <h2>Algo salió mal en esta pantalla</h2>
    <p>
      Tus datos no se perdieron. Puedes reintentar o volver a cargar la aplicación.
      Si el problema se repite, avisa al soporte con el detalle de abajo.
    </p>
    <div className="error-boundary-actions">
      <button type="button" className="btn btn-primary" onClick={onRetry}>
        Reintentar
      </button>
      <button type="button" className="btn" onClick={() => window.location.reload()}>
        Recargar la aplicación
      </button>
    </div>
    <details>
      <summary>Detalle técnico</summary>
      <pre>{error.message || String(error)}</pre>
    </details>
  </div>
);

interface Props {
  children: React.ReactNode;
  scope?: 'app' | 'page';
  /** Cuando cambia (p. ej. la ruta), el error se limpia solo. */
  resetKey?: string;
}

interface State {
  error: Error | null;
}

/**
 * Evita la pantalla en blanco: si algo lanza al dibujar (o falla la carga de una
 * página), muestra un aviso con «Reintentar» en vez de dejar la ventana vacía.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Error al dibujar la pantalla:', error, info.componentStack);
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private retry = () => this.setState({ error: null });

  render() {
    if (this.state.error) {
      return (
        <ErrorFallback
          error={this.state.error}
          onRetry={this.retry}
          scope={this.props.scope ?? 'page'}
        />
      );
    }
    return this.props.children;
  }
}

/** Para dentro del router: al cambiar de ruta, el error se limpia. */
export const RouteErrorBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary scope="page" resetKey={pathname}>
      {children}
    </ErrorBoundary>
  );
};
